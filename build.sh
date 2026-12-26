#!/bin/sh
# Builds Agua with Agua. The only requirement is clang, for the first stage.
#
#   ./build.sh          bootstrap/agua.c -> stage 1 -> build/agua, then check that build/agua reproduces itself
#   ./build.sh --seed   the same, then replace bootstrap/agua.c by what the new compiler emits for itself
set -eu
cd "$(dirname "$0")"
mkdir -p build
clang -std=gnu11 -w -O1 bootstrap/agua.c -o build/stage1
build/stage1 build compiler -o build/stage2
build/stage2 emit compiler > build/agua.c
build/stage2 build compiler -o build/agua
build/agua emit compiler | cmp - build/agua.c
if [ "${1:-}" = --seed ]; then cp build/agua.c bootstrap/agua.c; fi
echo "built build/agua"
