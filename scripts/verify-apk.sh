#!/bin/sh
# Checks that a signed Offline Chess APK was built from this source tree. It rebuilds the APK in
# the pinned container, copies the signature from the signed APK onto the fresh build and checks
# that the signature is still valid, which is the check F-Droid makes. Needs only Docker.
#
# Usage: sh scripts/verify-apk.sh path/to/offline-chess.apk
# Prints MATCH and exits 0, or prints DIFF with the differing entries and exits 1.
# Check out the release's tag first, for example: git checkout v1.4.0
set -eu

[ $# -eq 1 ] && [ -f "$1" ] || { echo "Usage: sh scripts/verify-apk.sh path/to/offline-chess.apk" >&2; exit 2; }
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
apk=$(CDPATH= cd -- "$(dirname -- "$1")" && pwd)/$(basename -- "$1")
image=offline-chess-build

command -v docker >/dev/null 2>&1 || { echo "Install Docker to verify an APK." >&2; exit 2; }

if command -v git >/dev/null 2>&1 && git -C "$root" rev-parse HEAD >/dev/null 2>&1; then
  state=clean
  [ -z "$(git -C "$root" status --porcelain)" ] || state="with uncommitted changes"
  echo "Source: commit $(git -C "$root" rev-parse HEAD), $state"
fi

echo "Preparing the build container. The first run downloads the toolchain and takes a few minutes."
docker build --quiet --platform linux/amd64 -t "$image" "$root/scripts/reproducible" >/dev/null
# The check never reads .local/, which holds the signing key on a release machine.
hide=
[ ! -d "$root/.local" ] || hide="--tmpfs /src/.local"
# shellcheck disable=SC2086
docker run --rm --platform linux/amd64 --user "$(id -u):$(id -g)" \
  -v "$root":/src:ro $hide -v "$apk":/in/signed.apk:ro "$image" \
  sh /src/scripts/reproducible/verify.sh /in/signed.apk "$(basename -- "$1")"
