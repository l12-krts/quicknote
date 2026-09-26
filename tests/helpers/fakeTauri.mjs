// In-memory stand-in for '@tauri-apps/plugin-fs' and '@tauri-apps/api/path', so
// storage.js can be exercised in Node without touching a real disk. Tests steer
// it through `fake.hooks[op]`: a hook may throw (a failed call) or return a
// promise that never settles (a hung call).

export const BaseDirectory = { AppData: 14 };

export const fake = {
  files: new Map(), // key -> { path, content }
  dirs: new Map(), // key -> path
  caseInsensitive: true,
  calls: [],
  hooks: {}
};

const clean = (path) => String(path).replace(/\\/g, '/').replace(/\/+$/, '');
const norm = (path) => (fake.caseInsensitive ? clean(path).toLowerCase() : clean(path));
const parentOf = (path) => clean(path).split('/').slice(0, -1).join('/');
const baseName = (path) => clean(path).split('/').pop();

function ensureDirs(dirPath) {
  const parts = clean(dirPath).split('/');
  for (let i = 1; i <= parts.length; i += 1) {
    const dir = parts.slice(0, i).join('/');
    if (dir && !fake.dirs.has(norm(dir))) fake.dirs.set(norm(dir), dir);
  }
}

// Like Windows/macOS: overwriting an existing file keeps its on-disk spelling.
export function putFile(path, content) {
  ensureDirs(parentOf(path));
  const existing = fake.files.get(norm(path));
  fake.files.set(norm(path), { path: existing ? existing.path : clean(path), content });
}

export function readFake(path) {
  return fake.files.get(norm(path))?.content;
}

export function listFake() {
  return [...fake.files.values()].map((file) => file.path).sort();
}

export function resetFakeFs({ caseInsensitive = true } = {}) {
  fake.files.clear();
  fake.dirs.clear();
  fake.calls.length = 0;
  fake.hooks = {};
  fake.caseInsensitive = caseInsensitive;
}

async function record(op, path, extra) {
  fake.calls.push({ op, path: clean(path), extra });
  const hook = fake.hooks[op];
  if (hook) await hook(clean(path), extra);
}

export async function mkdir(path) {
  await record('mkdir', path);
  ensureDirs(path);
}

export async function readDir(path) {
  await record('readDir', path);
  const key = norm(path);
  if (!fake.dirs.has(key)) throw new Error(`readDir: no such directory '${path}'`);
  const entries = [];
  for (const dir of fake.dirs.values()) {
    if (norm(parentOf(dir)) === key) entries.push({ name: baseName(dir), isDirectory: true, isFile: false });
  }
  for (const file of fake.files.values()) {
    if (norm(parentOf(file.path)) === key) entries.push({ name: baseName(file.path), isDirectory: false, isFile: true });
  }
  return entries;
}

export async function readTextFile(path) {
  await record('readTextFile', path);
  const file = fake.files.get(norm(path));
  if (!file) throw new Error(`readTextFile: no such file '${path}'`);
  return file.content;
}

export async function writeTextFile(path, text) {
  await record('writeTextFile', path, text);
  if (!fake.dirs.has(norm(parentOf(path)))) throw new Error(`writeTextFile: no parent folder for '${path}'`);
  putFile(path, text);
}

export async function writeFile(path, bytes) {
  await record('writeFile', path);
  putFile(path, `<${bytes?.length || 0} bytes>`);
}

export async function exists(path) {
  await record('exists', path);
  return fake.files.has(norm(path)) || fake.dirs.has(norm(path));
}

export async function remove(path, options) {
  await record('remove', path, options);
  const key = norm(path);
  if (fake.files.delete(key)) return;
  if (!fake.dirs.has(key)) throw new Error(`remove: no such path '${path}'`);
  const inside = (candidate) => candidate === key || candidate.startsWith(`${key}/`);
  const hasChildren = [...fake.files.keys(), ...fake.dirs.keys()].some((other) => other !== key && inside(other));
  if (hasChildren && !options?.recursive) throw new Error(`remove: folder not empty '${path}'`);
  for (const fileKey of [...fake.files.keys()]) if (inside(fileKey)) fake.files.delete(fileKey);
  for (const dirKey of [...fake.dirs.keys()]) if (inside(dirKey)) fake.dirs.delete(dirKey);
}

// Like std::fs::rename: replaces an existing target, which takes the new spelling.
export async function rename(oldPath, newPath, options) {
  await record('rename', oldPath, { newPath: clean(newPath), options });
  const file = fake.files.get(norm(oldPath));
  if (!file) throw new Error(`rename: no such file '${oldPath}'`);
  if (!fake.dirs.has(norm(parentOf(newPath)))) throw new Error(`rename: no parent folder for '${newPath}'`);
  fake.files.delete(norm(oldPath));
  fake.files.set(norm(newPath), { path: clean(newPath), content: file.content });
}

export async function appDataDir() {
  return 'C:\\QuickNoteTest\\';
}
