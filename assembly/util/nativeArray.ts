// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Jairus Tanaka

import { allocateObject, linkObject } from "./runtime";

/** Ordinary zero-length Array construction, specialized for its native layout. */
@inline
export function newNativeArray<T>(minimumCapacity: usize = 8): T {
  // Subclasses must run their own constructors. Other runtimes retain the
  // standard constructor, including their backing-buffer initialization.
  if (ASC_RUNTIME == 2 && sizeof<usize>() == 4 && isArray<nonnull<T>>()) {
    if (idof<nonnull<T>>() == idof<Array<valueof<nonnull<T>>>>()) {
      const out = changetype<nonnull<T>>(
        allocateObject(offsetof<nonnull<T>>(), idof<nonnull<T>>()),
      );
      // Ordinary callers keep Array's normal default. Numeric readers can start
      // with two slots; generated reference-array fields can reserve more to
      // avoid copying managed storage on early growth. The ordinary base setter
      // grows smaller buffers as needed. This is separate from empty arrays.
      // Both allocations remain managed roots and retain distinct identity.
      const bytes =
        max(minimumCapacity, <usize>2) << alignof<valueof<nonnull<T>>>();
      const buffer = changetype<ArrayBuffer>(
        allocateObject(bytes, idof<ArrayBuffer>()),
      );
      const ptr = changetype<usize>(out);
      const data = changetype<usize>(buffer);
      store<usize>(ptr, data, offsetof<ArrayBufferView>("buffer"));
      store<usize>(ptr, data, offsetof<ArrayBufferView>("dataStart"));
      store<i32>(ptr, <i32>bytes, offsetof<ArrayBufferView>("byteLength"));
      store<i32>(ptr, 0, offsetof<nonnull<T>>("length_"));
      linkObject(ptr, data, false);
      return changetype<T>(out);
    }
  }
  return instantiate<T>();
}

/** Read the native slot even when a subclass overrides the public getter. */
@inline
export function nativeArrayLength<T>(ptr: usize): i32 {
  return load<i32>(ptr, offsetof<Array<T>>("length_"));
}

/** Append through native storage, keeping the common no-growth path local. */
@inline
export function appendNativeArray<T extends unknown[]>(
  out: T,
  item: valueof<T>,
  fixedFirstGrowth: bool = false,
): void {
  const ptr = changetype<usize>(out);
  // Use base-layout fields even when the instance is a subclass. Its public
  // accessors and operators do not define the parser's native storage policy.
  const index = load<i32>(ptr, offsetof<Array<valueof<T>>>("length_"));
  const shift = <u32>alignof<valueof<T>>();
  const capacity =
    load<u32>(ptr, offsetof<ArrayBufferView>("byteLength")) >> shift;
  if (<u32>index < capacity) {
    const data = load<usize>(ptr, offsetof<ArrayBufferView>("dataStart"));
    store<valueof<T>>(data + ((<usize>index) << shift), item);
    if (isManaged<valueof<T>>()) linkObject(ptr, changetype<usize>(item), true);
    store<i32>(ptr, index + 1, offsetof<Array<valueof<T>>>("length_"));
  } else if (
    fixedFirstGrowth &&
    ASC_RUNTIME == 2 &&
    sizeof<usize>() == 4 &&
    isManaged<valueof<T>>() &&
    index == 8 &&
    capacity == 8
  ) {
    appendNinthGeneratedObject(out, item);
  } else {
    // The ordinary base setter retains growth, overflow checks, zeroing and
    // buffer/root barriers. Keep both managed arguments alive through it.
    changetype<Array<valueof<T>>>(out)[index] = item;
  }
}

// The parser owns this fresh eight-slot wasm32 reference array.
@noinline
function appendNinthGeneratedObject<T extends unknown[]>(
  out: T,
  item: valueof<T>,
): void {
  const buffer = changetype<ArrayBuffer>(
    allocateObject(64, idof<ArrayBuffer>()),
  );
  const ptr = changetype<usize>(out);
  const data = changetype<usize>(buffer);
  memory.copy(
    data,
    load<usize>(ptr, offsetof<ArrayBufferView>("dataStart")),
    32,
  );
  store<valueof<T>>(data + 32, item);
  store<usize>(ptr, data, offsetof<ArrayBufferView>("buffer"));
  store<usize>(ptr, data, offsetof<ArrayBufferView>("dataStart"));
  store<u32>(ptr, 64, offsetof<ArrayBufferView>("byteLength"));
  store<i32>(ptr, 9, offsetof<Array<valueof<T>>>("length_"));
  linkObject(ptr, data, false);
  if (isManaged<valueof<T>>()) linkObject(ptr, changetype<usize>(item), true);
}

/**
 * Resize the native layout without virtual length access. Growth still goes
 * through the base indexed setter, retaining overflow checks, buffer renewal,
 * and GC barriers. Clear newly exposed reference slots before later parsing
 * can allocate: a shortened array may contain untraced stale pointers there.
 */
@inline
export function setNativeArrayLength<T>(out: T, length: i32): void {
  if (length < 0) throw new RangeError("Invalid array length");
  const ptr = changetype<usize>(out);
  const previous = nativeArrayLength<valueof<T>>(ptr);
  const shift = <u32>alignof<valueof<T>>();
  if (length > previous) {
    const capacity =
      load<u32>(ptr, offsetof<ArrayBufferView>("byteLength")) >> shift;
    if (<u32>length > capacity) {
      const storage = changetype<Array<valueof<T>>>(out);
      if (isReference<valueof<T>>()) {
        storage[length - 1] = changetype<valueof<T>>(0);
      } else {
        storage[length - 1] = <valueof<T>>0;
      }
    }
    if (isReference<valueof<T>>()) {
      const data = load<usize>(ptr, offsetof<ArrayBufferView>("dataStart"));
      memory.fill(
        data + ((<usize>previous) << shift),
        0,
        (<usize>(length - previous)) << shift,
      );
    }
  }
  store<i32>(ptr, length, offsetof<Array<valueof<T>>>("length_"));
}
