// Signs the unsigned APK from scripts/reproducible-build.sh with the release key, without
// rebuilding it, so the published APK is the reproducible build plus a signature.
// Usage: node scripts/android-sign.mjs [path/to/unsigned.apk]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const releases = path.join(root, '.local/releases');
if (process.argv.length > 3) throw new Error('Usage: node scripts/android-sign.mjs [path/to/unsigned.apk]');
const unsigned = path.resolve(process.argv[2] || path.join(releases, 'offline-chess-' + version + '-unsigned.apk'));
if (!existsSync(unsigned)) throw new Error('Build the unsigned APK first with sh scripts/reproducible-build.sh.');

// The same lookups as scripts/android-build.mjs.
function firstDirectory(paths, required, message) {
  const selected = paths.find(candidate => candidate && existsSync(path.join(candidate, required)));
  if (!selected) throw new Error(message);
  return selected;
}
const sdk = firstDirectory([
  process.env.ANDROID_SDK_ROOT, process.env.ANDROID_HOME,
  path.join(homedir(), 'Library/Android/sdk'), path.join(homedir(), 'Android/Sdk'),
  '/opt/homebrew/share/android-commandlinetools', '/usr/local/share/android-commandlinetools',
], 'build-tools/36.0.0/apksigner', 'Set ANDROID_SDK_ROOT to the SDK with build-tools 36.0.0.');
const java = firstDirectory([
  process.env.JAVA_HOME, '/opt/homebrew/opt/openjdk/libexec/openjdk.jdk/Contents/Home',
  '/usr/local/opt/openjdk/libexec/openjdk.jdk/Contents/Home', '/usr/lib/jvm/default-java',
  '/usr/lib/jvm/java-17-openjdk-amd64',
], 'bin/java', 'Set JAVA_HOME to a JDK 17 or newer.');
const env = { ...process.env, JAVA_HOME: java, PATH: path.join(java, 'bin') + path.delimiter + process.env.PATH };
const apksigner = path.join(sdk, 'build-tools/36.0.0/apksigner');

// A release is signed with the existing key only. This script never creates one.
const signing = path.resolve(process.env.POCKET_CHESS_SIGNING_DIR || path.join(root, '.local/android-signing'));
const passPath = path.join(signing, 'password');
const keyPath = path.join(signing, 'pocket-chess.p12');
if (!existsSync(passPath) || !existsSync(keyPath)) {
  throw new Error('The signing directory is missing or incomplete. Restore its key and password together.');
}

const signed = path.join(releases, 'offline-chess-' + version + '.apk');
// --alignment-preserved keeps every byte of the unsigned APK, so its signature can be copied
// onto anyone's rebuild. apksigner 35 and later repads the stored entries without it.
execFileSync(apksigner, ['sign', '--ks', keyPath, '--ks-key-alias', 'pocket-chess',
  '--ks-pass', 'env:CHESS_SIGN_PASS', '--v4-signing-enabled', 'false',
  '--alignment-preserved', 'true', '--out', signed, unsigned],
{ env: { ...env, CHESS_SIGN_PASS: readFileSync(passPath, 'utf8').trim() }, stdio: 'inherit' });
const certificates = execFileSync(apksigner, ['verify', '--print-certs', signed], { env, encoding: 'utf8' });
console.log(/^Signer #1 certificate SHA-256 digest: .*$/m.exec(certificates)?.[0] ?? certificates);
console.log(signed);
