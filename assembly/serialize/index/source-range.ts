// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Jairus Tanaka

import { bs } from "../../../lib/as-bs";
import { readCursorNumber, skipCursorString } from "../../deserialize/cursor";
import { isSpace } from "../../util/isSpace";
import { scanDigits } from "../../util/scanDigits";
import { serializeFloat64 } from "./float";

const NUMBER_SLOT = memory.data(sizeof<f64>());


@noinline
function skipLooseString(ptr: usize, end: usize): usize {
  ptr += 2;
  let escaped = false;
  while (ptr < end) {
    const code = load<u16>(ptr);
    if (code == 34 && !escaped) return ptr + 2;
    escaped = code == 92 ? !escaped : false;
    ptr += 2;
  }
  return 0;
}


@inline
function isLooseTokenEnd(code: u16): bool {
  return code == 44 || code == 93 || code == 125 || isSpace(code);
}


@noinline
function skipLooseToken(ptr: usize, end: usize): usize {
  while (ptr < end) {
    if (isLooseTokenEnd(load<u16>(ptr))) break;
    ptr += 2;
  }
  return ptr;
}


@inline
function copySourceRange(start: usize, end: usize): void {
  const size = end - start;
  if (!size) return;
  bs.proposeSize(<u32>size);
  memory.copy(bs.offset, start, size);
  bs.offset += size;
}

/** Emit a deferred source slice without materializing its objects or arrays. */
export function serializeSourceRange(start: usize, end: usize): void {
  let pending = start;
  let ptr = start;
  while (ptr < end) {
    const code = load<u16>(ptr);
    if (code == 34) {
      let next = skipCursorString(ptr, end);
      if (!next) {
        next = skipLooseString(ptr, end);
        if (!next) break;
      }
      ptr = next;
      continue;
    }
    if (code == 45 || <u32>(code - 48) <= 9) {
      const digits = code == 45 ? ptr + 2 : ptr;
      const integerEnd = scanDigits(digits, end);
      if (integerEnd == digits) {
        ptr = skipLooseToken(digits, end);
        continue;
      }
      const suffix = integerEnd < end ? load<u16>(integerEnd) : 0;
      const negativeZero =
        code == 45 && integerEnd - digits == 2 && load<u16>(digits) == 48;
      if (!negativeZero && suffix != 46 && (suffix | 32) != 101) {
        // A bare source integer may be larger than binary64 can represent.
        // Preserve the whole token if a bare integer prefix has a malformed suffix.
        ptr =
          integerEnd == end || isLooseTokenEnd(suffix)
            ? integerEnd
            : skipLooseToken(integerEnd, end);
        continue;
      }

      const next = readCursorNumber<f64>(ptr, end, NUMBER_SLOT);
      if (!next) {
        ptr = skipLooseToken(integerEnd, end);
        continue;
      }
      if (next < end && !isLooseTokenEnd(load<u16>(next))) {
        ptr = skipLooseToken(next, end);
        continue;
      }
      copySourceRange(pending, ptr);
      serializeFloat64(load<f64>(NUMBER_SLOT));
      ptr = next;
      pending = next;
      continue;
    }
    ptr += 2;
  }
  copySourceRange(pending, end);
}
