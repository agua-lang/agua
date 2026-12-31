#!/bin/sh
# Build the browser assets next to the registry Worker, without shipping compiler sources.
set -eu
mkdir -p build/highlight build/registry/assets
cp compiler/lexer.agua compiler/source.agua compiler/fraction.agua tools/highlight.agua build/highlight/
build/agua test build/highlight
build/agua build build/highlight --target wasm -o build/registry/assets/highlight.wasm
cp tools/highlight.js build/registry/assets/
jq '.assets = {directory: "./assets"}' build/registry/wrangler.jsonc > build/highlight/settings.json
mv build/highlight/settings.json build/registry/wrangler.jsonc
