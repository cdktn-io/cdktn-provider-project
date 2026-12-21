/**
 * Copyright (c) HashiCorp, Inc.
 * SPDX-License-Identifier: MPL-2.0
 */

/**
 * Values of cdktn's `CDKTN_STRUCT_DEDUP_MODE`.
 */
export enum StructDedupMode {
  /**
   * Keeps every struct interface name; shares the List/OutputReference classes
   * and mappers of identically shaped structs.
   */
  COMPAT = "compat",
}

/**
 * How `fetch` dedups the generated structs.
 */
export interface StructDedupOptions {
  /**
   * The `CDKTN_STRUCT_DEDUP_MODE` to generate with.
   */
  readonly mode: StructDedupMode;
}
