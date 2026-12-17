#!/usr/bin/env bash
# Membangun assets/imgopt.wasm (target wasm32-wasip1, libwebp dikompilasi dengan clang wasi-sdk).
# Butuh: rustup target wasm32-wasip1, dan wasi-sdk (default ~/.local/wasi-sdk, atau set WASI_SDK_PATH).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SDK="${WASI_SDK_PATH:-$HOME/.local/wasi-sdk}"
if [ ! -x "$SDK/bin/clang" ]; then
  echo "wasi-sdk tidak ditemukan di $SDK. Unduh dari github.com/WebAssembly/wasi-sdk/releases atau set WASI_SDK_PATH." >&2
  exit 1
fi
export CC_wasm32_wasip1="$SDK/bin/clang"
export AR_wasm32_wasip1="$SDK/bin/llvm-ar"
export CFLAGS_wasm32_wasip1="--sysroot=$SDK/share/wasi-sysroot"
cargo build --release --manifest-path "$ROOT/native/imgopt/Cargo.toml" --target wasm32-wasip1
cp "$ROOT/native/imgopt/target/wasm32-wasip1/release/imgopt.wasm" "$ROOT/assets/imgopt.wasm"
echo "assets/imgopt.wasm diperbarui ($(wc -c < "$ROOT/assets/imgopt.wasm") byte)"
