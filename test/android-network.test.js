// What the documentation promises about the network, held to the source: only GitHubUpdater goes
// online, the WebView that shows the game cannot, and a release keeps the shape the updater reads.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

const file = name => readFile(new URL('../' + name, import.meta.url), 'utf8');
const javaDir = 'android/src/com/adityasinghal/offlinechess/';

test('only GitHubUpdater.java opens network connections', async () => {
  const names = (await readdir(new URL('../' + javaDir, import.meta.url))).filter(name => name.endsWith('.java')).sort();
  assert.deepEqual(names, ['GitHubUpdater.java', 'HistoryProvider.java', 'MainActivity.java']);
  const network = /\bjava\.net\.|openConnection|HttpsURLConnection|\bSocket\b|DownloadManager|android\.net\.http/;
  const reaching = [];
  for (const name of names) if (network.test(await file(javaDir + name))) reaching.push(name);
  assert.deepEqual(reaching, ['GitHubUpdater.java']);
});

test('the WebView and its service workers keep network loads blocked', async () => {
  const activity = await file(javaDir + 'MainActivity.java');
  assert.match(activity, /\bsettings\.setBlockNetworkLoads\(true\);/);
  assert.match(activity, /getServiceWorkerWebSettings\(\)\.setBlockNetworkLoads\(true\);/);
  // Only a QA build (npm run android -- --debug) turns cleartext on, for its local test server.
  assert.match(await file('android/AndroidManifest.xml'), /android:usesCleartextTraffic="false"/);
});

test('the manifest asks for exactly the two permissions the updater needs, and the Play bundle drops them', async () => {
  const manifest = await file('android/AndroidManifest.xml');
  const permissions = [...manifest.matchAll(/<uses-permission android:name="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(permissions, ['android.permission.INTERNET', 'android.permission.REQUEST_INSTALL_PACKAGES']);
  const build = await file('scripts/android-build.mjs');
  assert.match(build, /const updater = !bundle && !withoutUpdater;/);
  assert.match(build, /const updaterSource = 'GitHubUpdater\.java';/);
});

test('the updater reads the repository, tag and asset name that releases are published with', async () => {
  const updater = await file(javaDir + 'GitHubUpdater.java');
  const { repository, version } = JSON.parse(await file('package.json'));
  const slug = /github\.com\/([^/]+\/[^/.]+)/.exec(repository.url)[1];
  assert.match(updater, new RegExp('REPOSITORY = "' + slug + '"'));
  assert.match(updater, /ASSET = "offline-chess\.apk"/);
  assert.match('v' + version, /^v\d{1,4}\.\d{1,3}\.\d{1,3}$/);
  const publishing = await file('ANDROID.md');
  const sourceNotice = await file('public/licenses/stockfish-SOURCE.txt');
  const artifact = sourceNotice.match(/releases\/download\/[^/\s]+\/(\S+\.tar\.gz)/)[1];
  assert.ok(publishing.includes('source_archive=".local/releases/v$version/' + artifact + '"'));
  assert.match(publishing, /gh release create "v\$version" \/tmp\/offline-chess\.apk "\$source_archive"/);
  for (const ext of ['js', 'wasm']) {
    const filename = 'stockfish-19-lite-single.' + ext;
    const bytes = await readFile(new URL('../public/engine/stockfish/' + filename, import.meta.url));
    assert.ok(sourceNotice.includes(createHash('sha256').update(bytes).digest('hex') + '  ' + filename));
  }
});

test('Android 9 and 10 collect APK certificates before the updater checks SigningInfo', async () => {
  const updater = await file(javaDir + 'GitHubUpdater.java');
  assert.match(updater, /int flags = Build\.VERSION\.SDK_INT >= 28 \? PackageManager\.GET_SIGNING_CERTIFICATES : PackageManager\.GET_SIGNATURES;/);
  assert.match(updater, /int archiveFlags = flags;/);
  assert.match(updater, /if \(Build\.VERSION\.SDK_INT == 28 \|\| Build\.VERSION\.SDK_INT == 29\) \{\s*archiveFlags \|= PackageManager\.GET_SIGNATURES;\s*\}/);
  assert.match(updater, /getPackageArchiveInfo\(apk\.getPath\(\), archiveFlags\)/);
  assert.match(updater, /signers\(manager\.getPackageInfo\(app\.getPackageName\(\), flags\)\)/);
});

test('the page can only ask the updater for its own four steps', async () => {
  const page = await file('src/updates.js');
  const calls = [...page.matchAll(/bridge\(\)\??(?:\.(\w+)|\[(\w+)\])/g)].map(match => match[1] || match[2]).sort();
  assert.deepEqual([...new Set(calls)], ['action', 'check', 'openReleasePage', 'state']);
  assert.match(page, /const actions = new Set\(\['check', 'install', 'allowInstalls'\]\);/);
  assert.match(page, /if \(actions\.has\(action\)\) bridge\(\)\[action\]\(\);/);
});
