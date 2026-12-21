#!/bin/sh
# Runs inside the build container. Builds this source and checks that the signature of the signed
# APK at $1 is also valid for the fresh build, which is how F-Droid verifies a reproducible build:
# apksigcopier copies the signature onto the unsigned APK and apksigner verifies the result.
# $2 is the name to show for the APK. Use scripts/verify-apk.sh on the host.
set -eu

signed=${1:?Usage: verify.sh signed.apk [display-name]}
name=${2:-$signed}
# The certificate of the official releases, as printed in README.md and ANDROID.md.
official=9de1e0aa713ea7eee5fb0fc6e28a1f2b817e413974142586537e076597a933ee
work=$(mktemp -d /tmp/offline-chess-verify.XXXXXX)

if ! certificates=$(apksigner verify --print-certs "$signed" 2>/dev/null); then
  echo "$name has no valid APK signature, so there is nothing to compare." >&2
  exit 2
fi
certificate=$(printf '%s\n' "$certificates" | sed -n 's/^Signer #1 certificate SHA-256 digest: //p')

echo "Building this source in the pinned container..."
if ! sh /src/scripts/reproducible/build.sh "$work/out" > "$work/build.log" 2>&1; then
  cat "$work/build.log" >&2
  echo "The build failed, so nothing was compared." >&2
  exit 2
fi
grep '^Toolchain:' "$work/build.log"
built=$(ls "$work"/out/offline-chess-*-unsigned.apk)
copied="$work/with-copied-signature.apk"

echo
echo "Signed APK:   $name"
echo "              SHA-256 $(sha256sum "$signed" | cut -d' ' -f1)"
if [ "$certificate" = "$official" ]; then
  echo "Signed by:    $certificate (the Offline Chess release certificate)"
else
  echo "Signed by:    $certificate (not the Offline Chess release certificate)"
fi
echo "Fresh build:  SHA-256 $(sha256sum "$built" | cut -d' ' -f1) (unsigned)"
echo

if apksigcopier copy "$signed" "$built" "$copied" 2> "$work/copy.log" \
    && apksigner verify "$copied" > "$work/verify.log" 2>&1; then
  if cmp -s "$copied" "$signed"; then
    echo "MATCH: the signed APK is this source's build plus its signature, byte for byte."
  else
    echo "MATCH: the APK's signature is valid for this source's build."
  fi
  exit 0
fi

echo "DIFF: the APK's signature is not valid for this source's build."
echo "Entries that differ between the given APK and the fresh build:"
python3 /src/scripts/reproducible/apk-diff.py "$signed" "$built"
exit 1
