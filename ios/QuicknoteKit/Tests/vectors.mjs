// Writes Tests/QuicknoteKitTests/Vectors: what the desktop's own modules make
// of a lot of input, for the Swift tests to compare with. Both apps read and
// write the same files, so they have to agree byte for byte. Run it again
// after changing one of these modules:
//
//   node ios/QuicknoteKit/Tests/vectors.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { charts, links, merge, notes, paths, tables } from './vectorInput.mjs';

const folder = new URL('./QuicknoteKitTests/Vectors/', import.meta.url);
mkdirSync(folder, { recursive: true });
for (const [name, make] of Object.entries({ charts, links, merge, notes, paths, tables })) {
  writeFileSync(new URL(`${name}.json`, folder), `${JSON.stringify(make(), null, 1)}\n`);
}
