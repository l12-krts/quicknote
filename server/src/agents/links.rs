// [[Wiki links]], as src/lib/wikiLinks.js and src/lib/noteLinks.js read them:
// found outside code, resolved by `folder/title` or title, and rewritten when
// the note they point at moves, so a rename through the MCP server keeps links
// working exactly like a rename in the app.
use std::collections::{HashMap, HashSet};

#[derive(Debug, PartialEq)]
pub struct Link {
    pub from: usize,
    pub to: usize,
    pub target: String,
    pub subpath: String,
    pub alias: String,
}

// `^ {0,3}(`{3,}|~{3,})`: the fence marker a line opens with, and where it ends.
fn fence_opener(line: &str) -> Option<(&str, usize)> {
    let indent = line.len() - line.trim_start_matches(' ').len();
    if indent > 3 {
        return None;
    }
    let rest = &line[indent..];
    let marker = rest.chars().next().filter(|c| *c == '`' || *c == '~')?;
    let run = rest.len() - rest.trim_start_matches(marker).len();
    (run >= 3).then(|| (&rest[..run], indent + run))
}

// The spans `/(`+)[^`]*?\1/g` matches in a line, as [from, to) offsets.
fn inline_code_spans(line: &[u8]) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let mut p = 0;
    'scan: while p < line.len() {
        if line[p] == b'`' {
            let run = line[p..].iter().take_while(|b| **b == b'`').count();
            // The regex tries the longest opening run first, then shorter ones.
            for k in (1..=run).rev() {
                let Some(q) = line[p + k..].iter().position(|b| *b == b'`').map(|i| p + k + i) else { continue };
                if line.len() >= q + k && line[q..q + k].iter().all(|b| *b == b'`') {
                    spans.push((p, q + k));
                    p = q + k;
                    continue 'scan;
                }
            }
        }
        p += 1;
    }
    spans
}

// [from, to) byte ranges of fenced code blocks and inline code spans.
pub fn code_ranges(text: &str) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    let mut fence: Option<(&str, usize)> = None; // marker, start
    let mut offset = 0;
    for line in text.split('\n') {
        let end = offset + line.len();
        let opener = fence_opener(line);
        if let Some((marker, start)) = fence {
            if let Some((run, len)) = opener {
                if run.as_bytes()[0] == marker.as_bytes()[0] && run.len() >= marker.len() && line[len..].trim().is_empty() {
                    ranges.push((start, end));
                    fence = None;
                }
            }
        } else if let Some((run, _)) = opener {
            fence = Some((run, offset));
        } else {
            ranges.extend(inline_code_spans(line.as_bytes()).into_iter().map(|(a, b)| (offset + a, offset + b)));
        }
        offset = end + 1;
    }
    if let Some((_, start)) = fence {
        ranges.push((start, text.len()));
    }
    ranges
}

// `Target#Heading|Shown text` → (target, subpath, alias).
fn parse_inner(inner: &str) -> (String, String, String) {
    let (reference, alias) = inner.split_once('|').unwrap_or((inner, ""));
    let (target, subpath) = match reference.find(['#', '^']) {
        Some(at) => (&reference[..at], &reference[at..]),
        None => (reference, ""),
    };
    (target.trim().to_string(), subpath.to_string(), alias.trim().to_string())
}

// `at` is inside one of `ranges` (code_ranges: in order, apart), found by
// halving, so a note of many links and code spans takes no time.
fn in_ranges(ranges: &[(usize, usize)], at: usize) -> bool {
    let after = ranges.partition_point(|(from, _)| *from <= at);
    after > 0 && at < ranges[after - 1].1
}

// Every [[link]] outside code (`/\[\[([^[\]\n]+?)\]\]/g`).
pub fn extract_links(text: &str) -> Vec<Link> {
    if !text.contains("[[") {
        return Vec::new();
    }
    let ranges = code_ranges(text);
    let bytes = text.as_bytes();
    let mut links = Vec::new();
    let mut p = 0;
    while p + 1 < bytes.len() {
        if bytes[p] == b'[' && bytes[p + 1] == b'[' {
            let start = p + 2;
            let len = bytes[start..].iter().take_while(|b| !matches!(b, b'[' | b']' | b'\n')).count();
            let close = start + len;
            if len > 0 && bytes.get(close..close + 2) == Some(b"]]") {
                if !in_ranges(&ranges, p) {
                    let (target, subpath, alias) = parse_inner(&text[start..close]);
                    links.push(Link { from: p, to: close + 2, target, subpath, alias });
                }
                p = close + 2;
                continue;
            }
        }
        p += 1;
    }
    links
}

// `text` with links pointed elsewhere (`map` gives a link's new target, or
// None to leave it; #heading and |shown text are kept). None if unchanged.
pub fn retarget_links(text: &str, mut map: impl FnMut(&str) -> Option<String>) -> Option<String> {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for link in extract_links(text) {
        if link.target.is_empty() {
            continue;
        }
        let Some(next) = map(&link.target).filter(|next| *next != link.target) else { continue };
        out.push_str(&text[last..link.from]);
        out.push_str("[[");
        out.push_str(&next);
        out.push_str(&link.subpath);
        if !link.alias.is_empty() {
            out.push('|');
            out.push_str(&link.alias);
        }
        out.push_str("]]");
        last = link.to;
    }
    (last > 0).then(|| out + &text[last..])
}

// A link target's comparable form: `folder/title`, parts trimmed, lowercase.
pub fn link_key(value: &str) -> String {
    value
        .replace('\\', "/")
        .split('/')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("/")
        .to_lowercase()
}

fn without_subpath(target: &str) -> &str {
    target.split(['#', '^']).next().unwrap_or("")
}

// A note as links see it. Lists of these are ordered like the app's note
// list (most recently updated first): among notes sharing a title, the
// first wins.
#[derive(Clone, Debug)]
pub struct LinkNote {
    pub path: String,
    pub title: String,
    pub folder: String,
}

impl LinkNote {
    pub fn from_path(path: &str) -> LinkNote {
        let (folder, file) = path.rsplit_once('/').unwrap_or(("", path));
        let title = strip_md(file).to_string();
        LinkNote { path: path.to_string(), title, folder: folder.to_string() }
    }

    fn folder_title(&self) -> String {
        let title = self.title.trim();
        if self.folder.is_empty() { title.to_string() } else { format!("{}/{title}", self.folder) }
    }
}

pub fn strip_md(path: &str) -> &str {
    let cut = path.len().saturating_sub(3);
    if path.is_char_boundary(cut) && path[cut..].eq_ignore_ascii_case(".md") { &path[..cut] } else { path }
}

// createLinkResolver: target → index of the note it points to.
pub struct Resolver {
    by_path: HashMap<String, usize>,
    by_title: HashMap<String, usize>,
}

impl Resolver {
    pub fn new(notes: &[LinkNote]) -> Resolver {
        let mut by_path = HashMap::new();
        let mut by_title = HashMap::new();
        for (index, note) in notes.iter().enumerate() {
            for key in [link_key(&note.folder_title()), link_key(strip_md(&note.path))] {
                if !key.is_empty() {
                    by_path.entry(key).or_insert(index);
                }
            }
            let title = link_key(&note.title);
            if !title.is_empty() {
                by_title.entry(title).or_insert(index);
            }
        }
        Resolver { by_path, by_title }
    }

    pub fn resolve(&self, target: &str) -> Option<usize> {
        let bare = without_subpath(target);
        let candidates = if bare == target { vec![target] } else { vec![target, bare] };
        candidates.into_iter().find_map(|candidate| {
            let key = link_key(candidate);
            if key.is_empty() {
                return None;
            }
            self.by_path.get(&key).or_else(|| self.by_title.get(&key)).copied()
        })
    }
}

fn unlinkable(text: &str) -> bool {
    text.contains(['[', ']', '|', '\n'])
}

// linkTextFor: the note's title, or `folder/title` when another note has the
// same title. None when it can't be a link target.
pub fn link_text_for(index: usize, notes: &[LinkNote]) -> Option<String> {
    let note = notes.get(index)?;
    let title = note.title.trim();
    if title.is_empty() || unlinkable(title) {
        return None;
    }
    let key = link_key(title);
    let shared = notes.iter().enumerate().any(|(i, other)| i != index && link_key(&other.title) == key);
    let text = if shared && !note.folder.is_empty() { format!("{}/{title}", note.folder) } else { title.to_string() };
    (!unlinkable(&text)).then_some(text)
}

// After notes moved (`before` and `after` list the same notes in the same
// order, `moved` the indices that moved): the bodies whose links would no
// longer find their note, rewritten to its new name. vaultStore.relocateNotes
// does the same in the app.
pub fn rewrite_after_move(before: &[LinkNote], after: &[LinkNote], moved: &HashSet<usize>, bodies: &[String]) -> Vec<(usize, String)> {
    let old = Resolver::new(before);
    let new = Resolver::new(after);
    bodies
        .iter()
        .enumerate()
        .filter_map(|(index, body)| {
            let next = retarget_links(body, |target| {
                let was = old.resolve(target).filter(|i| moved.contains(i))?;
                if new.resolve(target) == Some(was) {
                    return None;
                }
                link_text_for(was, after)
            })?;
            Some((index, next))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn targets(text: &str) -> Vec<String> {
        extract_links(text).into_iter().map(|l| l.target).collect()
    }

    // The cases of tests/wikiLinks.test.mjs.
    #[test]
    fn extracts_links_with_subpaths_and_aliases() {
        let links = extract_links("See [[Plan]] and [[work/Q3#Goals|goals]] and ![[img.png]].");
        let parts: Vec<_> = links.iter().map(|l| (l.target.as_str(), l.subpath.as_str(), l.alias.as_str())).collect();
        assert_eq!(parts, vec![("Plan", "", ""), ("work/Q3", "#Goals", "goals"), ("img.png", "", "")]);
        assert_eq!(targets("[[[a]]"), vec!["a"]);
        assert_eq!(targets("[[]] [[a\nb]] [[x]"), Vec::<String>::new());
    }

    #[test]
    fn links_inside_code_are_not_links() {
        let text = "a `[[no]]` b\n```\n[[nope]]\n```\n[[yes]]";
        assert_eq!(targets(text), vec!["yes"]);
        assert_eq!(code_ranges(text).len(), 2);
        // An unclosed fence runs to the end; ~~~ fences; a longer closing run.
        assert_eq!(targets("~~~\n[[a]]\n~~~~\n[[b]]\n```\n[[c]]"), vec!["b"]);
        // Backtick runs pair up the way the regex pairs them.
        assert_eq!(targets("`` [[a]] ``[[b]]`` [[c]]"), vec!["b", "c"]);
        assert_eq!(targets("``x` [[a]] ``"), Vec::<String>::new());
        // Code ranges come in order and apart, as in_ranges needs them.
        let text = "`a` [[x]]\n```\n[[y]]\n```\n`b` [[z]] `c`\n~~~\n[[w]]";
        let ranges = code_ranges(text);
        assert!(ranges.windows(2).all(|pair| pair[0].1 <= pair[1].0));
        assert_eq!(targets(text), vec!["x", "z"]);
    }

    #[test]
    fn many_links_and_code_spans_are_quick() {
        let text = "`x`[[a]]".repeat(250_000);
        let started = std::time::Instant::now();
        assert_eq!(extract_links(&text).len(), 250_000);
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
    }

    #[test]
    fn retarget_keeps_subpath_and_alias() {
        let text = "[[Old]] [[old#H|x]] [[Other]] `[[Old]]`";
        let out = retarget_links(text, |t| (t.to_lowercase() == "old").then(|| "folder/New".to_string()));
        assert_eq!(out.as_deref(), Some("[[folder/New]] [[folder/New#H|x]] [[Other]] `[[Old]]`"));
        assert_eq!(retarget_links("nothing", |_| Some("x".into())), None);
        assert_eq!(retarget_links("[[Same]]", |_| Some("Same".into())), None);
    }

    fn notes(paths: &[&str]) -> Vec<LinkNote> {
        paths.iter().map(|p| LinkNote::from_path(p)).collect()
    }

    // Checked against noteLinks.js with the same notes.
    #[test]
    fn resolves_like_the_app() {
        let list = notes(&["work/Plan.md", "Plan.md", "Ideas.md", "a/Title#1.md"]);
        let resolver = Resolver::new(&list);
        assert_eq!(resolver.resolve("plan"), Some(1)); // a path beats a bare title
        assert_eq!(Resolver::new(&notes(&["a/Plan.md", "b/Plan.md"])).resolve("plan"), Some(0)); // the first wins
        assert_eq!(resolver.resolve("Plan.md"), None);
        assert_eq!(resolver.resolve(" Work / Plan "), Some(0));
        assert_eq!(resolver.resolve("Ideas#Heading"), Some(2));
        assert_eq!(resolver.resolve("Title#1"), Some(3)); // the whole target first
        assert_eq!(resolver.resolve("Nope"), None);
        assert_eq!(link_text_for(0, &list).as_deref(), Some("work/Plan"));
        assert_eq!(link_text_for(1, &list).as_deref(), Some("Plan"));
        assert_eq!(link_text_for(2, &list).as_deref(), Some("Ideas"));
        assert_eq!(link_text_for(0, &notes(&["x/A [b].md"])), None);
    }

    #[test]
    fn rewrites_links_to_moved_notes() {
        let before = notes(&["Plan.md", "Index.md", "Other/Plan.md"]);
        let mut after = before.clone();
        after[0] = LinkNote::from_path("Projects/Roadmap.md");
        let bodies = vec![
            "self".to_string(),
            "[[Plan]] [[plan#Goals|g]] [[Other/Plan]] `[[Plan]]` [[Missing]]".to_string(),
            "[[Plan.md]]".to_string(),
        ];
        let moved = HashSet::from([0]);
        let changed = rewrite_after_move(&before, &after, &moved, &bodies);
        assert_eq!(changed, vec![(1, "[[Roadmap]] [[Roadmap#Goals|g]] [[Other/Plan]] `[[Plan]]` [[Missing]]".to_string())]);

        // A path-style link that still finds the note is left alone (a move
        // within case only), and one to a shared title gets its folder.
        let before = notes(&["A/Note.md", "B/Note.md", "Index.md"]);
        let mut after = before.clone();
        after[0] = LinkNote::from_path("C/Note.md");
        let bodies = vec![String::new(), String::new(), "[[A/Note]] and [[B/Note]]".into()];
        let changed = rewrite_after_move(&before, &after, &HashSet::from([0]), &bodies);
        assert_eq!(changed, vec![(2, "[[C/Note]] and [[B/Note]]".to_string())]);
    }
}
