# Contributing to Offline Chess

Bug reports, fixes and improvements are welcome. For anything larger than a small fix, open an issue first so the approach can be agreed before you write code.

## What the app must stay

- **Offline.** Play, review and storage run on the device. Only the GitHub build's user-initiated updater uses network access and permission to install its update. The Play build and builds without the updater request no permissions.
- **Small.** The app bundles chess.js, idb and the two offline chess engines. When proposing a runtime dependency, explain what code it replaces and its effect on download size and offline use.
- **Readable on a small phone.** Every screen has to work at 320 CSS pixels wide, in landscape, and with motion turned off.
- **Compatible with existing installs.** The application ID `com.adityasinghal.offlinechess` never changes. The app was named Pocket Chess through 1.2.0, and the backup format name and the database, cache and preference names keep that earlier name on purpose. Renaming any of them strands a player's saved games or exported backups.

## Set up

Use Node.js 22.12 or later.

```sh
npm ci
npm run build
npm test
npx playwright install chromium
npm run test:browser
```

`npm run dev` starts a development server. The browser tests load the production build, so run `npm run build` before them. [ANDROID.md](ANDROID.md) covers building the APK, and [ENGINE.md](ENGINE.md) explains the bots and the move review.

## Making a change

1. Add or update a test with the change. Unit tests live in `test/*.test.js` and run under `node --test`. Browser journeys live in `test/*.browser.mjs` and drive Chromium through Playwright.
2. Run the build, the unit tests and the browser tests. CI runs the same commands on every pull request.
3. Update the README, ENGINE.md or ANDROID.md when behavior they describe changes.
4. Write the commit subject as one sentence that says what changes for a player or a builder, for example "Undo the last player decision and any bot reply during a live game".

## Licensing

Offline Chess is licensed under [GPL-3.0-or-later](LICENSE). By submitting a contribution you agree to license it under the same terms. Third-party code, artwork or fonts need a GPL-compatible license, and their notice has to ship with the app under `public/`.

## Releases

Official APKs are built and signed by the maintainer with a key that is not in this repository. A build from your own clone works the same way but carries your signature, so it installs as a separate publisher. See [ANDROID.md](ANDROID.md).
