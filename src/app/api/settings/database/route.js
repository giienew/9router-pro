import { NextResponse } from "next/server";
import { exportDb, getSettings, importDb, updateSettings } from "@/lib/localDb";
import { applyOutboundProxyEnv } from "@/lib/network/outboundProxy";
import { verifyDashboardPassword } from "@/lib/auth/dashboardSession";
import { summarizeBackup, sanitizeSections, sanitizeProviders } from "@/lib/backup/summary.js";
import { getConsistentMachineId } from "@/shared/utils/machineId";

const CLI_TOKEN_HEADER = "x-9r-cli-token";
const CLI_TOKEN_SALT = "9r-cli-auth";
const PASSWORD_HEADER = "x-9r-password";
// Export payloads carry every credential in the DB — never let a browser or
// intermediary cache one.
const NO_STORE = { "Cache-Control": "no-store" };

// opt46 (P1): a CLI request must prove its token VALUE, not just send the
// header. The old presence-only check let any dashboard session skip the
// password re-auth by attaching an arbitrary x-9r-cli-token header. This
// mirrors hasValidCliToken in src/dashboardGuard.js (same salt).
let cachedCliToken = null;
async function hasValidCliToken(request) {
  const token = request.headers.get(CLI_TOKEN_HEADER);
  if (!token) return false;
  if (!cachedCliToken) cachedCliToken = await getConsistentMachineId(CLI_TOKEN_SALT);
  return token === cachedCliToken;
}

export async function GET(request) {
  try {
    if (!(await hasValidCliToken(request)) && !(await verifyDashboardPassword(request.headers.get(PASSWORD_HEADER)))) {
      return NextResponse.json({ error: "Invalid password" }, { status: 401 });
    }
    // Selective export: ?sections=combos,apiKeys and/or
    // ?providers=dahl,codex limit what the file carries.
    const params = request.nextUrl.searchParams;
    const sections = sanitizeSections((params.get("sections") || "").split(",").filter(Boolean));
    const providers = sanitizeProviders((params.get("providers") || "").split(",").filter(Boolean));
    // An explicitly-present but empty/invalid selection must NOT silently
    // widen to a full export (sanitize* returns null = "all"): unchecking
    // every provider in the UI used to download every credential anyway.
    if (params.has("sections") && !sections) {
      return NextResponse.json({ error: "sections must list at least one valid backup section" }, { status: 400 });
    }
    if (params.has("providers") && !providers) {
      return NextResponse.json({ error: "providers must list at least one provider" }, { status: 400 });
    }
    const payload = await exportDb({ sections, providers });
    // Only a full download counts as the last backup for the Settings card.
    if (!sections && !providers) {
      try { await updateSettings({ lastBackupAt: new Date().toISOString() }); } catch {}
    }
    return NextResponse.json(payload, { headers: NO_STORE });
  } catch (error) {
    console.log("Error exporting database:", error);
    return NextResponse.json({ error: "Failed to export database" }, { status: 500 });
  }
}

export async function POST(request) {
  // Malformed JSON is a client error; everything past parsing (importDb,
  // snapshot reads) is server work and must not masquerade as one.
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Backup payload must be a JSON object" }, { status: 400 });
  }
  try {
    // Preview mode: summarize the file without importing anything, so the
    // UI can show exactly what an import would replace before it happens.
    if (body && body.preview === true) {
      const { password, preview, ...payload } = body;
      if (!(await hasValidCliToken(request)) && !(await verifyDashboardPassword(password))) {
        return NextResponse.json({ error: "Invalid password" }, { status: 401 });
      }
      return NextResponse.json({ summary: summarizeBackup(payload) });
    }
    const { password, applySections, ...payload } = body;
    if (!(await hasValidCliToken(request)) && !(await verifyDashboardPassword(password))) {
      return NextResponse.json({ error: "Invalid password" }, { status: 401 });
    }
    // applySections present but empty/invalid = "apply nothing" in the UI,
    // but sanitizeSections maps it to null = "apply everything" in importDb.
    if (applySections !== undefined && !sanitizeSections(applySections)) {
      return NextResponse.json({ error: "applySections must list at least one valid backup section" }, { status: 400 });
    }
    await importDb(payload, { sections: applySections });

    // Ensure proxy settings take effect immediately after a DB import.
    try {
      const settings = await getSettings();
      applyOutboundProxyEnv(settings);
    } catch (err) {
      console.warn("[Settings][DatabaseImport] Failed to re-apply outbound proxy env:", err);
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.log("Error importing database:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to import database" },
      { status: 500 }
    );
  }
}
