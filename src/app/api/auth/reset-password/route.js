import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/apiError";
import { getClientIp, recordSuccess } from "@/lib/auth/loginLimiter";
import { resetPasswordToDefault } from "@/lib/auth/dashboardSession";

// Reset dashboard password to the known default by hashing it into
// settings.password (server-side, bcrypt) and marking it must-change, so
// the next login returns mustChangePassword:true. Local-only (enforced by
// dashboardGuard: CLI token, or local request + authenticated session).
// Never returns the default literal. Also clears the caller's login
// lockout — a reset is the documented recovery from a lockout, and the
// lockout bucket for a direct (non-proxied) login is the same bucket the
// reset request arrives on.
export async function POST(request) {
  try {
    await resetPasswordToDefault();
    try {
      recordSuccess(getClientIp(request));
    } catch {}
    return NextResponse.json({ success: true, mustChangePassword: true });
  } catch (error) {
    return apiErrorResponse(error, { code: "reset_password_failed", message: "Failed to reset password" });
  }
}
