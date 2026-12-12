#!/usr/bin/env bash
set -e

WASM_BINDGEN_VERSION="0.2.130"

echo "---> Checking prerequisites..."
if [[ ! $(wasm-bindgen --version) =~ $WASM_BINDGEN_VERSION ]]; then
  echo "wasm-bindgen@$WASM_BINDGEN_VERSION not installed, please install via:"
  echo "cargo install wasm-bindgen-cli@$WASM_BINDGEN_VERSION --locked"
  exit 1
fi

if [[ ! $(wasm-opt --version) =~ wasm-opt ]]; then
  echo "wasm-opt not installed, please install from Binaryen:"
  echo "https://github.com/WebAssembly/binaryen"
  exit 1
fi

echo "---> Building WebAssembly..."
cargo build --target wasm32-unknown-unknown --release

echo "---> Adding support for async handlers with Asyncify..."
# This must run before wasm-bindgen: Asyncify doesn't support reference types,
# and it's wasm-bindgen that adds them to the module
mkdir -p target/asyncify
wasm-opt target/wasm32-unknown-unknown/release/html_rewriter.wasm -o target/asyncify/html_rewriter.wasm --asyncify -Os

echo "---> Generating JavaScript glue code with wasm-bindgen..."
rm -rf dist
wasm-bindgen target/asyncify/html_rewriter.wasm --target nodejs --out-dir dist

echo "---> Patching JavaScript glue code..."
# Wraps write/end with asyncify magic and adds this returns for chaining.
# To update the patch for a new version of wasm-bindgen, apply its changes to
# dist/html_rewriter.js by hand, then:
# cp dist/html_rewriter.js dist/html_rewriter.js.orig
# diff -uN dist/html_rewriter.js.orig dist/html_rewriter.js > html_rewriter.js.patch
patch -uN dist/html_rewriter.js < html_rewriter.js.patch

echo "---> Copying required files to dist..."
cp src/asyncify.js dist/asyncify.js
cp src/html_rewriter.d.ts dist/html_rewriter.d.ts
