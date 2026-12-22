# F-Droid build recipe (draft)

`metadata/com.adityasinghal.offlinechess.yml` is the build metadata F-Droid needs to build Offline Chess from source and publish the developer-signed APK. It has not been submitted. The file belongs in the `metadata/` directory of [fdroiddata](https://gitlab.com/fdroid/fdroiddata), which is why it sits under `fdroid/metadata/` here.

## What the recipe does

- Installs the same Node.js archive as `scripts/reproducible/Dockerfile` and checks its SHA-256. F-Droid's build server already provides Debian trixie with OpenJDK 21, and `sdkmanager` adds platform 36 and build-tools 36.0.0.
- Runs `npm ci`, `npm run build` and `node scripts/android-build.mjs --unsigned`. `OFFLINE_CHESS_REPRODUCIBLE=1` stops the build if the JDK is not release 21.
- Downloads `offline-chess.apk` from the GitHub release of the same version (`Binaries`), copies its signature onto F-Droid's own build and publishes the developer-signed APK only if that signature verifies. `AllowedAPKSigningKeys` holds the SHA-256 of the release certificate.
- Finds new versions from `v<version>` tags, reading the version name and code from `package.json`.

The name, summary, description, icon, screenshots and changelogs come from `fastlane/metadata/android/en-US/` in this repository, so the recipe does not repeat them.

## Before submitting

1. Set `commit` to the full hash of the release tag, and `versionName`, `versionCode`, `CurrentVersion` and `CurrentVersionCode` to that release. F-Droid asks for a hash here, not a tag name.
2. Publish that release as described in `ANDROID.md`, so the APK at the `Binaries` address is the container build plus the release signature. `sh scripts/verify-apk.sh` must print `MATCH` for it.
3. Fork fdroiddata, copy the file to `metadata/com.adityasinghal.offlinechess.yml` on a branch named after the application ID, and push. The fork's pipeline runs `fdroid lint` and `fdroid build`. When it passes, open a merge request with the "New App" template.

To test locally first, follow "Build environment" in F-Droid's [Submitting to F-Droid Quick Start Guide](https://f-droid.org/docs/Submitting_to_F-Droid_Quick_Start_Guide/): run `fdroid readmeta`, `fdroid rewritemeta`, `fdroid lint` and `fdroid build` for the application ID inside the `registry.gitlab.com/fdroid/fdroidserver:buildserver` container.

## Requirements to know about

F-Droid's [inclusion policy](https://f-droid.org/docs/Inclusion_Policy/) says an app "should have been actively developed for at least 6 months in public", unless it "has been proven to have some users" or its author maintains other apps on F-Droid. It also advises "an Application ID that stems from a domain name owned by the developer", which `com.adityasinghal.offlinechess` does. The first release that contains the reproducible build is 1.4.0.

The APK includes Check for updates, which downloads a newer APK from this project's GitHub releases only after the person taps it, and installs it only after they confirm in Android's own dialog. The policy allows downloading updates with "explicit user consent" that is opt-in. A reviewer may still ask for a build without it, since an update from GitHub does not pass through F-Droid. `node scripts/android-build.mjs --unsigned --without-updater` builds one, but that APK no longer matches the developer-signed one, so F-Droid would sign it with its own key.

A reviewer may ask about the prebuilt Rolldown and Lightning CSS binaries that `npm ci` installs for Vite. The policy allows prebuilt build tools that Debian does not package, and F-Droid's own React Native template installs npm packages during the build.
