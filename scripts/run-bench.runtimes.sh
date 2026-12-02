#!/bin/bash
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
#
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Jairus Tanaka

# Cross-runtime deserialization/serialization benchmark for json-as on the
# "classic" payloads. Unlike run-bench.as.sh (which compares NAIVE/SWAR/SIMD
# inside v8/wavm), this compares how fast the SAME json-as workload runs across
# different WebAssembly runtimes:
#
#   Wago · wasmtime · wavm · wazero · v8 · bun
#
# Every runtime runs the REAL classic bench (assembly/__benches__/classic/<name>.
# bench.ts) through the actual bench() lib - it reads the payload, warms up,
# times the loop, and reports MB/s itself. We only collect those results; we do
# not time anything externally. Two builds cover the runtimes' differing host
# ABIs, all in NAIVE mode with the same feature set (no SIMD / bulk-memory /
# non-trapping float-to-int) so the executed code is equivalent:
#
#   * WASI build  -> wago / wasmtime / wavm / wazero  (payload read via WASI; results to
#                    stdout as __AS_BENCH_JSON__ lines)
#   * env  build  -> v8 / bun                  (env-ABI host bench/runners/
#                    runtimes-env.mjs supplies readFile/performance.now/...)
# Wago uses the same WASI build as wasmtime/wavm/wazero. Its small Go host
# links WASI Preview 1 with the project root preopened and emits bench results.
# Go builds the host from pinned dependencies in bench/runners/wago.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

WASI_SHIM_CONFIG="./node_modules/@assemblyscript/wasi-shim/asconfig.json"
WASM_DIR="build/runtimes"
ENV_RUNNER="bench/runners/runtimes-env.mjs"
mkdir -p "$WASM_DIR"

# Common NAIVE-mode feature set. Each timed run uses the same number of
# frames, with untimed full GC between frames on every runtime.
BENCH_FRAMES="${BENCH_FRAMES:-40}"
BENCH_RUNTIME="${BENCH_RUNTIME:-all}"
case "$BENCH_RUNTIME" in
  all) ;;
  wasmtime)
    if ! command -v wasmtime >/dev/null 2>&1; then
      echo "BENCH_RUNTIME=wasmtime requires wasmtime on PATH" >&2
      exit 1
    fi
    ;;
  *)
    echo "BENCH_RUNTIME must be all or wasmtime" >&2
    exit 1
    ;;
esac
# Match asconfig's intentional inlining/type-export exceptions; AS201 stays on.
COMMON_FLAGS=(--disableWarning 217 --disableWarning 228 --disableWarning 235 -O3 --noAssert --uncheckedBehavior always --runtime incremental
  --disable nontrapping-f2i --disable bulk-memory --use "BENCH_FRAMES=$BENCH_FRAMES")

# Every attempt owns a fresh directory, including when an optional engine is
# absent. Publish only a fully validated run, never old files in a shared dir.
RUN_HELPER="scripts/lib/runtime-bench-run.mjs"
RUN_ID="$(node "$RUN_HELPER" start "$BENCH_FRAMES" "${COMMON_FLAGS[@]}")"
LOG_DIR="build/logs/runtimes/runs/$RUN_ID"
trap 'status=$?; if [[ "$status" != 0 ]]; then node "$RUN_HELPER" failed "$RUN_ID" || true; fi' EXIT
PAYLOADS="$(node "$RUN_HELPER" payloads "$RUN_ID")"
echo "==> runtime run $RUN_ID"

has() { command -v "$1" >/dev/null 2>&1; }

# Build the Wago WASI host without changing local/global CLI plugins.
WAGO_HOST="$ROOT_DIR/$WASM_DIR/wago-run"
if [[ "$BENCH_RUNTIME" == all ]]; then
  echo "==> building wago-run (pinned Wago + WASI dependencies)"
  (cd bench/runners/wago && GOWORK=off go build -mod=readonly -o "$WAGO_HOST" .)
fi

# Captures a runner's stdout: each __AS_BENCH_JSON__<path>\t<json> line is written
# to this run's <runtime>/<suite>.<type>.json (suite/type come from the
# bench's own path; the .as.json/.wavm.json suffix is stripped).
capture() {
  local runtime="$1"
  local expected="$2"
  mkdir -p "$LOG_DIR/$runtime"
  local count=0
  while IFS= read -r line; do
    [[ "$line" != __AS_BENCH_JSON__* ]] && continue
    local rest="${line#__AS_BENCH_JSON__}"
    local path="${rest%%$'\t'*}"
    local json="${rest#*$'\t'}"
    local base="${path##*/}"
    base="${base%.as.json}"
    base="${base%.wavm.json}"
    printf '%s' "$json" >"$LOG_DIR/$runtime/$base.json"
    count=$((count + 1))
  done
  if [[ "$count" != "$expected" ]]; then
    echo "Expected $expected results for $runtime, received $count" >&2
    return 1
  fi
  echo "    $runtime: $count result(s)"
}


while read -r name expected <&3; do
  classic="assembly/__benches__/classic/$name.bench.ts"
  echo "==> $name"

  # --- WASI build: wago / wasmtime / wavm / wazero -------------------------------
  if [[ -x "$WAGO_HOST" ]] || has wasmtime || has wavm || has wazero; then
    wasi_wasm="$WASM_DIR/$name.wasi.wasm"
    JSON_AS_LIBRARY_SOURCE=assembly/index JSON_MODE=NAIVE npx asc "$classic" --transform ./transform -o "$wasi_wasm" \
      "${COMMON_FLAGS[@]}" --use AS_BENCH_RUNTIME_WAVM=1 --config "$WASI_SHIM_CONFIG" --enable sign-extension
    has wasmtime && wasmtime run --dir . "$wasi_wasm" 2>/dev/null | capture wasmtime "$expected"
    if [[ "$BENCH_RUNTIME" == all ]]; then
      "$WAGO_HOST" "$wasi_wasm" | capture wago "$expected"
      has wavm && wavm run --mount-root "$ROOT_DIR" --abi=wasi --enable sign-extension "$wasi_wasm" 2>/dev/null | capture wavm "$expected"
      has wazero && wazero run -mount ".:/" "$wasi_wasm" 2>/dev/null | capture wazero "$expected"
    fi
  fi

  # --- env build: v8 / bun -----------------------------------------------
  if [[ "$BENCH_RUNTIME" == all ]] && { has v8 || has bun; }; then
    env_wasm="$WASM_DIR/$name.env.wasm"
    JSON_AS_LIBRARY_SOURCE=assembly/index JSON_MODE=NAIVE npx asc "$classic" --transform ./transform -o "$env_wasm" \
      "${COMMON_FLAGS[@]}" --exportStart start --exportRuntime
    has v8 && v8 --module "$ENV_RUNNER" -- "$env_wasm" 2>/dev/null | capture v8 "$expected"
    has bun && bun "$ENV_RUNNER" "$env_wasm" 2>/dev/null | capture bun "$expected"
  fi

done 3<<< "$PAYLOADS"

node "$RUN_HELPER" complete "$RUN_ID"
echo "Finished cross-runtime benchmarks -> $LOG_DIR/<runtime>/<suite>.<type>.json"
