// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Jairus Tanaka

import { JSONMode } from "../..";
import {
  deserializeInteger_NAIVE,
  deserializeIntegerField_NAIVE,
} from "../naive/integer";
import {
  deserializeInteger_SWAR,
  deserializeIntegerField_SWAR,
} from "../swar/integer";
import {
  deserializeInteger_SIMD,
  deserializeIntegerField_SIMD,
} from "../simd/integer";
import { validateJSONIntegerToken } from "../../util/validateJson";
import { readCursorNumber } from "../cursor";
import { markProductionParseError } from "../error";

/**
 * Compile-time dispatch for {@link deserializeInteger_NAIVE},
 * {@link deserializeInteger_SWAR}, and {@link deserializeInteger_SIMD}
 * based on `JSON_MODE`.
 *
 * @param srcStart Pointer to the first UTF-16 code unit.
 * @param srcEnd   Pointer just past the last code unit.
 * @returns The parsed value, truncated to `T`.
 */
export function deserializeInteger<T extends number>(
  srcStart: usize,
  srcEnd: usize,
): T {
  // The optimized consume-to-end parsers validate while folding digits. Keep
  // the standalone scan only for the naive backend.
  if (
    JSON_MODE == JSONMode.NAIVE &&
    !validateJSONIntegerToken(srcStart, srcEnd, true, !JSON_STRICT)
  ) {
    markProductionParseError();
    return 0 as T;
  }
  if (JSON_MODE == JSONMode.SIMD) {
    return deserializeInteger_SIMD<T>(srcStart, srcEnd);
  } else if (JSON_MODE == JSONMode.NAIVE) {
    return deserializeInteger_NAIVE<T>(srcStart, srcEnd);
  } else {
    return deserializeInteger_SWAR<T>(srcStart, srcEnd);
  }
}

/**
 * Compile-time dispatch for {@link deserializeIntegerField_NAIVE},
 * {@link deserializeIntegerField_SWAR}, and
 * {@link deserializeIntegerField_SIMD} based on `JSON_MODE`.
 *
 * @param srcStart  Pointer to the first UTF-16 code unit.
 * @param srcEnd    Pointer just past the last code unit.
 * @param dstObj    Destination object pointer.
 * @param dstOffset Byte offset of the field within `dstObj`.
 * @returns The source position immediately after the last digit consumed.
 */
export function deserializeIntegerField<T extends number>(
  srcStart: usize,
  srcEnd: usize,
  dstObj: usize,
  dstOffset: usize = 0,
): usize {
  if (JSON_STRICT)
    return readCursorNumber<T>(srcStart, srcEnd, dstObj + dstOffset);
  let end: usize;
  if (JSON_MODE == JSONMode.SIMD) {
    end = deserializeIntegerField_SIMD<T>(srcStart, srcEnd, dstObj, dstOffset);
  } else if (JSON_MODE == JSONMode.NAIVE) {
    end = deserializeIntegerField_NAIVE<T>(srcStart, srcEnd, dstObj, dstOffset);
  } else {
    end = deserializeIntegerField_SWAR<T>(srcStart, srcEnd, dstObj, dstOffset);
  }
  return end;
}
