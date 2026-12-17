#!/usr/bin/env bash
# Release build for the Linux addon. Requires npm dependencies, Rust with
# llvm-tools-preview, and Node 24. Run from a clean checkout via the build queue.
# Train only on the synthetic workload in this repository. The digest checks
# outputs across builds. Thread scheduling can change counters and binary bytes.
set -euo pipefail

cd "$(dirname "$0")/../.."
target=x86_64-unknown-linux-gnu
profdata="$(rustc --print sysroot)/lib/rustlib/$target/bin/llvm-profdata"
if [[ ! -x "$profdata" ]]; then
  echo 'Install llvm-tools-preview for the active Rust toolchain on x86_64 Linux.' >&2
  exit 1
fi

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/raw"
export CARGO_TARGET_DIR="$work/target"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
export AHD_RUST_THREADS=1 NODE_ENV=production
cargo_home=${CARGO_HOME:-"$HOME/.cargo"}
flags="--remap-path-prefix=$cargo_home=/cargo --remap-path-prefix=$PWD=/game --remap-path-prefix=$work=/build"
unset CARGO_ENCODED_RUSTFLAGS
build() {
  RUSTFLAGS="$flags $1" cargo build --release --locked --target "$target" \
    --manifest-path rust/Cargo.toml -p producer-market-napi
  cp "$CARGO_TARGET_DIR/$target/release/libproducer_market_napi.so" "$2"
}

build "-Cprofile-generate=$work/raw" "$work/training.node"
before=$(LLVM_PROFILE_FILE="$work/raw/%m.profraw" node --import tsx scripts/sim/profileProducerMarket.ts "$work/training.node")
"$profdata" merge -o "$work/market.profdata" "$work"/raw/*.profraw
build "-Cprofile-use=$work/market.profdata" "$work/market.node"
after=$(node --import tsx scripts/sim/profileProducerMarket.ts "$work/market.node")
if [[ ${#before} != 64 || "$before" != "$after" ]]; then
  echo 'Market output changed between training and release builds.' >&2
  exit 1
fi
paths=(-e "$PWD/" -e "$work/" -e "$cargo_home/")
if [[ -n "${HOME:-}" ]]; then paths+=(-e "$HOME/"); fi
if [[ -n "${RUSTUP_HOME:-}" ]]; then paths+=(-e "$RUSTUP_HOME/"); fi
if grep -Fq "${paths[@]}" "$work/market.node"; then
  echo 'Found a local build path in the addon.' >&2
  exit 1
fi
echo "Verified market output $after"
install -m 755 "$work/market.node" rust/producer-market-napi/pkg/producer_market_napi.linux-x64-gnu.node
