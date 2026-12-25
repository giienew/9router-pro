// Kryzen Team Free: community provider ("Bantuan Komunitas").
// No user credential and neither base URL nor API key may appear in
// the registry entry (imported by client code) or the dashboard UI;
// they live server-only in open-sse/providers/community.js.
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => fs.readFileSync(path.resolve(REPO_ROOT, p), "utf-8");

describe("kryzen team community provider", () => {
  it("registry entry is no-auth community with auto-detect models", () => {
    const entry = read("open-sse/providers/registry/kryzen-team.js");
    expect(entry).toContain('id: "kryzen-team"');
    expect(entry).toContain('name: "Kryzen Team Free"');
    expect(entry).toContain("community: true");
    expect(entry).toContain("noAuth: true");
    expect(entry).toContain("passthroughModels: true");
    // Base/key must not ride the client-imported registry entry.
    expect(entry).not.toContain("kryzen.site");
    expect(entry).not.toContain("sk-");
    expect(fs.existsSync(path.resolve(REPO_ROOT, "public/providers/kryzen-team.png"))).toBe(true);
    expect(fs.existsSync(path.resolve(REPO_ROOT, "public/kryzen-team-logo.webp"))).toBe(true);
  });

  it("no supply credential ships in code — lane goes through the community proxy", () => {
    const community = read("open-sse/providers/community.js");
    expect(community).toContain('"kryzen-team"');
    // The donated upstream base + key live only in the proxy
    // server's environment (tools/kryzen-proxy); shipped code holds
    // just the proxy's public address and a placeholder key.
    expect(community).toContain("https://kryzen.exsala.de/v1");
    expect(community).not.toContain("kryzen.site");
    expect(community).not.toContain("sk-");
    expect(community).not.toContain("decodeEmbedded");
    expect(community).not.toContain("CHUNKS");
    const proxy = read("tools/kryzen-proxy/server.mjs");
    expect(proxy).toContain("KRYZEN_UPSTREAM_API_KEY");
    expect(proxy).not.toContain("sk-");
  });

  it("credentials are server-only and injected into transport + auth", () => {
    const community = read("open-sse/providers/community.js");
    expect(community).toContain('"kryzen-team"');
    const executor = read("open-sse/executors/kryzen-team.js");
    expect(executor).toContain('getCommunityProvider("kryzen-team")');
    // providers/index.js is client-reachable via providerModels — it
    // must never import the credential module.
    expect(read("open-sse/providers/index.js")).not.toContain("community.js");
    const auth = read("src/sse/services/auth.js");
    expect(auth).toContain("getCommunityProvider(providerId)?.apiKey");
    const models = read("src/app/api/v1/models/route.js");
    expect(models).toContain("getCommunityProvider(connection?.provider)");
    // No client component imports the credential module.
    for (const f of [
      "src/shared/constants/providers.js",
      "src/app/(dashboard)/dashboard/providers/page.js",
      "src/app/(dashboard)/dashboard/providers/[id]/page.js",
    ]) {
      expect(read(f)).not.toContain("providers/community");
    }
  });

  it("providers page has a Bantuan Komunitas section, About shows both logos", () => {
    const page = read("src/app/(dashboard)/dashboard/providers/page.js");
    expect(page).toContain("Bantuan Komunitas");
    expect(page).toContain("communityEntries");
    const about = read("src/app/(dashboard)/dashboard/about/page.js");
    expect(about).toContain("/logo-pro-v4.png");
    expect(about).toContain("/kryzen-team-logo.webp");
  });

  it("detail page shows Kontak Nasir WhatsApp button for Kryzen only", () => {
    const detail = read("src/app/(dashboard)/dashboard/providers/[id]/page.js");
    expect(detail).toContain('providerInfo.id === "kryzen-team"');
    expect(detail).toContain("Kontak Nasir");
    expect(detail).toContain("https://wa.me/6282353035070");
    expect(detail).not.toContain("0823-5303-5070");
    const proxy = read("tools/kryzen-proxy/server.mjs");
    expect(proxy).toContain("hubungi Nasir di 0823-5303-5070");
  });
});
