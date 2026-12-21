#!/bin/sh
# Builds the official unsigned APK from this source tree inside the pinned container, so the
# result depends only on the source and on scripts/reproducible/Dockerfile. Needs Docker.
#
# Usage: sh scripts/reproducible-build.sh [output-directory]
# The APK is written to .local/releases/offline-chess-<version>-unsigned.apk by default.
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
out=${1:-"$root/.local/releases"}
image=offline-chess-build

command -v docker >/dev/null 2>&1 || { echo "Install Docker to run the reproducible build." >&2; exit 1; }
mkdir -p "$out"
out=$(CDPATH= cd -- "$out" && pwd)

# Say which source is being built. An uncommitted change or a stray file changes the APK.
if command -v git >/dev/null 2>&1 && git -C "$root" rev-parse HEAD >/dev/null 2>&1; then
  state=clean
  [ -z "$(git -C "$root" status --porcelain)" ] || state="with uncommitted changes"
  echo "Source: commit $(git -C "$root" rev-parse HEAD), $state"
fi

# The build never reads .local/, which holds the signing key on a release machine. Hide it from
# the container, which downloads packages from the network.
hide=
[ ! -d "$root/.local" ] || hide="--tmpfs /src/.local"

docker build --platform linux/amd64 -t "$image" "$root/scripts/reproducible"
# shellcheck disable=SC2086
docker run --rm --platform linux/amd64 --user "$(id -u):$(id -g)" \
  -v "$root":/src:ro $hide -v "$out":/out "$image" sh /src/scripts/reproducible/build.sh /out
echo "Written to $out"
