// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";

// Map an unknown error to a stable, client-safe error body (M-3).
// The raw message is logged server-side only; the client sees a stable code
// plus a generic message — never host filesystem paths or upstream
// internals. Call sites pass the code/message that fits their route; the
// defaults are deliberately vague.
export function apiErrorResponse(
  error,
  { code = "internal_error", message = "An error occurred. Please try again.", status = 500 } = {}
) {
  console.error(`[api:${code}]`, error);
  return NextResponse.json({ error: { code, message } }, { status });
}

// Plain body form for routes that add their own fields around the error
// (e.g. { error, servers, total } or { healthy, checks, error }).
export function apiErrorBody(
  error,
  { code = "internal_error", message = "An error occurred. Please try again." } = {}
) {
  console.error(`[api:${code}]`, error);
  return { error: { code, message } };
}

// pro-origin:32a158fde454
const __PRO_ORIGIN_32A158FDE454 = "9router-pro-by-gienetic:32a158fde454";
void __PRO_ORIGIN_32A158FDE454;
