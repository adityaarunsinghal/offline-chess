# Privacy policy

Last updated: 22 December 2026

Offline Chess does not collect or share any personal data. It goes online only when you tap Check for updates, as described below.

## What stays on your device

The app stores your games, moves, practice rating, settings and cached move analysis in its own private storage on your device. Nothing identifies you: exported games name the human side "Player". By default it keeps the moves of your 50 most recent finished games and a summary of older ones. You can change this in Settings under Saved games.

## Network use

The game, the bots, the move review and your saved games never use the network. The page that shows them runs in Android's WebView with network loads switched off.

The APK published on GitHub has one exception: Check for updates, under About in Settings. It goes online only when you tap it. For this alone the app requests two Android permissions: network access, and permission to install apps, which Android lists as Install unknown apps and leaves off until you allow it. When you tap Check for updates, the app asks GitHub's public API for the newest release of Offline Chess. If you then tap Download and install, it downloads that release's APK from GitHub and hands it to Android, which asks you to confirm. GitHub receives the usual details of these requests, such as your IP address and the app's version, and GitHub's own privacy statement applies to them. Apart from those details the app sends nothing about you or your games, and it never checks on its own.

A build for Google Play has no Check for updates and requests no permissions, so Android does not let it open a network connection.

The app contains no advertising, analytics, crash reporting or other third-party services.

## Backups and exports

Android's cloud backup is turned off for the app's data. A backup or PGN file is created only when you export one, and it is written to the location you choose in Android's document picker. That file holds your games and rating history. What happens to it afterwards is up to you.

## Deleting your data

Uninstall the app, or clear its storage in Android settings. That removes everything the app has stored.

## Browser edition

The same code can run in a web browser, where it keeps its data in that browser's storage for the site. This project does not operate a hosted copy. If you use a copy hosted by someone else, their server can log the usual request details, which this policy does not cover.

## Where you download it

The service you download the app from, such as GitHub or an app store, applies its own privacy policy to that download.

## Changes and contact

Changes to this policy are recorded in the repository history. For questions, open an issue at <https://github.com/adityaarunsinghal/offline-chess/issues>.
