import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/apiError";
import { ensurePasswordReady, setFirstRunPassword } from "@/lib/auth/dashboardSession";
import { isLocalRequest } from "@/dashboardGuard";

// This API route is called automatically to initialize app
export async function GET() {
  return new Response("Initialized", { status: 200 });
}

// First-run set-password (pro.32 audit A2): a fresh install with no stored
// password and no INITIAL_PASSWORD has no way to log in — the settings
// PATCH sits behind the dashboard guard, so this is the one
// unauthenticated path that can set the initial password. One-shot by
// construction: it succeeds ONLY when no usable password exists yet
// (no stored hash, no legacy value, no INITIAL_PASSWORD —
// ensurePasswordReady/setFirstRunPassword re-check before writing).
// Once a password exists, every further call is refused with 409, so this
// endpoint can never change or overwrite a set password.
export async function POST(request) {
  // First-run claim is local-only: a fresh install exposed to the internet
  // must not be claimable by whoever scans it first. Remote installs set
  // INITIAL_PASSWORD instead.
  if (!isLocalRequest(request)) {
    return NextResponse.json(
      { error: "First-run setup is local-only. Set INITIAL_PASSWORD and restart for remote installs." },
      { status: 403 }
    );
  }
  try {
    const body = await request.json().catch(() => ({}));
    const password = body?.password ?? body?.newPassword;
    if (typeof password !== "string" || password.length < 8) {
      return NextResponse.json(
        { error: "Password must be at least 8 characters" },
        { status: 400 }
      );
    }

    // Refuse when a password already exists in any form. This runs
    // ensurePasswordReady first so a set INITIAL_PASSWORD (hashed into
    // settings here) or a legacy plaintext value also counts as "set".
    const settings = await ensurePasswordReady();
    if (settings?.password) {
      return NextResponse.json(
        { error: "Password already set. Use the dashboard to change it, or reset it via the 9Router CLI." },
        { status: 409 }
      );
    }

    await setFirstRunPassword(password);
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error?.message === "Password already set") {
      return NextResponse.json(
        { error: "Password already set. Use the dashboard to change it, or reset it via the 9Router CLI." },
        { status: 409 }
      );
    }
    return apiErrorResponse(error, { code: "init_password_failed", message: "Failed to set initial password" });
  }
}
