// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Jairus Tanaka

import { JSONMode } from "../..";
import {
  deserializeUnsigned_NAIVE,
  deserializeUnsignedField_NAIVE,
} from "../naive/unsigned";
import {
  deserializeUnsigned_SWAR,
  deserializeUnsignedField_SWAR,
} from "../swar/integer";
import {
  deserializeUnsigned_SIMD,
  deserializeUnsignedField_SIMD,
} from "../simd/integer";
import { validateJSONIntegerToken } from "../../util/validateJson";
import { readCursorNumber } from "../cursor";
import { markProductionParseError } from "../error";

/**
 * Compile-time dispatch for {@link deserializeUnsigned_NAIVE},
 * {@link deserializeUnsigned_SWAR}, and {@link deserializeUnsigned_SIMD}
 * based on `JSON_MODE`.
 *
 * @param srcStart Pointer to the first UTF-16 code unit.
 * @param srcEnd   Pointer just past the last code unit.
 * @returns The parsed value, truncated to `T`.
 */
export function deserializeUnsigned<T extends number>(
  srcStart: usize,
  srcEnd: usize,
): T {
  // The optimized consume-to-end parsers validate while folding digits. Keep
  // the standalone scan only for the naive backend.
  if (
    JSON_MODE == JSONMode.NAIVE &&
    !validateJSONIntegerToken(srcStart, srcEnd, false, !JSON_STRICT)
  ) {
    markProductionParseError();
    return 0 as T;
  }
  if (JSON_MODE == JSONMode.SIMD) {
    return deserializeUnsigned_SIMD<T>(srcStart, srcEnd);
  } else if (JSON_MODE == JSONMode.NAIVE) {
    return deserializeUnsigned_NAIVE<T>(srcStart, srcEnd);
  } else {
    return deserializeUnsigned_SWAR<T>(srcStart, srcEnd);
  }
}

/**
 * Compile-time dispatch for {@link deserializeUnsignedField_NAIVE},
 * {@link deserializeUnsignedField_SWAR}, and
 * {@link deserializeUnsignedField_SIMD} based on `JSON_MODE`.
 *
 * @param srcStart  Pointer to the first UTF-16 code unit.
 * @param srcEnd    Pointer just past the last code unit.
 * @param dstObj    Destination object pointer.
 * @param dstOffset Byte offset of the field within `dstObj`.
 * @returns The source position immediately after the last digit consumed.
 */
export function deserializeUnsignedField<T extends number>(
  srcStart: usize,
  srcEnd: usize,
  dstObj: usize,
  dstOffset: usize = 0,
): usize {
  if (JSON_STRICT)
    return readCursorNumber<T>(srcStart, srcEnd, dstObj + dstOffset);
  let end: usize;
  if (JSON_MODE == JSONMode.SIMD) {
    end = deserializeUnsignedField_SIMD<T>(srcStart, srcEnd, dstObj, dstOffset);
  } else if (JSON_MODE == JSONMode.NAIVE) {
    end = deserializeUnsignedField_NAIVE<T>(
      srcStart,
      srcEnd,
      dstObj,
      dstOffset,
    );
  } else {
    end = deserializeUnsignedField_SWAR<T>(srcStart, srcEnd, dstObj, dstOffset);
  }
  return end;
}
