// node screenshots.mjs <result.xcresult> <folder>: the pictures the interface
// tests took, under the names they gave them.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [result, folder] = process.argv.slice(2);
const raw = mkdtempSync(join(tmpdir(), 'shots-'));
execFileSync('xcrun', ['xcresulttool', 'export', 'attachments', '--path', result, '--output-path', raw], { stdio: 'inherit' });
mkdirSync(folder, { recursive: true });
let count = 0;
for (const test of JSON.parse(readFileSync(join(raw, 'manifest.json'), 'utf8'))) {
  for (const { exportedFileName, suggestedHumanReadableName: name } of test.attachments) {
    if (!/\.(png|mp4)$/.test(name)) continue;
    // "01 Notes_0_<uuid>.png"
    const plain = name.replace(/_\d+_[0-9A-F-]{36}(?=\.\w+$)/i, '').replace(/[^\w .,-]/g, '_');
    copyFileSync(join(raw, exportedFileName), join(folder, plain));
    count += 1;
  }
}
console.log(`${count} files in ${folder}`);
