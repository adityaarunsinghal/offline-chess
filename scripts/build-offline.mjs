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

// The APK sends this policy as a response header. A static host may not, so the built page carries it too.
// Vite's development server injects inline styles, which is why the source index.html has no policy.
const policy = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; worker-src 'self'; "
  + "frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'self'";
const indexPath = path.join(dist, 'index.html');
const index = await readFile(indexPath, 'utf8');
const charset = '<meta charset="UTF-8">';
if (!index.includes(charset)) throw new Error('index.html is missing its charset tag.');
await writeFile(indexPath, index.replace(charset,
  charset + '\n  <meta http-equiv="Content-Security-Policy" content="' + policy + '">'));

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
