#!/usr/bin/env bash
# Builds the demo parser WASM module into packages/parser/wasm.
# Needs: rustup target wasm32-unknown-unknown, protoc, wasm-bindgen-cli 0.2.100.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"

# Pin the upstream parser. Bump this after CS2 updates break parsing.
DEMOPARSER_REV="0f587c692e781d9aa4244660025c62d70e86d045"

VENDOR="$HERE/vendor/demoparser"
if [ ! -d "$VENDOR/.git" ]; then
  git clone https://github.com/LaihoE/demoparser.git "$VENDOR"
fi
git -C "$VENDOR" fetch --depth 1 origin "$DEMOPARSER_REV" 2>/dev/null || true
git -C "$VENDOR" checkout -q -f "$DEMOPARSER_REV"

# wasm32-unknown-unknown has no clock: std::time::Instant::now() panics there.
# Swap in web-time, which is a drop-in replacement.
grep -rl "std::time::Instant" "$VENDOR/src/parser/src" | grep -v "/bin/" | xargs -r sed -i 's/std::time::Instant/web_time::Instant/g'
grep -q '^web-time' "$VENDOR/src/parser/Cargo.toml" || sed -i 's/^\[dependencies\]/[dependencies]\nweb-time = "1"/' "$VENDOR/src/parser/Cargo.toml"

cd "$HERE"
cargo build --release --target wasm32-unknown-unknown
OUT="$ROOT/packages/parser/wasm"
mkdir -p "$OUT"
wasm-bindgen --target web --out-dir "$OUT" target/wasm32-unknown-unknown/release/cs2v_parser_wasm.wasm
if command -v wasm-opt >/dev/null; then
  wasm-opt -O3 --enable-bulk-memory --enable-nontrapping-float-to-int "$OUT/cs2v_parser_wasm_bg.wasm" -o "$OUT/cs2v_parser_wasm_bg.wasm"
fi
echo "$DEMOPARSER_REV" > "$OUT/DEMOPARSER_REV"
ls -la "$OUT"
