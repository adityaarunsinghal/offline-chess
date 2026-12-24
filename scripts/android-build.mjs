import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';

const root = fileURLToPath(new URL('../', import.meta.url));
const local = path.join(root, '.local');
const dist = path.join(root, 'dist');
const android = path.join(root, 'android');
const appId = 'com.adityasinghal.offlinechess';
const flags = process.argv.slice(2);
const debug = flags.includes('--debug');
// An unsigned build lets a store or a reproducibility check apply its own signature.
const unsigned = flags.includes('--unsigned');
// Google Play takes an Android App Bundle and builds the APKs it serves from it.
const bundle = flags.includes('--bundle');
const withoutUpdater = flags.includes('--without-updater');
if (flags.some(flag => !['--debug', '--unsigned', '--bundle', '--without-updater'].includes(flag)) ||
    [debug, unsigned, bundle].filter(Boolean).length > 1 || new Set(flags).size !== flags.length) {
  throw new Error('Usage: node scripts/android-build.mjs [--debug | --unsigned | --bundle] [--without-updater]');
}
// Check for updates lives in GitHubUpdater.java and needs the two permissions marked in
// AndroidManifest.xml. Google Play does not allow an app to update itself, so a bundle never
// includes them, and --without-updater leaves them out of an APK as well.
const updater = !bundle && !withoutUpdater;
const updaterSource = 'GitHubUpdater.java';
const updaterPermissions = ['android.permission.INTERNET', 'android.permission.REQUEST_INSTALL_PACKAGES'];
if (!existsSync(path.join(dist, 'index.html')) || !existsSync(path.join(dist, 'icons/icon-192.png'))) {
  throw new Error('Build the web app and its icons first with npm run build.');
}

// Reproducible packaging. The unsigned APK must depend only on the source tree and the pinned
// toolchain in scripts/reproducible/Dockerfile: not on the clock, the time zone, the checkout
// path, the locale, or the order in which a file system lists a directory.
const pinnedJavaMajor = 21;
// Compares by code unit, so a sorted list is the same in every locale and on every file system.
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// Adds one uncompressed entry to the end of a ZIP with the fixed 1980-01-01 time that aapt2 gives
// its own entries. The jar tool would stamp the entry with the build time in the local time zone
// and recompress every other entry with whichever zlib its JDK was built against.
function appendStoredEntry(zipPath, name, data) {
  const zip = readFileSync(zipPath);
  const end = zip.length - 22;
  if (end < 0 || zip.readUInt32LE(end) !== 0x06054b50) throw new Error('Expected a ZIP without a comment: ' + zipPath);
  const entries = zip.readUInt16LE(end + 10);
  const directorySize = zip.readUInt32LE(end + 12);
  const directoryOffset = zip.readUInt32LE(end + 16);
  const nameBytes = Buffer.from(name, 'utf8');
  // Shared by both headers: version needed, no flags, stored, 00:00:00, 1980-01-01, CRC, sizes.
  const fields = Buffer.alloc(22);
  fields.writeUInt16LE(10, 0);
  fields.writeUInt16LE(0x0021, 8);
  fields.writeUInt32LE(crc32(data), 10);
  fields.writeUInt32LE(data.length, 14);
  fields.writeUInt32LE(data.length, 18);
  const lengths = Buffer.alloc(4);
  lengths.writeUInt16LE(nameBytes.length, 0);
  const localSignature = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  const centralSignature = Buffer.from([0x50, 0x4b, 0x01, 0x02, 10, 0]);
  const centralTail = Buffer.alloc(14);
  centralTail.writeUInt32LE(directoryOffset, 10);
  const local = Buffer.concat([localSignature, fields, lengths, nameBytes, data]);
  const central = Buffer.concat([centralSignature, fields, lengths, centralTail, nameBytes]);
  const ending = Buffer.from(zip.subarray(end));
  ending.writeUInt16LE(entries + 1, 8);
  ending.writeUInt16LE(entries + 1, 10);
  ending.writeUInt32LE(directorySize + central.length, 12);
  ending.writeUInt32LE(directoryOffset + local.length, 16);
  writeFileSync(zipPath, Buffer.concat([zip.subarray(0, directoryOffset), local,
    zip.subarray(directoryOffset, directoryOffset + directorySize), central, ending]));
}
// javac from JDK 25 and 27 compiles the Activity to different bytecode than JDK 21 does, so only
// the pinned release reproduces the official APK. OFFLINE_CHESS_REPRODUCIBLE=1 makes that a rule.
function checkJavaRelease(javac, environment) {
  const major = Number(/javac (\d+)/.exec(execFileSync(javac, ['-version'], { env: environment, encoding: 'utf8' }))?.[1]);
  if (major === pinnedJavaMajor) return;
  const message = 'This JDK is release ' + major + '. The official APK is compiled with JDK ' + pinnedJavaMajor
    + ', so this build will not match it byte for byte. Run scripts/reproducible-build.sh for an exact build.';
  if (process.env.OFFLINE_CHESS_REPRODUCIBLE === '1') throw new Error(message);
  console.warn('Note: ' + message);
}

function firstDirectory(paths, required, message) {
  const selected = paths.find(candidate => candidate && existsSync(path.join(candidate, required)));
  if (!selected) throw new Error(message);
  return selected;
}
const sdk = firstDirectory([
  process.env.ANDROID_SDK_ROOT, process.env.ANDROID_HOME,
  path.join(homedir(), 'Library/Android/sdk'), path.join(homedir(), 'Android/Sdk'),
  '/opt/homebrew/share/android-commandlinetools', '/usr/local/share/android-commandlinetools',
], 'platforms/android-36/android.jar', 'Set ANDROID_SDK_ROOT to the SDK with Android platform 36 and build-tools 36.0.0.');
const tools = path.join(sdk, 'build-tools/36.0.0');
if (!existsSync(path.join(tools, 'aapt2'))) throw new Error('Install Android build-tools 36.0.0 with sdkmanager "build-tools;36.0.0".');
const androidJar = path.join(sdk, 'platforms/android-36/android.jar');
const java = firstDirectory([
  process.env.JAVA_HOME, '/opt/homebrew/opt/openjdk/libexec/openjdk.jdk/Contents/Home',
  '/usr/local/opt/openjdk/libexec/openjdk.jdk/Contents/Home', '/usr/lib/jvm/default-java',
  '/usr/lib/jvm/java-17-openjdk-amd64',
], 'bin/javac', 'Set JAVA_HOME to a JDK 17 or newer.');
const env = { ...process.env, JAVA_HOME: java, PATH: path.join(java, 'bin') + path.delimiter + process.env.PATH };
const run = (binary, args, options = {}) => execFileSync(binary, args, { env, stdio: 'inherit', ...options });
const jdk = binary => path.join(java, 'bin', binary);
const quiet = (binary, args, options = {}) => {
  try {
    return run(binary, args, { stdio: 'pipe', encoding: 'utf8', ...options });
  } catch (error) {
    throw new Error([error.stdout, error.stderr].filter(Boolean).join('\n') || error.message);
  }
};
// bundletool comes from a package manager, or BUNDLETOOL names its executable or its .jar file.
function bundletool(args) {
  const custom = process.env.BUNDLETOOL;
  try {
    return custom?.endsWith('.jar') ? run(jdk('java'), ['-jar', custom, ...args], { stdio: 'pipe', encoding: 'utf8' })
      : run(custom || 'bundletool', args, { stdio: 'pipe', encoding: 'utf8' });
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Install bundletool, or set BUNDLETOOL to its executable or its .jar file.');
    throw new Error([error.stdout, error.stderr].filter(Boolean).join('\n') || error.message);
  }
}
const androidTool = binary => path.join(tools, binary);
if (!debug) checkJavaRelease(jdk('javac'), env);
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const { version } = pkg;
const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number);
if (!parts || parts[0] > 2100 || parts[1] > 999 || parts[2] > 999) throw new Error('Use a numeric Android release version (major.minor.patch).');
const versionCode = parts[0] * 1000000 + parts[1] * 1000 + parts[2];
// Store tooling reads the code as a literal, so package.json records it beside the version.
if (pkg.android?.versionCode !== versionCode) {
  throw new Error('Set android.versionCode in package.json to ' + versionCode + ' for version ' + version + '.');
}

mkdirSync(local, { recursive: true, mode: 0o700 });
const signing = debug ? path.join(local, 'android-qa-signing')
  : path.resolve(process.env.POCKET_CHESS_SIGNING_DIR || path.join(local, 'android-signing'));
const passPath = path.join(signing, 'password');
const keyPath = path.join(signing, 'pocket-chess.p12');
if (!unsigned && !existsSync(signing)) {
  // Publish a complete key and its password together, including on concurrent first builds.
  mkdirSync(path.dirname(signing), { recursive: true, mode: 0o700 });
  const tempKey = mkdtempSync(path.join(path.dirname(signing), '.new-chess-key-'));
  try {
    const password = randomBytes(32).toString('base64url');
    writeFileSync(path.join(tempKey, 'password'), password, { mode: 0o600 });
    const newKey = path.join(tempKey, 'pocket-chess.p12');
    run(jdk('keytool'), ['-genkeypair', '-keystore', newKey, '-storetype', 'PKCS12',
      '-alias', 'pocket-chess', '-storepass:env', 'CHESS_SIGN_PASS', '-keypass:env', 'CHESS_SIGN_PASS',
      '-keyalg', 'RSA', '-keysize', '3072', '-validity', '12000', '-dname', 'CN=Pocket Chess'],
    { env: { ...env, CHESS_SIGN_PASS: password } });
    chmodSync(newKey, 0o600);
    try {
      renameSync(tempKey, signing);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
    }
  } finally {
    rmSync(tempKey, { recursive: true, force: true });
  }
}
if (!unsigned && (!existsSync(passPath) || !existsSync(keyPath))) {
  throw new Error('The signing directory is incomplete. Restore its key and password together.');
}

const releases = path.join(local, 'releases');
mkdirSync(releases, { recursive: true, mode: 0o700 });
const output = path.join(releases, 'offline-chess-' + version + (withoutUpdater ? '-without-updater' : '') +
  (bundle ? '.aab' : (debug ? '-qa' : unsigned ? '-unsigned' : '') + '.apk'));
const work = mkdtempSync(path.join(local, 'android-build-'));
try {
  const res = path.join(work, 'res');
  cpSync(path.join(android, 'res'), res, { recursive: true });
  mkdirSync(path.join(res, 'drawable-nodpi'));
  cpSync(path.join(dist, 'icons/icon-192.png'), path.join(res, 'drawable-nodpi/ic_launcher.png'));
  cpSync(path.join(dist, 'icons/maskable.png'), path.join(res, 'drawable-nodpi/launcher_foreground.png'));
  let manifest = readFileSync(path.join(android, 'AndroidManifest.xml'), 'utf8');
  const permissionLine = name => new RegExp('^ *<uses-permission android:name="' + name.replaceAll('.', '\\.') + '" */>\\n', 'm');
  const declared = [...manifest.matchAll(/<uses-permission android:name="([^"]+)"/g)].map(match => match[1]);
  if (declared.join() !== updaterPermissions.join()) {
    throw new Error('AndroidManifest.xml should request exactly ' + updaterPermissions.join(' and ') + ', for the updater.');
  }
  if (!updater) for (const name of updaterPermissions) manifest = manifest.replace(permissionLine(name), '');
  // A QA build can be pointed at a test server on the emulator's host for Check for updates.
  if (debug) manifest = manifest.replace('package="' + appId + '"', 'package="' + appId + '.qa"')
    .replace('android:authorities="' + appId + '.history"', 'android:authorities="' + appId + '.qa.history"')
    .replace('<application', '<application android:debuggable="true"')
    .replace('android:usesCleartextTraffic="false"', 'android:usesCleartextTraffic="' + updater + '"');
  const manifestPath = path.join(work, 'AndroidManifest.xml');
  writeFileSync(manifestPath, manifest);
  const resources = path.join(work, 'resources.zip');
  const packaged = path.join(work, 'unsigned.apk');
  // Copy PNGs as they are: aapt2's recompression is one more thing that could vary.
  run(androidTool('aapt2'), ['compile', '--no-crunch', '--dir', res, '-o', resources]);
  // A bundle carries its manifest and resource table as protocol buffers.
  run(androidTool('aapt2'), ['link', ...(bundle ? ['--proto-format'] : []), '-I', androidJar, '--manifest', manifestPath,
    '--version-code', String(versionCode), '--version-name', version, '-A', dist, '-o', packaged, resources]);
  const classes = path.join(work, 'classes');
  const dex = path.join(work, 'dex');
  mkdirSync(classes);
  mkdirSync(dex);
  const sourceDir = path.join(android, 'src', ...appId.split('.'));
  const sources = readdirSync(sourceDir).filter(name => name.endsWith('.java') && (updater || name !== updaterSource))
    .sort(byName).map(name => path.join(sourceDir, name));
  if (updater && !sources.some(file => path.basename(file) === updaterSource)) throw new Error('Missing ' + updaterSource + '.');
  run(jdk('javac'), ['--release', '8', '-parameters', '-Xlint:-options', '-encoding', 'UTF-8',
    '-classpath', androidJar, '-d', classes, ...sources]);
  const compiled = path.join(work, 'classes.jar');
  run(jdk('jar'), ['cf', compiled, '-C', classes, '.']);
  run(androidTool('d8'), ['--lib', androidJar, '--min-api', '26', '--output', dex, compiled]);
  const signingEnv = unsigned ? env : { ...env, CHESS_SIGN_PASS: readFileSync(passPath, 'utf8').trim() };
  if (bundle) {
    // The base module holds what the APK holds, with the manifest and the code in folders of their own.
    const base = path.join(work, 'base');
    mkdirSync(path.join(base, 'manifest'), { recursive: true });
    run(jdk('jar'), ['xf', packaged], { cwd: base });
    renameSync(path.join(base, 'AndroidManifest.xml'), path.join(base, 'manifest/AndroidManifest.xml'));
    renameSync(dex, path.join(base, 'dex'));
    const moduleZip = path.join(work, 'base.zip');
    run(jdk('jar'), ['cMf', moduleZip, '-C', base, '.']);
    const built = path.join(work, 'built.aab');
    bundletool(['build-bundle', '--modules=' + moduleZip, '--output=' + built]);
    // Play checks the upload against this key; a bundle takes a JAR signature, not an APK one.
    const signedBundle = path.join(work, 'signed.aab');
    quiet(jdk('jarsigner'), ['-keystore', keyPath, '-storetype', 'PKCS12', '-storepass:env', 'CHESS_SIGN_PASS',
      '-sigalg', 'SHA256withRSA', '-digestalg', 'SHA-256', '-signedjar', signedBundle, built, 'pocket-chess'],
    { env: signingEnv });
    if (!/^jar verified\.$/m.test(quiet(jdk('jarsigner'), ['-verify', signedBundle]))) {
      throw new Error('The bundle signature did not verify.');
    }
    bundletool(['validate', '--bundle=' + signedBundle]);
    const bundled = bundletool(['dump', 'manifest', '--bundle=' + signedBundle]);
    if (!bundled.includes('package="' + appId + '"') || !bundled.includes('android:versionCode="' + versionCode + '"') ||
        !bundled.includes('android:targetSdkVersion="36"') || bundled.includes('<uses-permission')) {
      throw new Error('Bundle package, version, target or requested permissions did not match.');
    }
    renameSync(signedBundle, output);
  } else {
    appendStoredEntry(packaged, 'classes.dex', readFileSync(path.join(dex, 'classes.dex')));
    const aligned = path.join(work, 'aligned.apk');
    run(androidTool('zipalign'), ['-f', '4', packaged, aligned]);
    let signed = aligned;
    if (!unsigned) {
      signed = path.join(work, 'signed.apk');
      run(androidTool('apksigner'), ['sign', '--ks', keyPath, '--ks-key-alias', 'pocket-chess',
        '--ks-pass', 'env:CHESS_SIGN_PASS', '--v4-signing-enabled', 'false',
        // Without this, apksigner 35 and later repads every stored entry, and the signed APK no
        // longer equals the unsigned build plus a signature.
        '--alignment-preserved', 'true', '--out', signed, aligned],
      { env: signingEnv });
      run(androidTool('apksigner'), ['verify', '--verbose', signed]);
    }
    run(androidTool('zipalign'), ['-c', '4', signed]);
    const badging = run(androidTool('aapt'), ['dump', 'badging', signed], { stdio: 'pipe', encoding: 'utf8' });
    const id = debug ? appId + '.qa' : appId;
    const requested = [...badging.matchAll(/^uses-permission: name='([^']+)'/gm)].map(match => match[1]).sort(byName);
    if (!badging.includes("package: name='" + id + "' versionCode='" + versionCode + "'") ||
        requested.join() !== (updater ? updaterPermissions : []).join()) {
      throw new Error('APK package or requested permissions did not match: ' + (requested.join(', ') || 'none') + '.');
    }
    renameSync(signed, output);
  }
  console.log(output);
} finally {
  rmSync(work, { recursive: true, force: true });
}
