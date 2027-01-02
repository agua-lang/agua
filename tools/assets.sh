#!/bin/sh
# Build what Cloudflare serves next to the Worker of the site: the guide, pictures for links, the Wasm lexer without the rest of
# the compiler's sources, and the compiler itself for the playground.
set -eu
assets=build/site/assets
rm -rf build/highlight build/cards $assets
mkdir -p build/highlight build/cards $assets/browser $assets/guide $assets/image/changelog $assets/image/guide
cp compiler/lexer.agua compiler/source.agua compiler/fraction.agua tools/highlight.agua build/highlight/
build/agua test build/highlight
build/agua build build/highlight --target wasm -o $assets/highlight.wasm
build/agua build compiler --target wasm -o $assets/browser/agua.wasm
cp browser/*.mjs $assets/browser/
cp -R site tools/cards/* build/cards/
build/agua run build/cards
jq '.assets = {directory: "./assets"}' build/site/wrangler.jsonc > build/highlight/settings.json
mv build/highlight/settings.json build/site/wrangler.jsonc
