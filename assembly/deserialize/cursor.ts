// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Jairus Tanaka

import { parseDecimalF32 } from "../util/parseDecimal";
import {
  allocateCopiedString,
  allocateUninitialized,
  canAllocateCopiedString,
} from "../util/runtime";
import { JSONMode } from "..";
import { bs } from "../../lib/as-bs";
import { parseDecimalF64 } from "../util/parseDecimal";
import { scientific } from "../util/scientific";
import { ptrToStr } from "../util/ptrToStr";
import { loadPow10, MAX_EXACT_MANTISSA } from "./swar/float";
import { parse4Digits_PairMul } from "../util/swar-int";
import { scanDigits } from "../util/scanDigits";
import { cursorLink } from "./parseMode";

// Checked readers consume one value and return the first cursor after it, or
// zero on failure. They never consume a parent separator or trailing space.
export const MAX_CURSOR_DEPTH: i32 = 256;


@inline
export function isCursorWhitespace(code: u16): bool {
  if (JSON_MODE == JSONMode.SWAR && JSON_STRICT)
    return code <= 32 && (((0x0000_0001_0000_2600 as u64) >> code) & 1) != 0;
  const offset = <u32>code - 9;
  // The mask contains tab, line feed, carriage return and space.
  return offset <= 23 && (0x800013 & (1 << offset)) != 0;
}


@inline
export function skipCursorWhitespace<
  Run = i32,
  Hybrid = i32,
  AfterNewline = i32,
  Raw = i32,
>(ptr: usize, end: usize): usize {
  if (JSON_MODE == JSONMode.SWAR && isBoolean<AfterNewline>()) {
    if (
      ASC_FEATURE_SIMD &&
      end - ptr >= 16 &&
      !v128.any_true(v128.xor(v128.load(ptr), i16x8.splat(32)))
    ) {
      ptr = skipCursorSpaces<i32, bool>(ptr + 16, end);
    } else if (end - ptr >= 8 && load<u64>(ptr) == 0x0020_0020_0020_0020) {
      ptr = skipCursorSpaces<i32, bool>(ptr + 8, end);
    }
  }
  if (JSON_MODE == JSONMode.NAIVE) {
    while (ptr < end) {
      const code = load<u16>(ptr);
      if (code == 32) {
        do {
          ptr += 2;
        } while (ptr < end && load<u16>(ptr) == 32);
      } else if (code == 9 || code == 10 || code == 13) {
        ptr += 2;
      } else {
        break;
      }
    }
    return ptr;
  }
  while (ptr < end) {
    const code = load<u16>(ptr);
    if (JSON_MODE == JSONMode.SIMD && JSON_STRICT && !isBoolean<Run>()) {
      if (!(load<u8>(code, RAW_KEY_EVENT_TABLE) & 2)) break;
    } else if (!isCursorWhitespace(code)) break;
    ptr += 2;
    if (
      JSON_MODE == JSONMode.SIMD &&
      code == 10 &&
      end - ptr >= 16 &&
      !v128.any_true(v128.xor(v128.load(ptr), i16x8.splat(32)))
    ) {
      ptr += 16;
      if (isBoolean<Raw>() && sizeof<Run>() == 4) {
        if (
          end - ptr >= 16 &&
          !v128.any_true(v128.xor(v128.load(ptr), i16x8.splat(32)))
        ) {
          ptr = skipCursorSpaces<bool>(ptr + 16, end);
        } else {
          // A failed or short vector leaves fewer than eight leading spaces.
          ptr = skipCursorSpaces<bool, i32, bool>(ptr, end);
        }
      } else {
        ptr = skipCursorSpaces<bool>(ptr, end);
      }
    } else if (
      JSON_MODE != JSONMode.NAIVE &&
      ptr + 8 <= end &&
      load<u64>(ptr) == 0x0020_0020_0020_0020
    ) {
      ptr =
        JSON_MODE == JSONMode.SWAR &&
        JSON_STRICT &&
        sizeof<Run>() == 4 &&
        isBoolean<Hybrid>()
          ? skipCursorSpaces<i32, bool>(ptr + 8, end)
          : skipCursorSpaces(ptr + 8, end);
    }
  }
  return ptr;
}

// Only entered after four consecutive spaces have been proven. Keep long
// indentation out of the inlined zero/short-whitespace grammar transitions.
function skipCursorSpaces<Newline = i32, Hybrid = i32, Residual = i32>(
  ptr: usize,
  end: usize,
): usize {
  if (JSON_MODE == JSONMode.SIMD && !isBoolean<Residual>()) {
    while (
      ptr + 16 <= end &&
      !v128.any_true(v128.xor(v128.load(ptr), i16x8.splat(32)))
    ) {
      ptr += 16;
    }
  }
  if (JSON_MODE == JSONMode.SIMD && isBoolean<Newline>()) {
    if (ptr + 8 <= end && load<u64>(ptr) == 0x0020_0020_0020_0020) ptr += 8;
  } else {
    if (isBoolean<Hybrid>()) {
      const spaces: u64 = 0x0020_0020_0020_0020;
      while (end - ptr >= 16 && load<u64>(ptr) == spaces) {
        ptr += 8;
        if (load<u64>(ptr) != spaces) break;
        ptr += 8;
      }
    }
    while (ptr + 8 <= end && load<u64>(ptr) == 0x0020_0020_0020_0020) ptr += 8;
  }
  if (JSON_MODE == JSONMode.SIMD && end - ptr >= 4) {
    const pair = load<u32>(ptr);
    if (<u16>pair != 32) return ptr;
    if (pair != 0x0020_0020) return ptr + 2;
    ptr += 4;
  }
  while (ptr < end && load<u16>(ptr) == 32) ptr += 2;
  return ptr;
}


@inline
function skipRawAfterLineFeed(ptr: usize, end: usize): usize {
  if (
    end - ptr >= 16 &&
    !v128.any_true(v128.xor(v128.load(ptr), i16x8.splat(32)))
  ) {
    ptr += 16;
    if (
      end - ptr >= 16 &&
      !v128.any_true(v128.xor(v128.load(ptr), i16x8.splat(32)))
    ) {
      ptr = skipCursorSpaces<bool>(ptr + 16, end);
    } else {
      ptr = skipCursorSpaces<bool, i32, bool>(ptr, end);
    }
  }
  return skipCursorWhitespace<i32, i32, i32, bool>(ptr, end);
}


@inline
function digit(code: u16): bool {
  return <u32>(code - 48) <= 9;
}


@inline
function hex(code: u16): i32 {
  if (digit(code)) return code - 48;
  const lower = code | 32;
  return lower >= 97 && lower <= 102 ? lower - 87 : -1;
}

// Scan for a quote, backslash, or control code unit. SIMD can skip long
// clean runs before checking individual events.
@inline
function plainStringEnd<ExactLong = i32, VectorEntry = i32>(
  ptr: usize,
  end: usize,
): usize {
  const vector =
    JSON_MODE == JSONMode.SIMD ||
    (ASC_FEATURE_SIMD && isBoolean<VectorEntry>());
  if (ASC_FEATURE_SIMD && vector) {
    // The discard scanner checks the first pair without narrowing.
    // Owned strings start in the exact narrow loop below.
    if (!isBoolean<ExactLong>() && ptr + 32 <= end) {
      const first = v128.load(ptr);
      const firstSpecial = v128.or(
        v128.or(
          i16x8.eq(first, i16x8.splat(34)),
          i16x8.eq(first, i16x8.splat(92)),
        ),
        i16x8.lt_u(first, i16x8.splat(32)),
      );
      const second = v128.load(ptr + 16);
      const secondSpecial = v128.or(
        v128.or(
          i16x8.eq(second, i16x8.splat(34)),
          i16x8.eq(second, i16x8.splat(92)),
        ),
        i16x8.lt_u(second, i16x8.splat(32)),
      );
      if (v128.any_true(v128.or(firstSpecial, secondSpecial))) {
        const firstLow = <u64>i64x2.extract_lane(firstSpecial, 0);
        if (firstLow) return ptr + ((<usize>ctz(firstLow)) >> 3);
        const firstHigh = <u64>i64x2.extract_lane(firstSpecial, 1);
        if (firstHigh) return ptr + 8 + ((<usize>ctz(firstHigh)) >> 3);
        const secondLow = <u64>i64x2.extract_lane(secondSpecial, 0);
        if (secondLow) return ptr + 16 + ((<usize>ctz(secondLow)) >> 3);
        return (
          ptr +
          24 +
          ((<usize>ctz(<u64>i64x2.extract_lane(secondSpecial, 1))) >> 3)
        );
      }
      ptr += 32;
    }
    while (ptr + 32 <= end) {
      const first = v128.load(ptr);
      const second = v128.load(ptr + 16);
      // Signed narrowing preserves ASCII. The unsigned comparison excludes
      // saturated high code units; the signed comparison conservatively
      // leaves those units for the exact wide scanner below.
      const bytes = i8x16.narrow_i16x8_s(first, second);
      const controls = isBoolean<ExactLong>()
        ? i8x16.lt_u(bytes, i8x16.splat(32))
        : i8x16.lt_s(bytes, i8x16.splat(32));
      const special = v128.or(
        v128.or(
          i8x16.eq(bytes, i8x16.splat(34)),
          i8x16.eq(bytes, i8x16.splat(92)),
        ),
        controls,
      );
      if (v128.any_true(special)) {
        if (!isBoolean<ExactLong>()) break;
        const mask = i8x16.bitmask(special);
        return ptr + ((<usize>ctz(mask)) << 1);
      }
      ptr += 32;
    }
    while (ptr + 16 <= end) {
      const block = v128.load(ptr);
      const special = v128.or(
        v128.or(
          i16x8.eq(block, i16x8.splat(34)),
          i16x8.eq(block, i16x8.splat(92)),
        ),
        i16x8.lt_u(block, i16x8.splat(32)),
      );
      const mask = i16x8.bitmask(special);
      if (mask) return ptr + ((<usize>ctz(mask)) << 1);
      ptr += 16;
    }
  }
  if (!vector) {
    while (ptr + 8 <= end) {
      let code = load<u16>(ptr);
      if (code == 34 || code == 92 || code < 32) return ptr;
      code = load<u16>(ptr, 2);
      if (code == 34 || code == 92 || code < 32) return ptr + 2;
      code = load<u16>(ptr, 4);
      if (code == 34 || code == 92 || code < 32) return ptr + 4;
      code = load<u16>(ptr, 6);
      if (code == 34 || code == 92 || code < 32) return ptr + 6;
      ptr += 8;
    }
  }
  while (ptr < end) {
    const code = load<u16>(ptr);
    if (code == 34 || code == 92 || code < 32) break;
    ptr += 2;
  }
  return ptr;
}

// Bit 0 marks key events. Bit 1 marks RFC whitespace. Bits 2–4 hold the Raw token class.
// @ts-expect-error: @lazy is a valid decorator
@lazy const RAW_KEY_EVENT_TABLE = memory.data(65_536);

if (JSON_MODE == JSONMode.SIMD && JSON_STRICT)
  initializeRawKeyEventTable(RAW_KEY_EVENT_TABLE);

function initializeRawKeyEventTable(table: usize): void {
  memory.fill(table, 1, 32);
  store<u8>(table, 3 | (4 << 2), 9);
  store<u8>(table, 3 | (4 << 2), 10);
  store<u8>(table, 3 | (4 << 2), 13);
  store<u8>(table, 2 | (4 << 2), 32);
  store<u8>(table, 1 | (2 << 2), 34);
  store<u8>(table, 5 << 2, 48);
  store<u8>(table, 1 << 2, 91);
  store<u8>(table, 1, 92);
  store<u8>(table, 3 << 2, 102);
  store<u8>(table, 3 << 2, 110);
  store<u8>(table, 3 << 2, 116);
  store<u8>(table, 1 << 2, 123);
}

// @ts-expect-error: @lazy is a valid decorator
@lazy const SWAR_KEY_EVENTS: usize = createSwarKeyEvents();

function createSwarKeyEvents(): usize {
  const table = memory.data(65_536);
  initializeRawKeyEventTable(table);
  return table;
}


@inline
function isCursorKeyEvent<Table = i32>(code: u16): bool {
  if (JSON_MODE == JSONMode.SIMD && JSON_STRICT)
    return (load<u8>(code, RAW_KEY_EVENT_TABLE) & 1) != 0;
  if (isBoolean<Table>()) {
    // Code units beyond ASCII cannot be a JSON string event.
    return (load<u8>(SWAR_KEY_EVENTS + <usize>code) & 1) != 0;
  }
  const unit = select<i32>(34, i32(code), code < 32);
  if (JSON_MODE == JSONMode.SIMD) {
    // Quote and backslash are both 29 units from 63. The square fits in u32.
    const distance = unit - 63;
    return distance * distance == 29 * 29;
  }
  // The roots differ by 58, so the product cannot wrap to zero for another UTF-16 unit.
  return (unit - 34) * (unit - 92) == 0;
}

// Probe short keys directly before using the general string scanner.
@inline
function plainKeyEnd<Table = i32>(ptr: usize, end: usize): usize {
  if (JSON_MODE != JSONMode.NAIVE && ptr + 64 <= end) {
    {
      let code = load<u16>(ptr);
      if (isCursorKeyEvent<Table>(code)) return ptr;
      code = load<u16>(ptr, 2);
      if (isCursorKeyEvent<Table>(code)) return ptr + 2;
      ptr += 4;
    }
    {
      let code = load<u16>(ptr);
      if (isCursorKeyEvent<Table>(code)) return ptr;
      code = load<u16>(ptr, 2);
      if (isCursorKeyEvent<Table>(code)) return ptr + 2;
      ptr += 4;
    }
    {
      let code = load<u16>(ptr);
      if (isCursorKeyEvent<Table>(code)) return ptr;
      code = load<u16>(ptr, 2);
      if (isCursorKeyEvent<Table>(code)) return ptr + 2;
      ptr += 4;
    }
    {
      let code = load<u16>(ptr);
      if (isCursorKeyEvent<Table>(code)) return ptr;
      code = load<u16>(ptr, 2);
      if (isCursorKeyEvent<Table>(code)) return ptr + 2;
      ptr += 4;
    }
    {
      let code = load<u16>(ptr);
      if (isCursorKeyEvent<Table>(code)) return ptr;
      code = load<u16>(ptr, 2);
      if (isCursorKeyEvent<Table>(code)) return ptr + 2;
      ptr += 4;
    }
    {
      let code = load<u16>(ptr);
      if (isCursorKeyEvent<Table>(code)) return ptr;
      code = load<u16>(ptr, 2);
      if (isCursorKeyEvent<Table>(code)) return ptr + 2;
      ptr += 4;
    }
    {
      let code = load<u16>(ptr);
      if (isCursorKeyEvent<Table>(code)) return ptr;
      code = load<u16>(ptr, 2);
      if (isCursorKeyEvent<Table>(code)) return ptr + 2;
      ptr += 4;
    }
    {
      let code = load<u16>(ptr);
      if (isCursorKeyEvent<Table>(code)) return ptr;
      code = load<u16>(ptr, 2);
      if (isCursorKeyEvent<Table>(code)) return ptr + 2;
      ptr += 4;
    }
    {
      let code = load<u16>(ptr);
      if (isCursorKeyEvent<Table>(code)) return ptr;
      code = load<u16>(ptr, 2);
      if (isCursorKeyEvent<Table>(code)) return ptr + 2;
      ptr += 4;
    }
    {
      let code = load<u16>(ptr);
      if (isCursorKeyEvent<Table>(code)) return ptr;
      code = load<u16>(ptr, 2);
      if (isCursorKeyEvent<Table>(code)) return ptr + 2;
      ptr += 4;
    }
    {
      let code = load<u16>(ptr);
      if (isCursorKeyEvent<Table>(code)) return ptr;
      code = load<u16>(ptr, 2);
      if (isCursorKeyEvent<Table>(code)) return ptr + 2;
      ptr += 4;
    }
    {
      let code = load<u16>(ptr);
      if (isCursorKeyEvent<Table>(code)) return ptr;
      code = load<u16>(ptr, 2);
      if (isCursorKeyEvent<Table>(code)) return ptr + 2;
      ptr += 4;
    }
    {
      let code = load<u16>(ptr);
      if (isCursorKeyEvent<Table>(code)) return ptr;
      code = load<u16>(ptr, 2);
      if (isCursorKeyEvent<Table>(code)) return ptr + 2;
      ptr += 4;
    }
    {
      let code = load<u16>(ptr);
      if (isCursorKeyEvent<Table>(code)) return ptr;
      code = load<u16>(ptr, 2);
      if (isCursorKeyEvent<Table>(code)) return ptr + 2;
      ptr += 4;
    }
    {
      let code = load<u16>(ptr);
      if (isCursorKeyEvent<Table>(code)) return ptr;
      code = load<u16>(ptr, 2);
      if (isCursorKeyEvent<Table>(code)) return ptr + 2;
      ptr += 4;
    }
    {
      let code = load<u16>(ptr);
      if (isCursorKeyEvent<Table>(code)) return ptr;
      code = load<u16>(ptr, 2);
      if (isCursorKeyEvent<Table>(code)) return ptr + 2;
      ptr += 4;
    }
  }
  return plainStringEnd(ptr, end);
}


@inline
function copyRun(start: usize, end: usize): void {
  const size = end - start;
  if (!size) return;
  bs.ensureSize(<u32>size);
  memory.copy(bs.offset, start, size);
  bs.offset += size;
}


@inline
function hasStringEvent(block: u64): bool {
  const high: u64 = 0x8000_8000_8000_8000;
  const ones: u64 = 0x0001_0001_0001_0001;
  const quote = block ^ 0x0022_0022_0022_0022;
  const slash = block ^ 0x005c_005c_005c_005c;
  // Force each lane's high bit before subtracting 32 to prevent borrows.
  // Lanes originally above 0x7fff remain ordinary Unicode text.
  const control = ~(((block | high) - 0x0020_0020_0020_0020) | block);
  return (
    ((((quote - ones) & ~quote) | ((slash - ones) & ~slash) | control) &
      high) !=
    0
  );
}


@inline
function plainOwnedStringEndSWAR(ptr: usize, end: usize): usize {
  while (end - ptr >= 16) {
    if (hasStringEvent(load<u64>(ptr))) break;
    if (hasStringEvent(load<u64>(ptr, 8))) {
      ptr += 8;
      break;
    }
    ptr += 16;
  }
  return plainStringEnd(ptr, end);
}


@inline
function ownPlainCursorString(payload: usize, end: usize): string {
  const size = end - payload;
  if (!size) return "";
  if (canAllocateCopiedString() && !isDefined(ASC_RTRACE))
    return changetype<string>(allocateCopiedString(payload, size));
  const out = allocateUninitialized(size, idof<string>());
  memory.copy(out, payload, size);
  return changetype<string>(out);
}

// The discard specialization never touches bs or allocates decoded text. The
// materializing specialization borrows scratch only after the first escape.
@inline
function stringCursor(
  start: usize,
  end: usize,
  dst: usize,
  materialize: bool,
): u64 {
  if (start >= end || load<u16>(start) != 34) return 0;
  const payload = start + 2;
  let ptr = payload;
  if (
    materialize &&
    (JSON_MODE == JSONMode.SWAR || JSON_MODE == JSONMode.SIMD)
  ) {
    ptr =
      JSON_MODE == JSONMode.SWAR && !ASC_FEATURE_SIMD
        ? plainOwnedStringEndSWAR(payload, end)
        : JSON_MODE == JSONMode.SWAR
          ? plainStringEnd<bool, bool>(payload, end)
          : plainStringEnd<bool>(payload, end);
    if (ptr >= end) return 0;
    const event = load<u16>(ptr);
    if (event == 34) {
      store<string>(dst, ownPlainCursorString(payload, ptr));
      return (<u64>(ptr + 2)) << 1;
    }
    if (event < 32) return 0;
  }
  let escaped = false;
  let mark: usize = 0;
  while (ptr < end) {
    const run = ptr;
    ptr =
      JSON_MODE == JSONMode.SWAR && materialize
        ? plainOwnedStringEndSWAR(ptr, end)
        : materialize
          ? plainStringEnd<bool>(ptr, end)
          : plainStringEnd(ptr, end);
    if (materialize && escaped) copyRun(run, ptr);
    if (ptr >= end) break;
    const code = load<u16>(ptr);
    if (code == 34) {
      if (materialize) {
        let value: string;
        if (escaped) {
          value = bs.sliceOut<string>(mark);
        } else {
          value = ownPlainCursorString(payload, ptr);
        }
        store<string>(dst, value);
      }
      return ((<u64>(ptr + 2)) << 1) | (escaped ? 1 : 0);
    }
    if (code < 32) break;
    if (JSON_MODE != JSONMode.SIMD && code != 92) {
      // A SWAR candidate may be an ordinary non-ASCII code unit.
      if (materialize && escaped) copyRun(ptr, ptr + 2);
      ptr += 2;
      continue;
    }
    if (!escaped) {
      if (materialize) {
        mark = bs.offset - bs.buffer;
        copyRun(payload, ptr);
      }
      escaped = true;
    }
    ptr += 2;
    if (ptr >= end) break;
    const escape = load<u16>(ptr);
    let decoded: u16 = 0;
    if (escape == 117) {
      if (ptr + 10 > end) break;
      const a = hex(load<u16>(ptr, 2));
      const b = hex(load<u16>(ptr, 4));
      const c = hex(load<u16>(ptr, 6));
      const d = hex(load<u16>(ptr, 8));
      if ((a | b | c | d) < 0) break;
      decoded = <u16>((a << 12) | (b << 8) | (c << 4) | d);
      ptr += 10;
    } else {
      if (escape == 34 || escape == 92 || escape == 47) decoded = escape;
      else if (escape == 98) decoded = 8;
      else if (escape == 102) decoded = 12;
      else if (escape == 110) decoded = 10;
      else if (escape == 114) decoded = 13;
      else if (escape == 116) decoded = 9;
      else break;
      ptr += 2;
    }
    if (materialize) {
      bs.ensureSize(2);
      store<u16>(bs.offset, decoded);
      bs.offset += 2;
    }
  }
  if (materialize && escaped) bs.offset = bs.buffer + mark;
  return 0;
}

export function readCursorString(
  start: usize,
  end: usize,
  dstObj: usize,
  dstOffset: usize = 0,
): usize {
  const field = dstObj + dstOffset;
  const token = stringCursor(start, end, field, true);
  const next = <usize>(token >> 1);
  if (next) cursorLink(dstObj, load<usize>(field), false);
  return next;
}

// String decoding does not call application code. The scratch pointer is
// consumed before any further allocation, so the root needs no managed slot.
const CURSOR_ROOT_STRING: usize = memory.data(sizeof<usize>());

export function readCursorRootString(start: usize, end: usize): string | null {
  const token = stringCursor(start, end, CURSOR_ROOT_STRING, true);
  const next = <usize>(token >> 1);
  if (!next || skipCursorWhitespace(next, end) != end) return null;
  return load<string>(CURSOR_ROOT_STRING);
}

function skipCursorStringEscape(ptr: usize, end: usize): usize {
  if (ptr >= end) return 0;
  const escape = load<u16>(ptr);
  if (escape == 117) {
    if (
      ptr + 10 > end ||
      (hex(load<u16>(ptr, 2)) |
        hex(load<u16>(ptr, 4)) |
        hex(load<u16>(ptr, 6)) |
        hex(load<u16>(ptr, 8))) <
        0
    )
      return 0;
    return ptr + 10;
  }
  if (
    escape != 34 &&
    escape != 92 &&
    escape != 47 &&
    escape != 98 &&
    escape != 102 &&
    escape != 110 &&
    escape != 114 &&
    escape != 116
  )
    return 0;
  return ptr + 2;
}


@inline
export function skipCursorString<Table = i32, Vector = i32>(
  start: usize,
  end: usize,
): usize {
  if (start >= end || load<u16>(start) != 34) return 0;
  let ptr = start + 2;
  while (ptr < end) {
    ptr = isBoolean<Table>()
      ? plainKeyEnd<bool>(ptr, end)
      : isBoolean<Vector>()
        ? plainStringEnd<bool, bool>(ptr, end)
        : plainStringEnd(ptr, end);
    if (ptr >= end) return 0;
    const code = load<u16>(ptr);
    if (code == 34) return ptr + 2;
    if (code < 32) return 0;
    if (JSON_MODE != JSONMode.SIMD && code != 92) {
      // A SWAR candidate may be an ordinary non-ASCII code unit.
      ptr += 2;
      continue;
    }
    ptr += 2;
    ptr = skipCursorStringEscape(ptr, end);
    if (!ptr) return 0;
  }
  return 0;
}


@inline
function trustedStringMask(block: u64): u64 {
  const quote = block ^ 0x0022_0022_0022_0022;
  const slash = block ^ 0x005c_005c_005c_005c;
  return (
    (((quote - 0x0001_0001_0001_0001) & ~quote) |
      ((slash - 0x0001_0001_0001_0001) & ~slash)) &
    0x0080_0080_0080_0080
  );
}

// The compact SWAR reader already matched the opening quote and uses a
// trusted quote/backslash scan. Escapes use the checked scanner, with failure
// falling back to the ordinary decoder for its exact error behavior.
export function skipTrustedCursorString(start: usize, end: usize): usize {
  if (start >= end || load<u16>(start) != 34) return 0;
  let ptr = start + 2;
  while (ptr <= end && end - ptr >= 8) {
    let mask = trustedStringMask(load<u64>(ptr));
    if (!mask && end - ptr >= 16) {
      mask = trustedStringMask(load<u64>(ptr + 8));
      if (!mask) {
        ptr += 16;
        continue;
      }
      ptr += 8;
    } else if (!mask) {
      ptr += 8;
      continue;
    }
    do {
      const candidate = ptr + (usize(ctz(mask)) >> 3);
      mask &= mask - 1;
      const code = load<u16>(candidate);
      if (code == 34) return candidate + 2;
      if (code == 92) return skipCursorString(start, end);
    } while (mask);
    ptr += 8;
  }
  while (ptr < end) {
    const code = load<u16>(ptr);
    if (code == 34) return ptr + 2;
    if (code == 92) return skipCursorString(start, end);
    ptr += 2;
  }
  return 0;
}

// The SIMD caller has already matched the opening quote.
@inline
function skipCursorPlainKeyAndColon<Table = i32>(
  start: usize,
  end: usize,
): usize {
  const event = plainKeyEnd<Table>(start + 2, end);
  if (end - event < (JSON_MODE == JSONMode.SIMD ? 6 : 4)) return 0;
  const closing = load<u32>(event);
  if (closing == 0x003a_0022) return event + 4;
  const code = <u16>closing;
  if (code == 34) return skipCursorColon(event + 2, end);
  if (code < 32) return 0;
  const next = skipCursorStringEscape(event + 2, end);
  if (!next) return 0;
  const keyEnd = skipCursorKeyTail(next, end);
  return keyEnd ? skipCursorColon(keyEnd, end) : 0;
}

function skipCursorKeyTail(ptr: usize, end: usize): usize {
  return scanCursorKeyTail(ptr, end);
}


@inline
function scanCursorKeyTail<Table = i32>(ptr: usize, end: usize): usize {
  while (ptr < end) {
    ptr = plainKeyEnd<Table>(ptr, end);
    if (ptr >= end) return 0;
    const code = load<u16>(ptr);
    if (code == 34) return ptr + 2;
    if (code < 32) return 0;
    if (JSON_MODE != JSONMode.SIMD && code != 92) {
      ptr += 2;
      continue;
    }
    ptr = skipCursorStringEscape(ptr + 2, end);
    if (!ptr) return 0;
  }
  return 0;
}


@inline
function skipCursorColon(ptr: usize, end: usize): usize {
  // The SIMD discard loop enters with a value code unit in bounds.
  const required: usize = JSON_MODE == JSONMode.SIMD ? 4 : 2;
  if (end - ptr < required) return 0;
  if (load<u16>(ptr) == 58) return ptr + 2;
  ptr = skipCursorWhitespace(ptr, end);
  return end - ptr >= required && load<u16>(ptr) == 58 ? ptr + 2 : 0;
}

// A compact one-unit key and its colon fit in one bounded word.
@inline
function skipCursorKeyAndColon<Table = i32, Packed = i32>(
  ptr: usize,
  end: usize,
): usize {
  if (isBoolean<Packed>()) {
    if (end - ptr >= 8) {
      const word = load<u64>(ptr);
      const first = <u16>(word >> 16);
      if (first >= 32 && first != 34 && first != 92) {
        if ((word & 0xffff_ffff_0000_ffff) == 0x003a_0022_0000_0022)
          return ptr + 8;
        if (
          (word & 0xffff_0000_0000_ffff) == 0x0022_0000_0000_0022 &&
          end - ptr >= 10 &&
          load<u16>(ptr, 8) == 58
        ) {
          const second = <u16>(word >> 32);
          if (second >= 32 && second != 34 && second != 92) return ptr + 10;
        }
      }
    }
    if (ptr >= end || load<u16>(ptr) != 34) return 0;
    const keyEnd = scanCursorKeyTail(ptr + 2, end);
    return keyEnd ? skipCursorColon(keyEnd, end) : 0;
  }
  if (JSON_MODE != JSONMode.NAIVE) {
    if (ptr >= end) return 0;
    if (load<u16>(ptr) != 34) {
      if (JSON_MODE == JSONMode.SWAR) return 0;
      ptr = skipCursorWhitespace(ptr, end);
      if (ptr >= end || load<u16>(ptr) != 34) return 0;
    } else if (JSON_MODE == JSONMode.SIMD) {
      return skipCursorPlainKeyAndColon(ptr, end);
    }
    if (end - ptr >= 10) {
      const key = load<u64>(ptr);
      if (<u32>(key >> 32) == 0x003a_0022) {
        const code = <u16>(key >> 16);
        if (code >= 32 && code != 34 && code != 92) return ptr + 8;
      } else if (
        JSON_MODE != JSONMode.SIMD &&
        <u16>(key >> 48) == 34 &&
        end - ptr >= 12 &&
        load<u16>(ptr, 8) == 58
      ) {
        const first = <u16>(key >> 16);
        const second = <u16>(key >> 32);
        if (
          first >= 32 &&
          first != 34 &&
          first != 92 &&
          second >= 32 &&
          second != 34 &&
          second != 92
        )
          return ptr + 10;
      }
    }
    if (JSON_MODE == JSONMode.SIMD) return skipCursorPlainKeyAndColon(ptr, end);
    ptr = scanCursorKeyTail<Table>(ptr + 2, end);
  } else {
    if (ptr >= end || load<u16>(ptr) != 34) return 0;
    return skipCursorPlainKeyAndColon(ptr, end);
  }
  return ptr ? skipCursorColon(ptr, end) : 0;
}

/** Packed checked key: end cursor in bits 1..32, escape-presence flag in bit 0. */
export function scanCursorString(start: usize, end: usize): u64 {
  return stringCursor(start, end, 0, false);
}

// Recognition, grammar checks, and common-case conversion share one digit
// traversal. Exact wide-decimal and binary32 conversions use the existing
// conversion routines.
export function readCursorNumber<T extends number>(
  start: usize,
  end: usize,
  dst: usize,
): usize {
  let ptr = start;
  if (ptr >= end) return 0;
  let code = load<u16>(ptr);
  const negative = code == 45;
  if (negative) {
    ptr += 2;
    if (ptr >= end) return 0;
    code = load<u16>(ptr);
  }
  if (!digit(code)) return 0;
  if (isInteger<T>() && !isSigned<T>() && negative) return 0;
  const leadingZero = code == 48;
  if (
    (JSON_MODE == JSONMode.SWAR || JSON_MODE == JSONMode.SIMD) &&
    isInteger<T>() &&
    isSigned<T>() &&
    sizeof<T>() == 8 &&
    !leadingZero &&
    end - ptr >= 20
  ) {
    const separator = load<u16>(ptr, 18);
    if (separator == 44 || separator == 125 || separator == 93) {
      if (ASC_FEATURE_SIMD && JSON_MODE == JSONMode.SWAR) {
        const digits = i16x8.sub(v128.load(ptr + 2), i16x8.splat(48));
        if (!v128.any_true(i16x8.gt_u(digits, i16x8.splat(9)))) {
          const pairs = i32x4.dot_i16x8_s(
            digits,
            i16x8(1000, 100, 10, 1, 1000, 100, 10, 1),
          );
          const high =
            i32x4.extract_lane(pairs, 0) + i32x4.extract_lane(pairs, 1);
          const low =
            i32x4.extract_lane(pairs, 2) + i32x4.extract_lane(pairs, 3);
          const value = (code - 48) * 100_000_000 + high * 10_000 + low;
          store<i64>(dst, <i64>(negative ? -value : value));
          return ptr + 18;
        }
      } else {
        const first = load<u64>(ptr, 2) - 0x0030_0030_0030_0030;
        const second = load<u64>(ptr, 10) - 0x0030_0030_0030_0030;
        const invalid =
          first |
          (first + 0x0006_0006_0006_0006) |
          second |
          (second + 0x0006_0006_0006_0006);
        if (!(invalid & 0xfff0_fff0_fff0_fff0)) {
          // Each multiply puts its four-digit value in the high 16 bits.
          const high = <i32>((first * 0x03e8_0064_000a_0001) >> 48);
          const low = <i32>((second * 0x03e8_0064_000a_0001) >> 48);
          const value = (code - 48) * 100_000_000 + high * 10_000 + low;
          store<i64>(dst, <i64>(negative ? -value : value));
          return ptr + 18;
        }
      }
    }
  }
  let mantissa = <u64>(code - 48);
  let digits = 1;
  ptr += 2;
  if (
    isInteger<T>() &&
    !leadingZero &&
    (JSON_MODE != JSONMode.NAIVE || (isSigned<T>() && sizeof<T>() == 8))
  ) {
    while (end - ptr >= 8) {
      const group = parse4Digits_PairMul(load<u64>(ptr));
      if (group == U32.MAX_VALUE) break;
      mantissa = mantissa * 10_000 + group;
      ptr += 8;
    }
  }
  code = ptr < end ? load<u16>(ptr) : 0;
  if (leadingZero && digit(code)) return 0;
  while (digit(code)) {
    // Integer conversion wraps as before. Floating conversion keeps at most
    // 19 digits and falls back when the complete mantissa does not fit.
    if (isInteger<T>() || digits < 19)
      mantissa = mantissa * 10 + <u64>(code - 48);
    digits++;
    ptr += 2;
    code = ptr < end ? load<u16>(ptr) : 0;
  }
  let fractionDigits = 0;
  if (code == 46) {
    if (isInteger<T>()) return 0;
    ptr += 2;
    code = ptr < end ? load<u16>(ptr) : 0;
    if (!digit(code)) return 0;
    do {
      if (digits < 19) mantissa = mantissa * 10 + <u64>(code - 48);
      digits++;
      fractionDigits++;
      ptr += 2;
      code = ptr < end ? load<u16>(ptr) : 0;
    } while (digit(code));
  }
  let exponent = 0;
  let exponentNegative = false;
  if ((code | 32) == 101) {
    if (isInteger<T>()) return 0;
    ptr += 2;
    code = ptr < end ? load<u16>(ptr) : 0;
    if (code == 43 || code == 45) {
      exponentNegative = code == 45;
      ptr += 2;
      code = ptr < end ? load<u16>(ptr) : 0;
    }
    if (!digit(code)) return 0;
    do {
      if (exponent < 1_000_000) exponent = exponent * 10 + code - 48;
      ptr += 2;
      code = ptr < end ? load<u16>(ptr) : 0;
    } while (digit(code));
  }
  if (isInteger<T>()) {
    store<T>(dst, <T>(negative ? 0 - mantissa : mantissa));
  } else if (sizeof<T>() == 4) {
    const scale = (exponentNegative ? -exponent : exponent) - fractionDigits;
    if (digits <= 19 && mantissa <= 0x01000000 && scale >= -10 && scale <= 10) {
      // Both operands are exact binary32 values. A binary32 operation avoids
      // introducing a double-rounding step before the final result.
      let value: f32 =
        scale < 0
          ? <f32>mantissa / <f32>loadPow10(-scale)
          : <f32>mantissa * <f32>loadPow10(scale);
      if (negative) value = -value;
      store<f32>(dst, value);
    } else {
      store<f32>(dst, parseDecimalF32(start, ptr));
    }
  } else {
    const scale = (exponentNegative ? -exponent : exponent) - fractionDigits;
    let value: f64;
    if (
      digits <= 19 &&
      mantissa <= MAX_EXACT_MANTISSA &&
      scale >= -22 &&
      scale <= 22
    ) {
      value =
        scale < 0
          ? <f64>mantissa / loadPow10(-scale)
          : <f64>mantissa * loadPow10(scale);
      if (negative) value = -value;
    } else if (digits <= 19) {
      // The complete mantissa is available, so conversion needs no second
      // scan of the source token.
      value = scientific(mantissa, scale);
      if (negative) value = -value;
    } else {
      value = parseDecimalF64(start, ptr);
    }
    store<f64>(dst, value);
  }
  return ptr;
}


@inline
function skipRequiredCursorDigits(ptr: usize, end: usize): usize {
  if (ptr >= end || !digit(load<u16>(ptr))) return 0;
  ptr += 2;
  if (JSON_MODE != JSONMode.NAIVE) return scanDigits(ptr, end);
  while (ptr < end && digit(load<u16>(ptr))) ptr += 2;
  return ptr;
}


@inline
export function skipCursorNumber(start: usize, end: usize): usize {
  if (start >= end) return 0;
  const code = load<u16>(start);
  return JSON_MODE == JSONMode.SIMD
    ? scanCursorNumberFromCode(start, end, code)
    : skipCursorNumberFromCode(start, end, code);
}

function skipCursorNumberFromCode(ptr: usize, end: usize, code: u16): usize {
  return scanCursorNumberFromCode(ptr, end, code);
}


@inline
function scanCursorNumberFromCode<Filter = i32>(
  ptr: usize,
  end: usize,
  code: u16,
): usize {
  if (code == 45) {
    ptr += 2;
    if (ptr >= end) return 0;
    code = load<u16>(ptr);
  }
  if (!digit(code)) return 0;

  if (code == 48) {
    ptr += 2;
    if (ptr >= end) return ptr;
    code = load<u16>(ptr);
    if (JSON_MODE == JSONMode.SIMD && JSON_STRICT && code == 44) return ptr;
    if (digit(code)) return 0;
  } else if (JSON_MODE != JSONMode.NAIVE && end - ptr >= 10) {
    // Short integers avoid a packed mask. The single range check covers
    // the next four units. A longer tail can amortize packed scanning.
    do {
      ptr += 2;
      code = load<u16>(ptr);
      if (!digit(code)) break;
      ptr += 2;
      code = load<u16>(ptr);
      if (!digit(code)) break;
      ptr += 2;
      const pair = JSON_MODE == JSONMode.SIMD ? load<u32>(ptr) : 0;
      code = JSON_MODE == JSONMode.SIMD ? <u16>(pair & 0xffff) : load<u16>(ptr);
      if (!digit(code)) break;
      ptr += 2;
      code = JSON_MODE == JSONMode.SIMD ? <u16>(pair >> 16) : load<u16>(ptr);
      if (!digit(code)) break;
      ptr = scanDigits(ptr + 2, end);
      if (ptr >= end) return ptr;
      code = load<u16>(ptr);
    } while (false);
  } else {
    do {
      ptr += 2;
      if (ptr >= end) return ptr;
      code = load<u16>(ptr);
    } while (digit(code));
  }

  // Only the low five bits of dot and E/e can reach the exact suffix checks.
  if (
    (JSON_MODE == JSONMode.SIMD || isBoolean<Filter>()) &&
    (0x4020 & (1 << (code & 31))) == 0
  )
    return ptr;
  if (code == 46) {
    ptr = skipRequiredCursorDigits(ptr + 2, end);
    if (!ptr || ptr >= end) return ptr;
    code = load<u16>(ptr);
  }
  if ((code | 32) != 101) return ptr;

  ptr += 2;
  if (ptr < end) {
    code = load<u16>(ptr);
    if (code == 43 || code == 45) ptr += 2;
  }
  return skipRequiredCursorDigits(ptr, end);
}

// Skip only values that the checked reader for T would accept. A failure lets
// the caller run its ordinary decoder, preserving its diagnostics and policy.
export function skipCursorScalar<T>(start: usize, end: usize): usize {
  if (start >= end) return 0;
  const first = load<u16>(start);
  if (isBoolean<T>())
    return first == 116 || first == 102
      ? readCursorLiteral(start, end, first)
      : 0;
  if (isInteger<T>()) {
    if (!isSigned<T>() && first == 45) return 0;
    const digits = first == 45 ? start + 2 : start;
    const next = scanDigits(digits, end);
    if (next == digits || (next - digits > 2 && load<u16>(digits) == 48))
      return 0;
    if (next < end) {
      const code = load<u16>(next);
      if (code == 46 || (code | 32) == 101) return 0;
    }
    return next;
  }
  if (isFloat<T>()) return skipCursorNumber(start, end);
  return 0;
}


@inline
export function skipCursorGeneric<T>(start: usize, end: usize): usize {
  if (isString<T>()) return skipCursorString(start, end);
  if (isBoolean<T>() || isInteger<T>() || isFloat<T>())
    return skipCursorScalar<T>(start, end);
  return 0;
}

// Kinds are fixed by the transform from the field's declaring scope. Keeping
// native type names here prevents a caller's shadowed aliases from rebinding
// a child model's validation policy.
@inline
export function skipCursorNative(start: usize, end: usize, kind: i32): usize {
  if (kind == 0) return skipCursorString(start, end);
  if (kind == 1) return skipCursorScalar<bool>(start, end);
  if (kind == 2) return skipCursorScalar<i32>(start, end);
  if (kind == 3) return skipCursorScalar<u32>(start, end);
  if (kind == 4) return skipCursorScalar<f64>(start, end);
  return 0;
}

/** Checked, allocation-free scan for arrays of native scalars or strings. */
export function skipCursorNativeArray<T>(start: usize, end: usize): usize {
  if (start >= end || load<u16>(start) != 91) return 0;
  let ptr = skipCursorWhitespace(start + 2, end);
  if (ptr >= end) return 0;
  if (load<u16>(ptr) == 93) return ptr + 2;
  while (ptr < end) {
    let next: usize = 0;
    if (isNullable<T>() && load<u16>(ptr) == 110)
      next = readCursorLiteral(ptr, end, 110);
    else if (isString<T>()) next = skipCursorString(ptr, end);
    else next = skipCursorScalar<T>(ptr, end);
    if (!next) return 0;
    ptr = skipCursorWhitespace(next, end);
    if (ptr >= end) return 0;
    const code = load<u16>(ptr);
    if (code == 93) return ptr + 2;
    if (code != 44) return 0;
    ptr = skipCursorWhitespace(ptr + 2, end);
    if (ptr >= end) return 0;
  }
  return 0;
}

export function readCursorLiteral(start: usize, end: usize, code: u16): usize {
  if (
    code == 116 &&
    start + 8 <= end &&
    load<u64>(start) == 0x0065_0075_0072_0074
  )
    return start + 8;
  if (
    code == 102 &&
    start + 10 <= end &&
    load<u64>(start) == 0x0073_006c_0061_0066 &&
    load<u16>(start, 8) == 101
  )
    return start + 10;
  if (
    code == 110 &&
    start + 8 <= end &&
    load<u64>(start) == 0x006c_006c_0075_006e
  )
    return start + 8;
  return 0;
}

// Discard traversal cannot invoke user code. Its bounded scratch stack is used
// only until this synchronous call returns, never across materialization or a
// custom deserializer. Byte states need no managed references or lazy heap
// allocation. Each byte saves the parent container's opening delimiter;
// the current container stays local across sibling values.
const DISCARD_CONTAINERS: usize = memory.data(MAX_CURSOR_DEPTH);

// ASCII token classes: number or invalid, container, string, literal, whitespace.
const RAW_TOKEN_KIND: usize = memory.data<u8>([
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  4,
  4,
  0,
  0,
  4,
  0,
  0, // 0x00–0x0f
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0, // 0x10–0x1f
  4,
  0,
  2,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0, // 0x20–0x2f
  5,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0, // 0x30–0x3f
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0, // 0x40–0x4f
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  0, // 0x50–0x5f
  0,
  0,
  0,
  0,
  0,
  0,
  3,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  3,
  0, // 0x60–0x6f
  0,
  0,
  0,
  0,
  3,
  0,
  0,
  0,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  0, // 0x70–0x7f
]);

// Each accepted iteration proves both the comma and the complete Boolean.
function skipCompactBooleanSiblings(ptr: usize, end: usize): usize {
  while (end - ptr >= 10) {
    const prefix = load<u64>(ptr);
    if (prefix == 0x0075_0072_0074_002c && load<u16>(ptr, 8) == 101) {
      ptr += 10;
    } else if (
      prefix == 0x006c_0061_0066_002c &&
      end - ptr >= 12 &&
      load<u32>(ptr, 8) == 0x0065_0073
    ) {
      ptr += 12;
    } else {
      break;
    }
  }
  return ptr;
}

function skipCompactBooleanObjectRouteSiblings(ptr: usize, end: usize): usize {
  while (end - ptr >= 12) {
    const prefix = load<u64>(ptr);
    const isTrue = (prefix & 0x0010_0000) != 0;
    const expected = select<u64>(
      0x0075_0072_0074_002c,
      0x006c_0061_0066_002c,
      isTrue,
    );
    if (prefix != expected) return ptr;
    const tail = load<u32>(ptr, 8);
    if (isTrue ? <u16>tail != 101 : tail != 0x0065_0073) return ptr;
    ptr += isTrue ? 10 : 12;
  }
  if (
    end - ptr >= 10 &&
    load<u64>(ptr) == 0x0075_0072_0074_002c &&
    load<u16>(ptr, 8) == 101
  )
    return ptr + 10;
  return ptr;
}

// Skip complete compact integer members and return the next key cursor.
@noinline
function skipCompactIntegerMembers(keyStart: usize, end: usize): usize {
  return skipCompactIntegerMembersInline(keyStart, end);
}


@inline
function skipCompactIntegerMembersInline<Signed = i32>(
  keyStart: usize,
  end: usize,
): usize {
  while (end - keyStart >= 16) {
    const key = load<u64>(keyStart);
    if ((key & 0xffff_ffff_0000_ffff) != 0x003a_0022_0000_0022) break;
    const keyCode = <u16>(key >> 16);
    if (JSON_MODE == JSONMode.SWAR && isBoolean<Signed>()) {
      if (keyCode <= 92) {
        // Low word: all controls and quote. High word: backslash.
        const events = select<u64>(
          0x0000_0004_ffff_ffff,
          0x1000_0000,
          keyCode < 64,
        );
        if ((events >> (keyCode & 63)) & 1) break;
      }
    } else if (isCursorKeyEvent(keyCode)) {
      break;
    }
    const value = load<u64>(keyStart, 8);
    if (isBoolean<Signed>() && <u16>value == 45) {
      const first = <u16>(value >> 16);
      const next = <u16>(value >> 32);
      if (!digit(first)) break;
      if (next == 44) {
        keyStart += 14;
        continue;
      }
      if (first != 48 && digit(next) && <u16>(value >> 48) == 44) {
        keyStart += 16;
        continue;
      }
      break;
    }
    if (<u16>(value >> 48) != 44) {
      const first = <u16>value;
      const second = <u16>(value >> 16);
      if (!digit(first)) break;
      if (second == 44) {
        keyStart += 12;
        continue;
      }
      if (first != 48 && digit(second) && <u16>(value >> 32) == 44) {
        keyStart += 14;
        continue;
      }
      break;
    }
    // The leading lane accepts '1' through '9'. The other lanes also accept '0'.
    const digits = value - 0x0030_0030_0031;
    if (((digits | (digits + 0x0006_0006_0007)) & 0x0000_fff0_fff0_fff0) != 0)
      break;
    keyStart += 16;
  }
  return keyStart;
}

// At a proven object value, consume compact scalar siblings. An odd result
// marks a complete value endpoint for the caller's separator loop.
@inline
function skipCompactScalarMembers<Run>(
  ptr: usize,
  end: usize,
  arrayParent: bool,
): usize {
  const combinedBound = JSON_MODE == JSONMode.SWAR && sizeof<Run>() == 8;
  // With a nonzero end, subtracting one makes the zero sentinel fail the same bound.
  while (combinedBound ? ptr - 1 < end - 1 : ptr < end) {
    let quote: usize;
    if (
      end - ptr >= 8 &&
      (load<u64>(ptr) & 0xffff_ffff_ffff) - 0x0022_002c_0030 <= 9
    ) {
      quote = ptr + 4;
    } else {
      const code = load<u16>(ptr);
      let next: usize;
      if (code == 34)
        next =
          JSON_MODE == JSONMode.SWAR
            ? skipCursorString<bool>(ptr, end)
            : skipCursorString(ptr, end);
      else if (digit(code) || code == 45) {
        next =
          JSON_MODE == JSONMode.SWAR
            ? scanCursorNumberFromCode<bool>(ptr, end, code)
            : scanCursorNumberFromCode(ptr, end, code);
      } else return ptr;
      if (!next) return 0;
      if (end - next >= 4 && load<u32>(next) == 0x0022_002c) {
        quote = next + 2;
      } else if (
        arrayParent &&
        end - next >= 8 &&
        load<u64>(next) == 0x0022_007b_002c_007d
      ) {
        // The next sibling has the same array parent and object frame.
        quote = next + 6;
      } else {
        return next | 1;
      }
    }
    ptr = skipCursorPlainKeyAndColon<bool>(quote, end);
    if (!combinedBound && !ptr) return 0;
  }
  return 0;
}

const RAW_LITERAL_WORDS = memory.data<u64>([
  0, 0, 0, 0, 0x0065_0075_0072_0074, 0, 0x0065_0073_006c_0061, 0, 0, 0, 0, 0, 0,
  0, 0x006c_006c_0075_006e, 0,
]);

export function skipCheckedValue<Run = i32, Hybrid = i32>(
  start: usize,
  end: usize,
  outerDepth: i32 = 0,
): usize {
  if (<u32>outerDepth > <u32>MAX_CURSOR_DEPTH) return 0;
  const simd = JSON_MODE == JSONMode.SIMD || isBoolean<Hybrid>();
  let ptr = simd
    ? start
    : skipCursorWhitespace<Run, Hybrid, i32, bool>(start, end);
  let depth = 0;
  let container: u16 = 0;
  let code: u16 = 0;
  if (simd) {
    if (ptr >= end) return 0;
    code = load<u16>(ptr);
  }
  while (true) {
    if (!simd) {
      if (ptr >= end) return 0;
      code = load<u16>(ptr);
    }
    if (simd) {
      const useSwarTable =
        JSON_MODE == JSONMode.SWAR && isBoolean<Hybrid>() && sizeof<Run>() == 8;
      const useWideTable = JSON_STRICT && !isBoolean<Hybrid>();
      if (!useWideTable && !useSwarTable && code >= 128) return 0;
      const token = useSwarTable
        ? load<u8>(SWAR_KEY_EVENTS + <usize>code) >> 2
        : useWideTable
          ? load<u8>(code, RAW_KEY_EVENT_TABLE) >> 2
          : load<u8>(RAW_TOKEN_KIND + code);
      switch (token) {
        case 1: {
          if (outerDepth + depth >= MAX_CURSOR_DEPTH) return 0;
          if (
            JSON_MODE == JSONMode.SIMD &&
            sizeof<Run>() == 4 &&
            code == 91 &&
            end - ptr >= 10
          ) {
            const body = load<u64>(ptr, 2);
            // Prove both complete digit values and the two delimiters.
            if (
              (body & 0xffff_0000_ffff_0000) == 0x005d_0000_002c_0000 &&
              digit(<u16>body) &&
              digit(<u16>(body >> 32))
            ) {
              ptr += 10;
              break;
            }
          }
          const parent = container;
          ptr += 2;
          if (ptr >= end) return 0;
          let first = load<u16>(ptr);
          if (first <= 32) {
            ptr =
              JSON_MODE == JSONMode.SWAR &&
              isBoolean<Hybrid>() &&
              sizeof<Run>() == 4 &&
              first == 10
                ? skipCursorWhitespace<Run, Hybrid, bool>(ptr + 2, end)
                : skipCursorWhitespace<Run, Hybrid, i32, bool>(ptr, end);
            if (ptr >= end) return 0;
            first = load<u16>(ptr);
          }
          const close = code + 2;
          if (first == close) {
            ptr += 2;
            break;
          } else if (code == 123) {
            ptr = isBoolean<Run>()
              ? skipCompactIntegerMembersInline<bool>(ptr, end)
              : skipCompactIntegerMembers(ptr, end);
            if (
              isBoolean<Run>() &&
              isBoolean<Hybrid>() &&
              ptr < end &&
              load<u16>(ptr) == 34
            ) {
              ptr = skipCursorPlainKeyAndColon<bool>(ptr, end);
            } else {
              if (isBoolean<Hybrid>()) ptr = skipCursorWhitespace(ptr, end);
              ptr =
                isBoolean<Hybrid>() && sizeof<Run>() == 8
                  ? skipCursorKeyAndColon<bool>(ptr, end)
                  : JSON_MODE == JSONMode.SWAR &&
                      isBoolean<Hybrid>() &&
                      sizeof<Run>() == 4
                    ? skipCursorKeyAndColon<i32, bool>(ptr, end)
                    : skipCursorKeyAndColon(ptr, end);
            }
            if (!ptr || (isBoolean<Hybrid>() && ptr >= end)) return 0;
            store<u8>(DISCARD_CONTAINERS + usize(depth++), <u8>parent);
            container = 123;
            code = load<u16>(ptr);
            continue;
          } else {
            store<u8>(DISCARD_CONTAINERS + usize(depth++), <u8>parent);
            container = code;
            code = first;
            continue;
          }
        }
        case 2:
          ptr =
            JSON_MODE == JSONMode.SWAR &&
            isBoolean<Hybrid>() &&
            sizeof<Run>() == 4
              ? skipCursorString<i32, bool>(ptr, end)
              : skipCursorString(ptr, end);
          break;
        case 3:
          if (isBoolean<Run>()) {
            // The token table has already proved the first code unit. For
            // false, compare the last four units; the others fit in one word.
            const isFalse = code == 102;
            const offset: usize = select<usize>(2, 0, isFalse);
            if (end - ptr < 8 + offset) return 0;
            const expected = load<u64>(
              RAW_LITERAL_WORDS + ((<usize>(code & 15)) << 3),
            );
            if (load<u64>(ptr + offset) != expected) return 0;
            ptr += 8 + offset;
          } else {
            if (code == 116) {
              if (end - ptr < 8 || load<u64>(ptr) != 0x0065_0075_0072_0074)
                return 0;
              ptr += 8;
            } else if (code == 102) {
              if (end - ptr < 10 || load<u64>(ptr, 2) != 0x0065_0073_006c_0061)
                return 0;
              ptr += 10;
            } else {
              // The literal table admits only 'true', 'false', and 'null' starters.
              if (end - ptr < 8 || load<u64>(ptr) != 0x006c_006c_0075_006e)
                return 0;
              ptr += 8;
            }
          }
          if (isBoolean<Run>()) {
            // A complete literal can close an object without entering the
            // array-sibling path. The closing brace still has to match.
            if (container == 123 && ptr < end && load<u16>(ptr) == 125) {
              ptr += 2;
              depth--;
              if (!depth) return ptr;
              container = load<u8>(DISCARD_CONTAINERS + usize(depth));
            } else if (container == 91 && code != 110) {
              ptr = skipCompactBooleanObjectRouteSiblings(ptr, end);
            }
          } else if (code != 110) {
            if (container == 91) {
              ptr = skipCompactBooleanSiblings(ptr, end);
            } else if (container == 123 && ptr < end && load<u16>(ptr) == 125) {
              ptr += 2;
              depth--;
              if (!depth) return ptr;
              container = load<u8>(DISCARD_CONTAINERS + usize(depth));
            }
          }
          break;
        case 4:
          if (sizeof<Run>() == 4 && code == 32 && end - ptr >= 4) {
            const following = load<u16>(ptr, 2);
            if (following > 32) {
              ptr += 2;
              code = following;
              continue;
            }
          }
          ptr =
            JSON_MODE == JSONMode.SWAR &&
            isBoolean<Hybrid>() &&
            sizeof<Run>() == 4 &&
            code == 10
              ? skipCursorWhitespace<Run, Hybrid, bool>(ptr + 2, end)
              : skipCursorWhitespace<Run, Hybrid, i32, bool>(
                  code == 10 ? ptr : ptr + 2,
                  end,
                );
          if (ptr >= end) return 0;
          code = load<u16>(ptr);
          continue;
        case 5:
          if (
            JSON_MODE == JSONMode.SWAR &&
            isBoolean<Hybrid>() &&
            sizeof<Run>() == 4 &&
            end - ptr >= 4
          ) {
            const separator = load<u16>(ptr, 2);
            if (separator == 44 || separator == 10 || separator == 93) {
              ptr += 2;
              break;
            }
          }
          ptr =
            JSON_MODE == JSONMode.SWAR &&
            isBoolean<Hybrid>() &&
            sizeof<Run>() == 8
              ? scanCursorNumberFromCode<bool>(ptr, end, 48)
              : scanCursorNumberFromCode(ptr, end, 48);
          break;
        default:
          ptr =
            JSON_MODE == JSONMode.SWAR &&
            isBoolean<Hybrid>() &&
            sizeof<Run>() == 8
              ? scanCursorNumberFromCode<bool>(ptr, end, code)
              : scanCursorNumberFromCode(ptr, end, code);
          break;
      }
      if (!ptr) return 0;
    } else {
      if ((code & 0xffdf) == 91) {
        if (outerDepth + depth >= MAX_CURSOR_DEPTH) return 0;
        store<u8>(DISCARD_CONTAINERS + usize(depth++), <u8>container);
        container = code;
        ptr += 2;
        ptr = skipCursorWhitespace<Run, Hybrid, i32, bool>(ptr, end);
        if (ptr >= end) return 0;
        const close = code + 2;
        if (load<u16>(ptr) == close) {
          ptr += 2;
          depth--;
          container = load<u8>(DISCARD_CONTAINERS + usize(depth));
        } else if (code == 123) {
          ptr = skipCursorKeyAndColon(ptr, end);
          if (!ptr) return 0;
          ptr = skipCursorWhitespace<Run, Hybrid, i32, bool>(ptr, end);
          continue;
        } else {
          continue;
        }
      } else {
        if (code == 34) ptr = skipCursorString(ptr, end);
        else if (code == 116 || code == 102 || code == 110)
          ptr = readCursorLiteral(ptr, end, code);
        else ptr = skipCursorNumberFromCode(ptr, end, code);
        if (!ptr) return 0;
      }
    }

    // A complete value can close any number of parent containers. The stack
    // restores a parent kind only when a container closes; grammar phase is
    // represented by this control-flow position.
    if (simd && !depth) return ptr;
    while (simd || depth) {
      if (ptr >= end) return 0;
      code = load<u16>(ptr);
      if (code != 44) {
        // The native generic walker retries after valid whitespace.
        if (
          JSON_MODE == JSONMode.SIMD && sizeof<Run>() == 4
            ? code != container + 2
            : simd
              ? code <= 32
              : isCursorWhitespace(code)
        ) {
          if (simd && code == 10) {
            ptr =
              JSON_MODE == JSONMode.SWAR &&
              isBoolean<Hybrid>() &&
              sizeof<Run>() == 4
                ? skipCursorWhitespace<Run, Hybrid, bool>(ptr + 2, end)
                : isFloat<Run>()
                  ? skipRawAfterLineFeed(ptr + 2, end)
                  : skipCursorWhitespace<Run, Hybrid, i32, bool>(ptr, end);
          } else {
            if (simd && !isCursorWhitespace(code)) return 0;
            ptr = skipCursorWhitespace<Run, Hybrid, i32, bool>(ptr + 2, end);
          }
          if (JSON_MODE != JSONMode.SWAR || sizeof<Run>() != 4) continue;
          if (ptr >= end) return 0;
          code = load<u16>(ptr);
        }
        if (JSON_MODE != JSONMode.SWAR || sizeof<Run>() != 4 || code != 44) {
          if (code != container + 2) return 0;
          if (
            sizeof<Run>() == 8 &&
            (JSON_MODE == JSONMode.SIMD ||
              (JSON_MODE == JSONMode.SWAR && isBoolean<Hybrid>())) &&
            code == 125 &&
            depth > 1 &&
            end - ptr >= 8 &&
            load<u32>(ptr, 2) == 0x007b_002c &&
            load<u16>(ptr, 6) == 34 &&
            load<u8>(DISCARD_CONTAINERS + usize(depth - 1)) == 91
          ) {
            ptr = skipCursorKeyAndColon<bool>(ptr + 6, end);
            if (!ptr || ptr >= end) return 0;
            code = load<u16>(ptr);
            break;
          }
          ptr += 2;
          depth--;
          if (simd && !depth) return ptr;
          container = load<u8>(DISCARD_CONTAINERS + usize(depth));
          continue;
        }
      }
      ptr += 2;
      if (!simd) {
        ptr = skipCursorWhitespace<Run, Hybrid, i32, bool>(ptr, end);
        if (ptr >= end) return 0;
      }
      if (container == 123) {
        if (
          (isBoolean<Run>() || sizeof<Run>() == 8) &&
          isBoolean<Hybrid>() &&
          ptr < end &&
          load<u16>(ptr) == 34
        ) {
          ptr = skipCursorPlainKeyAndColon<bool>(ptr, end);
        } else {
          if (isBoolean<Hybrid>())
            ptr = skipCursorWhitespace<Run, Hybrid, i32, bool>(ptr, end);
          ptr =
            isBoolean<Hybrid>() && sizeof<Run>() == 8
              ? skipCursorKeyAndColon<bool>(ptr, end)
              : JSON_MODE == JSONMode.SWAR &&
                  isBoolean<Hybrid>() &&
                  sizeof<Run>() == 4
                ? skipCursorKeyAndColon<i32, bool>(ptr, end)
                : skipCursorKeyAndColon(ptr, end);
        }
        if (!ptr || (isBoolean<Hybrid>() && ptr >= end)) return 0;
        if (isBoolean<Run>() || (isBoolean<Hybrid>() && sizeof<Run>() == 8)) {
          const arrayParent =
            depth > 1 && load<u8>(DISCARD_CONTAINERS + usize(depth - 1)) == 91;
          ptr = skipCompactScalarMembers<Run>(ptr, end, arrayParent);
          if (!ptr) return 0;
          if (ptr & 1) {
            ptr &= ~(<usize>1);
            continue;
          }
          code = load<u16>(ptr);
        } else if (simd && sizeof<Run>() == 8) {
          while (true) {
            if (end - ptr < 8) {
              code = load<u16>(ptr);
              break;
            }
            const tokenAndQuote = load<u64>(ptr) & 0xffff_ffff_ffff;
            code = <u16>(tokenAndQuote & 0xffff);
            let quote = ptr + 4;
            if (tokenAndQuote - 0x0022_002c_0030 > 9) {
              if (<u32>(code - 49) > 8) break;
              const separator = scanDigits(ptr + 2, end);
              if (end - separator < 4 || load<u32>(separator) != 0x0022_002c)
                break;
              quote = separator + 2;
            }
            ptr = skipCursorPlainKeyAndColon<Hybrid>(quote, end);
            if (!ptr || (isBoolean<Hybrid>() && ptr >= end)) return 0;
          }
        } else if (!simd) {
          ptr = skipCursorWhitespace<Run, Hybrid, i32, bool>(ptr, end);
        }
      } else if (simd) {
        if (ptr >= end) return 0;
        if (
          isBoolean<Run>() &&
          end - ptr >= 4 &&
          load<u32>(ptr) == 0x0022_007b
        ) {
          // The comma belongs to an array, and the next object starts with a key.
          if (outerDepth + depth >= MAX_CURSOR_DEPTH) return 0;
          ptr = skipCompactIntegerMembersInline<bool>(ptr + 2, end);
          if (isBoolean<Hybrid>() && ptr < end && load<u16>(ptr) == 34) {
            ptr = skipCursorPlainKeyAndColon<bool>(ptr, end);
          } else {
            if (isBoolean<Hybrid>()) ptr = skipCursorWhitespace(ptr, end);
            ptr = skipCursorKeyAndColon(ptr, end);
          }
          if (!ptr || ptr >= end) return 0;
          store<u8>(DISCARD_CONTAINERS + usize(depth++), 91);
          container = 123;
          break;
        }
        if (sizeof<Run>() == 4 && load<u16>(ptr) == 10) {
          // A comma in an array requires a value. Consume its leading LF
          // before token dispatch, then classify the exact next code unit.
          ptr =
            JSON_MODE == JSONMode.SWAR && isBoolean<Hybrid>()
              ? skipCursorWhitespace<Run, Hybrid, bool>(ptr + 2, end)
              : isFloat<Run>()
                ? skipRawAfterLineFeed(ptr + 2, end)
                : skipCursorWhitespace<Run, Hybrid, i32, bool>(ptr, end);
          if (ptr >= end) return 0;
        }
        if (sizeof<Run>() == 8) code = load<u16>(ptr);
        if (
          sizeof<Run>() == 8 &&
          (JSON_MODE == JSONMode.SIMD ||
            (JSON_MODE == JSONMode.SWAR && isBoolean<Hybrid>())) &&
          (digit(code) || code == 45)
        ) {
          while (true) {
            if (JSON_MODE == JSONMode.SIMD && end - ptr >= 18) {
              const block = v128.load(ptr);
              const notDigits = i16x8.gt_u(
                i16x8.sub(block, i16x8.splat(48)),
                i16x8.splat(9),
              );
              const commaLanes = i16x8.eq(block, i16x8.splat(44));
              const commas = i16x8.bitmask(commaLanes);
              if (
                !v128.any_true(v128.andnot(notDigits, commaLanes)) &&
                (commas & 129) == 128 &&
                (commas & (commas << 1)) == 0
              ) {
                const digits = commas ^ 255;
                const zeros = i16x8.bitmask(i16x8.eq(block, i16x8.splat(48)));
                const starts = (commas << 1) | 1;
                if ((zeros & starts & (digits >> 1)) == 0) {
                  const following = load<u16>(ptr, 16);
                  if (digit(following) || following == 45) {
                    ptr += 16;
                    code = following;
                    continue;
                  }
                }
              }
            }
            let next: usize;
            if (
              JSON_MODE != JSONMode.SIMD &&
              code > 48 &&
              code <= 57 &&
              end - ptr >= 16 &&
              !v128.any_true(
                i16x8.gt_u(
                  i16x8.sub(
                    v128.load(ptr),
                    i16x8(48, 48, 48, 48, 48, 48, 48, 44),
                  ),
                  i16x8(9, 9, 9, 9, 9, 9, 9, 0),
                ),
              )
            ) {
              next = ptr + 14;
            } else {
              next =
                JSON_MODE == JSONMode.SWAR &&
                isBoolean<Hybrid>() &&
                sizeof<Run>() == 8
                  ? scanCursorNumberFromCode<bool>(ptr, end, code)
                  : scanCursorNumberFromCode(ptr, end, code);
            }
            if (!next) return 0;
            if (end - next < 4 || load<u16>(next) != 44) {
              ptr = next;
              break;
            }
            const following = load<u16>(next, 2);
            if (!digit(following) && following != 45) {
              ptr = next;
              break;
            }
            ptr = next + 2;
            code = following;
          }
          continue;
        }
      }
      break;
    }
    if (simd) {
      if (sizeof<Run>() != 8) {
        code = load<u16>(ptr);
        if (isFloat<Run>() && code == 32 && end - ptr >= 4) {
          const next = load<u16>(ptr, 2);
          if (next > 32) {
            ptr += 2;
            code = next;
          }
        }
      }
    } else if (!depth) return ptr;
  }
  return 0;
}


@inline
export function skipCheckedRawValue(
  start: usize,
  end: usize,
  outerDepth: i32 = 0,
): usize {
  // Large object and array roots select different compact grammar shortcuts.
  // The available input can extend past the Raw value itself.
  if (JSON_MODE == JSONMode.SIMD && start < end) {
    const first = load<u16>(start);
    if (first == 123 && end - start >= 4 * 1024 * 1024)
      return skipCheckedValue<bool>(start, end, outerDepth);
    if (first == 91 && end - start >= 4 * 1024 * 1024)
      return skipCheckedValue<i64>(start, end, outerDepth);
    if (
      (first == 91 || first == 123) &&
      end - start >= 4 &&
      isCursorWhitespace(load<u16>(start, 2))
    ) {
      return skipCheckedValue<f32>(start, end, outerDepth);
    }
  }
  if (
    ASC_FEATURE_SIMD &&
    JSON_STRICT &&
    JSON_MODE != JSONMode.SIMD &&
    start < end
  ) {
    const first = load<u16>(start);
    if (first == 123 && end - start >= 4 * 1024 * 1024)
      return skipCheckedValue<bool, bool>(start, end, outerDepth);
    if (first == 91 && end - start >= 4 * 1024 * 1024)
      return skipCheckedValue<i64, bool>(start, end, outerDepth);
    if (first == 91 || first == 123)
      return skipCheckedValue<i32, bool>(start, end, outerDepth);
  }
  return skipCheckedValue(start, end, outerDepth);
}

// Private snapshots contain only completely validated composite Raw values.
const RAW_REUSE_CAPACITY: usize = 8_192;
const RAW_REUSE_DATA: usize =
  JSON_MODE == JSONMode.SIMD && JSON_STRICT
    ? memory.data(4 * <i32>RAW_REUSE_CAPACITY)
    : 0;
// Each metadata entry stores a byte length and the outer depth at validation.
const RAW_REUSE_META: usize =
  JSON_MODE == JSONMode.SIMD && JSON_STRICT ? memory.data(32) : 0;

// @ts-expect-error: @lazy is a valid decorator
@lazy const SWAR_RAW_REUSE_DATA: usize = memory.data(
  4 * <i32>RAW_REUSE_CAPACITY,
);
// @ts-expect-error: @lazy is a valid decorator
@lazy const SWAR_RAW_REUSE_META: usize = memory.data(64);
let swarRawReuseEpoch: u64 = 0;

export function resetRawValidationReuse(): void {
  if (JSON_MODE == JSONMode.SIMD) memory.fill(RAW_REUSE_META, 0, 32);
  else swarRawReuseEpoch++;
}

// Modulo four, multiplying by the FNV prime maps (hi, lo) to
// (hi XOR lo, lo). Its square is the identity. XOR all even lanes and
// apply that single transform to the XOR of all odd lanes.
@inline
function rawSnapshotSlot(start: usize): usize {
  const block = v128.xor(v128.load(start), v128.load(start + 16));
  const pair = <u64>(
    (i64x2.extract_lane(block, 0) ^ i64x2.extract_lane(block, 1))
  );
  const folded = <u32>(pair ^ (pair >> 32));
  const odd = folded >> 16;
  return <usize>((1 ^ folded ^ odd ^ (odd << 1)) & 3);
}

export function skipCheckedOwnedRaw(
  start: usize,
  end: usize,
  depth: i32,
): usize {
  const swar = JSON_MODE == JSONMode.SWAR;
  const available = end - start;
  if (available < 512 || (swar && available >= 4 * 1024 * 1024))
    return skipCheckedRawValue(start, end, depth);
  const code = load<u16>(start);
  if (code != 91 && code != 123) return skipCheckedRawValue(start, end, depth);
  const slot = rawSnapshotSlot(start);
  const meta = swar
    ? SWAR_RAW_REUSE_META + slot * 16
    : RAW_REUSE_META + slot * 8;
  const data = swar ? SWAR_RAW_REUSE_DATA : RAW_REUSE_DATA;
  const snapshot = data + slot * RAW_REUSE_CAPACITY;
  const length = <usize>load<u32>(meta);
  // An exact match at an equal or shallower depth has the same valid nesting.
  if (
    (!swar || load<u64>(meta, 8) == swarRawReuseEpoch) &&
    length >= 8 &&
    length <= available &&
    <u32>depth <= load<u32>(meta, 4) &&
    load<u64>(start + length - 8) == load<u64>(snapshot + length - 8)
  ) {
    const prefix = length - 8;
    let offset: usize = 0;
    while (prefix - offset >= 32) {
      const a = start + offset;
      const b = snapshot + offset;
      const first = v128.xor(v128.load(a), v128.load(b));
      const second = v128.xor(v128.load(a + 16), v128.load(b + 16));
      if (v128.any_true(v128.or(first, second))) break;
      offset += 32;
    }
    if (
      prefix - offset >= 16 &&
      prefix - offset < 32 &&
      !v128.any_true(
        v128.xor(v128.load(start + offset), v128.load(snapshot + offset)),
      )
    )
      offset += 16;
    if (prefix - offset < 16) {
      while (
        offset < prefix &&
        load<u16>(start + offset) == load<u16>(snapshot + offset)
      )
        offset += 2;
    }
    if (offset == prefix) return start + length;
  }
  const next = skipCheckedRawValue(start, end, depth);
  if (next) {
    const bytes = next - start;
    if (bytes >= 512 && bytes <= RAW_REUSE_CAPACITY) {
      memory.copy(snapshot, start, bytes);
      store<u32>(meta, <u32>bytes);
      store<i32>(meta, depth, 4);
      if (swar) store<u64>(meta, swarRawReuseEpoch, 8);
    }
  }
  return next;
}

export function validateCursor(data: string): bool {
  const start = changetype<usize>(data);
  const end = start + ((<usize>data.length) << 1);
  const next = skipCheckedValue(start, end);
  return next != 0 && skipCursorWhitespace(next, end) == end;
}
