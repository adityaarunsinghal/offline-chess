# Security policy

## Supported versions

Security fixes go into the latest release. Older releases are not patched, so update to the newest APK first.

## Report a vulnerability

Report it privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**, or go straight to the [private report form](https://github.com/adityaarunsinghal/offline-chess/security/advisories/new). Do not open a public issue for a vulnerability.

Include the app version, your Android and Android System WebView versions, and the steps or file that trigger the problem. This is a volunteer project, so response times vary.

## What is in scope

- Backup files. A crafted JSON backup that a player is persuaded to import must not run code, corrupt other data, or make the app unusable.
- The Android wrapper: the WebView configuration, the file picker bridge and the asset loader.
- Check for updates (`GitHubUpdater.java`): anything that makes the app install something other than a newer official release signed with the certificate below, or go online without a tap.
- The build and release scripts in this repository.

The app opens network connections only from Check for updates, after a tap, to GitHub. A finding that depends on a modified APK or on another app already running with elevated privileges is out of scope.

## Verify a release

Every official APK is signed with one certificate. Its SHA-256 fingerprint is `9de1e0aa713ea7eee5fb0fc6e28a1f2b817e413974142586537e076597a933ee`. Compare it with the output of `apksigner verify --print-certs offline-chess.apk`.
