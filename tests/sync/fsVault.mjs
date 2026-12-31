// A vault folder on disk for sync engines running in Node (tests, tools):
// the same contract the app's backend gives the engine (src/lib/sync/
// vaultIO.js), with the same rules as src-tauri: writes replace atomically
// and only if the file still holds what the caller expects, deletes go to
// the vault's .trash, and folders left empty by a delete or move go.
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const skipped = (name) => name.startsWith('.') || name === 'node_modules' || name.endsWith('.qn-tmp');

async function current(file) {
  try {
    return sha(await readFile(file));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// One file under two spellings: where case doesn't count (macOS, Windows), a
// name in another case finds the file itself, which may still be renamed.
async function sameFile(a, b) {
  if (a.toLowerCase() !== b.toLowerCase()) return false;
  const [one, two] = await Promise.all([stat(a), stat(b)]);
  return one.dev === two.dev && one.ino === two.ino;
}

export function fsVault(root) {
  const abs = (path) => join(root, ...path.split('/'));
  let trashCounter = 0;

  async function walk(dir, prefix, out) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (skipped(entry.name)) continue;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push({ path, dir: true, size: 0, mtime: 0 });
        await walk(full, path, out);
      } else if (entry.isFile()) {
        const info = await stat(full);
        out.push({ path, dir: false, size: info.size, mtime: Math.floor(info.mtimeMs) });
      }
    }
    return out;
  }

  // The folders above `path` that hold nothing any more.
  async function prune(path) {
    for (let folder = dirname(path); folder !== '.'; folder = dirname(folder)) {
      try {
        await rmdir(abs(folder));
      } catch {
        return;
      }
    }
  }

  return {
    root,
    list: () => walk(root, '', []),
    read: async (path) => new Uint8Array(await readFile(abs(path))),
    async write(path, bytes, expect) {
      const file = abs(path);
      if ((await current(file)) !== expect) return { ok: false };
      await mkdir(dirname(file), { recursive: true });
      await writeFile(`${file}.qn-tmp`, bytes);
      await rename(`${file}.qn-tmp`, file);
      return { ok: true, mtime: Math.floor((await stat(file)).mtimeMs) };
    },
    async remove(path, expect) {
      const file = abs(path);
      const hash = await current(file);
      if (hash === null) return { ok: true };
      if (hash !== expect) return { ok: false };
      trashCounter += 1;
      const target = join(root, '.trash', `${Date.now()}-${trashCounter}`, ...path.split('/'));
      await mkdir(dirname(target), { recursive: true });
      await rename(file, target);
      await prune(path);
      return { ok: true };
    },
    async move(from, to, expect) {
      const source = abs(from);
      const target = abs(to);
      if ((await current(source)) !== expect) return { ok: false };
      if ((await current(target)) !== null && !(await sameFile(source, target))) return { ok: false };
      await mkdir(dirname(target), { recursive: true });
      await rename(source, target);
      await prune(from);
      return { ok: true };
    },
    // Test helpers.
    async text(path) {
      try {
        return await readFile(abs(path), 'utf8');
      } catch {
        return null;
      }
    },
    async put(path, text) {
      await mkdir(dirname(abs(path)), { recursive: true });
      await writeFile(abs(path), text);
    },
    async trash(path) {
      trashCounter += 1;
      const target = join(root, '.trash', `${Date.now()}-${trashCounter}`, ...path.split('/'));
      await mkdir(dirname(target), { recursive: true });
      await rename(abs(path), target);
    },
    async rename(from, to) {
      await mkdir(dirname(abs(to)), { recursive: true });
      await rename(abs(from), abs(to));
    },
    async files() {
      const out = {};
      for (const entry of await walk(root, '', [])) if (!entry.dir) out[entry.path] = await readFile(abs(entry.path), 'utf8');
      return out;
    },
    async trashed() {
      const out = [];
      const dir = join(root, '.trash');
      try {
        for (const batch of await readdir(dir)) {
          const walkTrash = async (d, prefix) => {
            for (const e of await readdir(d, { withFileTypes: true })) {
              if (e.isDirectory()) await walkTrash(join(d, e.name), prefix ? `${prefix}/${e.name}` : e.name);
              else out.push({ path: prefix ? `${prefix}/${e.name}` : e.name, text: await readFile(join(d, e.name), 'utf8') });
            }
          };
          await walkTrash(join(dir, batch), '');
        }
      } catch {
        // No trash.
      }
      return out;
    },
    cleanup: () => rm(root, { recursive: true, force: true })
  };
}
