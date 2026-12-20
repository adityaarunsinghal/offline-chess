import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
async function walk(folder) {
  const files = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else if (entry.isFile() && full !== path.join(dist, 'sw.js')) files.push(full);
  }
  return files.sort();
}

const assets = [];
for (const file of await walk(dist)) {
  const contents = await readFile(file);
  assets.push({
    url: '/' + path.relative(dist, file).split(path.sep).map(encodeURIComponent).join('/'),
    integrity: 'sha256-' + createHash('sha256').update(contents).digest('base64'),
  });
}
const template = await readFile(new URL('./sw-template.js', import.meta.url), 'utf8');
const revision = createHash('sha256').update(template).update(JSON.stringify(assets)).digest('hex').slice(0, 16);
await writeFile(path.join(dist, 'sw.js'),
  template.replace('/* ASSETS */ []', JSON.stringify(assets)).replace('__REVISION__', revision));
console.log('Prepared ' + assets.length + ' offline assets (' + revision + ').');
