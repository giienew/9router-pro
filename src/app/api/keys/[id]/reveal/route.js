// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { NextResponse } from "next/server";
import { getApiKeyById } from "@/lib/localDb";
// NOTE: getApiKeyEncById / decryptStoredApiKey are imported from the repo
// directly because @/lib/localDb does not re-export them in pro.31 (see
// src/models/index.js); add them to localDb if this import is ever moved.
import { getApiKeyEncById, decryptStoredApiKey } from "@/lib/db/repos/apiKeysRepo.js";
import { isKeyConfigured } from "@/lib/atRestCrypto.js";
import { requireDashboardAuth, logAdminEvent } from "@/lib/admin/requireAdmin.js";
import { checkDashboardThrottle, DASHBOARD_THROTTLE_MAX_TEST } from "@/lib/auth/dashboardThrottle";

export const dynamic = "force-dynamic";

// POST /api/keys/:id/reveal — return a key's raw value so the Admin table
// can copy it again (Appsheet complaint 2026-11-21: since the audit, keys
// were hash-only and unrecoverable after creation, so a lost key forced a
// regenerate). The value comes from the AES-256-GCM envelope stored in
// apiKeys.keyEnc at creation/regeneration — never plaintext at rest.
//
// Auth is deliberately stricter than the other key routes: a valid
// dashboard session (`auth_token` cookie) is required, an API key alone
// never opens this route (otherwise any key holder could reveal every
// key, including ONWER). Throttled 10/min and written to the security
// log (key name only, never the value).
//
// Two different failures, two different answers (never the same 410):
//   - 410: NO envelope stored — the key predates the keyEnc column or was
//     created while no credential key was configured. That value is gone
//     for good; only a regenerate makes the key copyable again.
//   - 503: envelope EXISTS but cannot be decrypted — the server credential
//     key (PRO_CREDENTIAL_KEY) is missing or does not match the one that
//     sealed the envelope. This is a server-configuration problem, not a
//     lost key, so it is retryable once the credential key is fixed and
//     must never be reported as "regenerate". No key material is echoed
//     back in either case.
export async function POST(request, { params }) {
  try {
    if (!(await requireDashboardAuth())) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const throttle = checkDashboardThrottle(request, "keys/reveal", DASHBOARD_THROTTLE_MAX_TEST);
    if (!throttle.allowed) {
      return NextResponse.json(
        { error: "Too many reveal attempts, try again shortly" },
        { status: 429, headers: { "Retry-After": String(throttle.retryAfterSec) } }
      );
    }
    const { id } = await params;
    const key = await getApiKeyById(id);
    if (!key) {
      return NextResponse.json({ error: "Key not found" }, { status: 404 });
    }
    const keyEnc = await getApiKeyEncById(id);
    if (!keyEnc) {
      return NextResponse.json(
        { error: "Key dibuat sebelum fitur salin — Regenerate untuk mengaktifkan salin." },
        { status: 410 }
      );
    }
    const raw = decryptStoredApiKey(keyEnc);
    if (!raw) {
      const hint = isKeyConfigured()
        ? "kunci kredensial server tidak cocok dengan envelope ini"
        : "kunci kredensial server (PRO_CREDENTIAL_KEY) belum dikonfigurasi";
      return NextResponse.json(
        { error: `Key tidak dapat didekripsi — ${hint}. Perbaiki konfigurasi server, atau Regenerate key untuk mengaktifkan salin.` },
        { status: 503 }
      );
    }
    await logAdminEvent("api-key-revealed", `Key "${key.name || key.id}" revealed for copy (dashboard session).`);
    return NextResponse.json({ key: raw });
  } catch (error) {
    console.log("Error revealing key:", error);
    return NextResponse.json({ error: "Failed to reveal key" }, { status: 500 });
  }
}

// pro-origin:75a5bb70e865
const __PRO_ORIGIN_75A5BB70E865 = "9router-pro-by-gienetic:75a5bb70e865";
void __PRO_ORIGIN_75A5BB70E865;
