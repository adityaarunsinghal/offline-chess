import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const local = path.join(root, '.local');
const dist = path.join(root, 'dist');
const android = path.join(root, 'android');
const appId = 'com.adityasinghal.offlinechess';
const flags = process.argv.slice(2);
const debug = flags[0] === '--debug';
// An unsigned build lets a store or a reproducibility check apply its own signature.
const unsigned = flags[0] === '--unsigned';
// Google Play takes an Android App Bundle and builds the APKs it serves from it.
const bundle = flags[0] === '--bundle';
if (flags.length > 1 || (flags.length === 1 && !debug && !unsigned && !bundle)) {
  throw new Error('Usage: node scripts/android-build.mjs [--debug | --unsigned | --bundle]');
}
if (!existsSync(path.join(dist, 'index.html')) || !existsSync(path.join(dist, 'icons/icon-192.png'))) {
  throw new Error('Build the web app and its icons first with npm run build.');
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
const output = path.join(releases, 'offline-chess-' + version +
  (bundle ? '.aab' : (debug ? '-qa' : unsigned ? '-unsigned' : '') + '.apk'));
const work = mkdtempSync(path.join(local, 'android-build-'));
try {
  const res = path.join(work, 'res');
  cpSync(path.join(android, 'res'), res, { recursive: true });
  mkdirSync(path.join(res, 'drawable-nodpi'));
  cpSync(path.join(dist, 'icons/icon-192.png'), path.join(res, 'drawable-nodpi/ic_launcher.png'));
  cpSync(path.join(dist, 'icons/maskable.png'), path.join(res, 'drawable-nodpi/launcher_foreground.png'));
  let manifest = readFileSync(path.join(android, 'AndroidManifest.xml'), 'utf8');
  if (debug) manifest = manifest.replace('package="' + appId + '"', 'package="' + appId + '.qa"')
    .replace('<application', '<application android:debuggable="true"');
  const manifestPath = path.join(work, 'AndroidManifest.xml');
  writeFileSync(manifestPath, manifest);
  const resources = path.join(work, 'resources.zip');
  const packaged = path.join(work, 'unsigned.apk');
  run(androidTool('aapt2'), ['compile', '--dir', res, '-o', resources]);
  // A bundle carries its manifest and resource table as protocol buffers.
  run(androidTool('aapt2'), ['link', ...(bundle ? ['--proto-format'] : []), '-I', androidJar, '--manifest', manifestPath,
    '--version-code', String(versionCode), '--version-name', version, '-A', dist, '-o', packaged, resources]);
  const classes = path.join(work, 'classes');
  const dex = path.join(work, 'dex');
  mkdirSync(classes);
  mkdirSync(dex);
  const sourceDir = path.join(android, 'src', ...appId.split('.'));
  const sources = readdirSync(sourceDir).filter(name => name.endsWith('.java')).map(name => path.join(sourceDir, name));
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
    run(jdk('jar'), ['uf', packaged, '-C', dex, 'classes.dex']);
    const aligned = path.join(work, 'aligned.apk');
    run(androidTool('zipalign'), ['-f', '4', packaged, aligned]);
    let signed = aligned;
    if (!unsigned) {
      signed = path.join(work, 'signed.apk');
      run(androidTool('apksigner'), ['sign', '--ks', keyPath, '--ks-key-alias', 'pocket-chess',
        '--ks-pass', 'env:CHESS_SIGN_PASS', '--v4-signing-enabled', 'false', '--out', signed, aligned],
      { env: signingEnv });
      run(androidTool('apksigner'), ['verify', '--verbose', signed]);
    }
    run(androidTool('zipalign'), ['-c', '4', signed]);
    const badging = run(androidTool('aapt'), ['dump', 'badging', signed], { stdio: 'pipe', encoding: 'utf8' });
    const id = debug ? appId + '.qa' : appId;
    if (!badging.includes("package: name='" + id + "' versionCode='" + versionCode + "'") ||
        /^uses-permission/gm.test(badging)) throw new Error('APK package or requested permissions did not match.');
    renameSync(signed, output);
  }
  console.log(output);
} finally {
  rmSync(work, { recursive: true, force: true });
}
