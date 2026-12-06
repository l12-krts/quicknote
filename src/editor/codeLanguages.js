// The icon a fenced code block's header shows for its language (Tabler's
// brand icons where the language has one, a generic one where it doesn't),
// and the name its hover label reads. The header is CodeMirror DOM, not
// React, so each icon is turned into an SVG string once and kept.
import {
  TbBrandAngular,
  TbBrandAstro,
  TbBrandCpp,
  TbBrandCSharp,
  TbBrandCss3,
  TbBrandDocker,
  TbBrandGolang,
  TbBrandGraphql,
  TbBrandHtml5,
  TbBrandJavascript,
  TbBrandKotlin,
  TbBrandMysql,
  TbBrandPhp,
  TbBrandPowershell,
  TbBrandPrisma,
  TbBrandPython,
  TbBrandReact,
  TbBrandRust,
  TbBrandSass,
  TbBrandSolidjs,
  TbBrandSvelte,
  TbBrandSwift,
  TbBrandTerraform,
  TbBrandTypescript,
  TbBrandVue,
  TbCode,
  TbCoffee,
  TbFileDiff,
  TbFileText,
  TbFileTypeCsv,
  TbFileTypeSvg,
  TbFileTypeXml,
  TbJson,
  TbLetterC,
  TbMarkdown,
  TbMath,
  TbRegex,
  TbSettings,
  TbSql,
  TbTerminal2,
  TbToml
} from 'react-icons/tb';

// [icon, name, ...the names a fence may use for it].
const LANGUAGES = [
  [TbBrandPython, 'Python', 'python', 'py', 'py3', 'python3', 'pyw', 'ipython'],
  [TbBrandJavascript, 'JavaScript', 'javascript', 'js', 'mjs', 'cjs', 'node', 'nodejs'],
  [TbBrandTypescript, 'TypeScript', 'typescript', 'ts', 'mts', 'cts'],
  [TbBrandReact, 'JSX', 'jsx'],
  [TbBrandReact, 'TSX', 'tsx'],
  [TbBrandCpp, 'C++', 'cpp', 'c++', 'cxx', 'cc', 'hpp', 'hxx', 'h++', 'cplusplus'],
  [TbLetterC, 'C', 'c', 'h'],
  [TbBrandCSharp, 'C#', 'csharp', 'cs', 'c#', 'dotnet'],
  [TbBrandGolang, 'Go', 'go', 'golang'],
  [TbBrandRust, 'Rust', 'rust', 'rs'],
  [TbBrandPhp, 'PHP', 'php'],
  [TbBrandHtml5, 'HTML', 'html', 'htm', 'xhtml'],
  [TbBrandCss3, 'CSS', 'css', 'less', 'stylus'],
  [TbBrandSass, 'Sass', 'scss', 'sass'],
  [TbBrandVue, 'Vue', 'vue'],
  [TbBrandSvelte, 'Svelte', 'svelte'],
  [TbBrandAstro, 'Astro', 'astro'],
  [TbBrandAngular, 'Angular', 'angular'],
  [TbBrandSolidjs, 'Solid', 'solid', 'solidjs'],
  [TbBrandKotlin, 'Kotlin', 'kotlin', 'kt', 'kts'],
  [TbBrandSwift, 'Swift', 'swift'],
  [TbCoffee, 'Java', 'java'],
  [TbBrandDocker, 'Dockerfile', 'dockerfile', 'docker', 'containerfile'],
  [TbBrandMysql, 'MySQL', 'mysql', 'mariadb'],
  [TbSql, 'SQL', 'sql', 'pgsql', 'postgres', 'postgresql', 'psql', 'plsql', 'sqlite', 'tsql', 'mssql'],
  [TbBrandGraphql, 'GraphQL', 'graphql', 'gql'],
  [TbBrandPrisma, 'Prisma', 'prisma'],
  [TbBrandTerraform, 'Terraform', 'terraform', 'tf', 'hcl'],
  [TbBrandPowershell, 'PowerShell', 'powershell', 'ps1', 'psm1', 'pwsh'],
  [TbTerminal2, 'Bash', 'bash'],
  [TbTerminal2, 'Zsh', 'zsh'],
  [TbTerminal2, 'Fish', 'fish'],
  [TbTerminal2, 'Shell', 'shell', 'sh', 'ksh', 'console', 'shellsession', 'terminal'],
  [TbTerminal2, 'Batch', 'bat', 'cmd', 'batch'],
  [TbJson, 'JSON', 'json', 'jsonc', 'json5', 'jsonl', 'ndjson'],
  [TbToml, 'TOML', 'toml'],
  [TbSettings, 'YAML', 'yaml', 'yml'],
  [TbSettings, 'INI', 'ini', 'conf', 'cfg', 'properties', 'env', 'dotenv'],
  [TbFileTypeXml, 'XML', 'xml', 'xsl', 'xslt', 'plist'],
  [TbFileTypeSvg, 'SVG', 'svg'],
  [TbFileTypeCsv, 'CSV', 'csv', 'tsv'],
  [TbMarkdown, 'Markdown', 'markdown', 'md', 'mdx'],
  [TbMath, 'LaTeX', 'latex', 'tex', 'katex'],
  [TbFileDiff, 'Diff', 'diff', 'patch'],
  [TbRegex, 'Regex', 'regex', 'regexp'],
  [TbFileText, 'Text', 'text', 'txt', 'plain', 'plaintext']
];

const BY_ALIAS = new Map();
for (const [icon, name, ...aliases] of LANGUAGES) {
  for (const alias of aliases) BY_ALIAS.set(alias, { icon, name });
}

// { icon, name } for a fence's language word ('' when there's none): a
// language it doesn't know keeps its own word as its name, with the generic
// code icon.
export function codeLanguage(lang) {
  const word = String(lang ?? '').trim();
  if (!word) return BY_ALIAS.get('text');
  return BY_ALIAS.get(word.toLowerCase()) || { icon: TbCode, name: word };
}

// ---- Icons as SVG strings -----------------------------------------------------------

const escapeAttribute = (value) => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
// React's camelCase SVG props (strokeWidth) as attributes (stroke-width).
const attributeName = (name) => (name === 'viewBox' ? name : name.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`));

function attributes(props) {
  return Object.entries(props)
    .filter(([name, value]) => name !== 'children' && name !== 'key' && value != null && typeof value !== 'object' && typeof value !== 'function')
    .map(([name, value]) => ` ${attributeName(name)}="${escapeAttribute(value)}"`)
    .join('');
}

function markup(children) {
  return [children].flat(Infinity).filter((child) => child && typeof child.type === 'string')
    .map((child) => `<${child.type}${attributes(child.props)}>${markup(child.props.children)}</${child.type}>`)
    .join('');
}

// A react-icons icon is an element whose props carry the <svg>'s attributes
// (`attr`) and its shapes (`children`): read them, rather than render it.
export function iconSvg(Icon) {
  const { attr = {}, children } = Icon({}).props;
  return `<svg${attributes(attr)} aria-hidden="true" focusable="false">${markup(children)}</svg>`;
}

const svgCache = new Map();

export function codeLanguageSvg(icon) {
  if (!svgCache.has(icon)) svgCache.set(icon, iconSvg(icon));
  return svgCache.get(icon);
}
