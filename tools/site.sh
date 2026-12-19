#!/bin/sh
# Publishes a built release (dist/mavexos-<ver>/, from tools/package.sh) to the GitHub Pages site repo:
# the newest build at the site root, plus the last 3 versions under /v/<ver>/ (older ones are dropped).
# Usage: tools/site.sh <version> [site-dir]   (site-dir defaults to ../mavexos.github.io); commits and pushes.
set -e
cd "$(dirname "$0")/.."
VER=${1:?usage: tools/site.sh <version> [site-dir]}
SITE=${2:-$(pwd)/../mavexos.github.io}
ROOT=$(pwd)
SRC=$ROOT/dist/mavexos-$VER
[ -d "$SRC" ] || { echo "no $SRC (run tools/package.sh first)"; exit 1; }
[ -d "$SITE/.git" ] || { echo "$SITE is not a git checkout"; exit 1; }
cd "$SITE"
git pull -q --ff-only || true
# the root is the latest build: replace its files but keep repo/, v/ and site metadata
for f in index.html styles.css scripts.js wasi.js vt.js gfx.js kernel.wasm.js coreutils.wasm.js brush.wasm.js mavexutils.wasm.js ext-*.wasm.js README.txt VERSION; do rm -f "$f"; done
for f in "$SRC"/*; do cp "$f" .; done
echo "$VER" > VERSION
mkdir -p v
rm -rf "v/$VER"; mkdir "v/$VER"; for f in "$SRC"/*; do cp "$f" "v/$VER/"; done
# keep the 3 newest versions
ls v | grep -v "^index.html$" | sort -V | head -n -3 | while read old; do rm -rf "v/$old"; done
{
  echo '<!doctype html><meta charset="utf-8"><title>MavexOS versions</title><h1>MavexOS versions</h1><ul>'
  echo "<li><a href=\"../\">latest ($VER)</a></li>"
  ls v | grep -v "^index.html$" | sort -rV | while read d; do echo "<li><a href=\"$d/\">$d</a></li>"; done
  echo '</ul>'
} > v/index.html
git add -A
git commit -q -m "MavexOS $VER" || { echo "nothing to publish"; exit 0; }
git push -q
echo "published $VER"
