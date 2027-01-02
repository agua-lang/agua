#!/bin/sh
# Build what Cloudflare serves next to the registry Worker: the guide, pictures for links, the Wasm lexer without the rest of
# the compiler's sources, and the compiler itself for the playground.
set -eu
assets=build/registry/assets
rm -rf build/highlight build/cards $assets
mkdir -p build/highlight build/cards $assets/browser $assets/guide $assets/gotas/image/changelog $assets/gotas/image/guide
cp compiler/lexer.agua compiler/source.agua compiler/fraction.agua tools/highlight.agua build/highlight/
build/agua test build/highlight
build/agua build build/highlight --target wasm -o $assets/highlight.wasm
build/agua build compiler --target wasm -o $assets/browser/agua.wasm
cp browser/*.mjs $assets/browser/
cp -R site registry/png registry/card.agua registry/glyphs.txt tools/pages.agua build/cards/
build/agua run build/cards
jq '.assets = {directory: "./assets"}' build/registry/wrangler.jsonc > build/highlight/settings.json
mv build/highlight/settings.json build/registry/wrangler.jsonc
