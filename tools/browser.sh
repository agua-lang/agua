#!/bin/sh
set -eu
mkdir -p build/browser
build/agua build compiler --target wasm -o build/browser/agua.wasm
cp browser/index.html browser/*.mjs site/font.css site/style.css site/tiles.svg site/icon.svg build/browser/
