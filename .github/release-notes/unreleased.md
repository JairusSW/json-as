# Unreleased

These changes bring faster strict checked-cursor parsing, canonical float serialization across dynamic and boxed values, portable parsing fixes, and expanded cross-runtime benchmarks.

## Behavior changes

- **Strict mode ignores unknown object members.** Under `JSON_STRICT=true`, object keys outside the target schema are syntax-checked and ignored across both checked-cursor and fallback object readers, while incompatible value kinds for known schema fields are still rejected on fresh and reused destinations.
- **Decoded-text validation.** `JSON.validate(data)` and strict `JSON.parse` validate the supplied AssemblyScript string as decoded UTF-16 text instead of normalizing byte-packed UTF-16BE/LE-without-BOM inputs; `normalizeJSONEncoding` has been removed. Decode byte input before passing it to `JSON.parse`.
- **Canonical float formatting.** `JSON.Value.toString()`, `JSON.Box<f32|f64>.toString()`, and untouched deferred `JSON.Obj` / `JSON.Arr` / `JSON.Value` serialization now emit canonical JSON numbers (`1.0` → `1`, `-0.0` → `0`, non-finite values → `null`).

## Performance

- Expanded checked-cursor fast paths for strict parsing, including SIMD/SWAR whitespace and key+colon scanning, signed/unsigned integer parsing, compact integer/boolean sibling scanning, float-array allocation, and epoch-reset lazy snapshot reuse for repeated composite `JSON.Raw` fields.
- Kept hot-path strict cursor layout checks capped at 16 inline fields while preserving full fallback dispatch for wider schemas.
- Expanded cross-runtime benchmarks (`npm run bench:runtimes`) to cover all nine classic payloads (minified and pretty layouts where available) and added `BENCH_RUNTIME=wasmtime` for single-runtime runs.

## Fixes

- Restored strict field type-mismatch rejection in `__DESERIALIZE_SLOW` for reused destinations and non-cursor paths while keeping unknown keys ignored.
- Restored owned string copying for root `JSON.parse<JSON.Raw>(data)` in `JSON_STRICT=true` so reusing the source string or `JSON.Raw` destination cannot corrupt the other.
- Fixed portable compilation for the signed integer fast path and guarded SIMD paths so `JSON_MODE=NAIVE` never emits `v128` instructions and non-SIMD builds compile cleanly.
- Made `serializeSourceRange` skip past non-strict strings/tokens without aborting float canonicalization for subsequent values in the same deferred slice.
- Aligned strict control-character error signaling across NAIVE, SWAR, and SIMD string decoders and refreshed reviewed runtime source guards.

## Testing

- Added regression coverage for strict reused-destination type mismatches, root `JSON.Raw` buffer ownership, and non-strict deferred float canonicalization.

As always, try it, break it, and tell us what feels rough!

> Join the [AssemblyScript Discord](https://discord.com/invite/assemblyscript) or [open an issue](https://github.com/JairusSW/json-as/issues) with feedback.

[Changes since v2.1.0](https://github.com/JairusSW/json-as/compare/v2.1.0...main)
