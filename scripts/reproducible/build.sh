#!/bin/sh
# Runs inside the build container (scripts/reproducible/Dockerfile). Builds the unsigned APK from
# the source tree mounted read-only at /src and writes it to the directory given as $1.
# Use scripts/reproducible-build.sh on the host; it starts the container and calls this.
set -eu

out=${1:?Usage: build.sh output-directory}
umask 022
# The build must not depend on its path, so any private directory will do.
work=$(mktemp -d /tmp/offline-chess-build.XXXXXX)
export HOME="$work/home"
# Fail instead of warning if the JDK is not the pinned release.
export OFFLINE_CHESS_REPRODUCIBLE=1
mkdir -p "$HOME" "$work/source" "$out"

# Copy the source without anything the host built or installed. Host node_modules holds
# binaries for the host's platform, and dist/ and .local/ are build output.
tar -C /src \
  --exclude=./.git --exclude=./node_modules --exclude=./dist --exclude=./.local \
  --exclude=./.claude --exclude=./playwright-report --exclude=./test-results \
  --exclude=.DS_Store \
  -cf - . | tar -C "$work/source" -xf -
cd "$work/source"

echo "Toolchain: node $(node --version), npm $(npm --version), $(javac -version 2>&1), build-tools 36.0.0," \
  "platform android-36 revision $(sed -n 's/^Pkg.Revision=//p' "$ANDROID_SDK_ROOT/platforms/android-36/source.properties")"

# package-lock.json pins every package by version and SHA-512.
npm ci --no-audit --no-fund
npm run build
node scripts/android-build.mjs --unsigned
apk=$(ls .local/releases/offline-chess-*-unsigned.apk)
cp "$apk" "$out/"
echo "SHA-256 of the unsigned APK:"
(cd .local/releases && sha256sum "$(basename "$apk")")
