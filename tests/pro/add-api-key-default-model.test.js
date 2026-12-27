import assert from "node:assert";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const modal = readFileSync(
  join(root, "src/app/(dashboard)/dashboard/providers/[id]/AddApiKeyModal.js"),
  "utf8",
);
const kryzenGo = readFileSync(join(root, "tools/kryzen-proxy/main.go"), "utf8");
const kryzenNode = readFileSync(join(root, "tools/kryzen-proxy/server.mjs"), "utf8");

describe("Add API Key default model is optional (pro.43)", () => {
  it("single + bulk save are not blocked by an empty default model", () => {
    assert.ok(!modal.includes("Default Model is required"));
    assert.ok(!modal.includes("isCompatible && !formData.defaultModel.trim()) return"));
    assert.ok(!modal.includes("(isCompatible && !formData.defaultModel.trim()) ||"));
  });

  it("label says optional and placeholder says auto-detect, both modes", () => {
    assert.equal(modal.split('label="Default Model (optional)"').length - 1, 2);
    assert.equal(modal.split("Leave blank to auto-detect models").length - 1, 2);
  });

  it("empty model is omitted, filled model is still sent", () => {
    assert.ok(modal.includes("isCompatible && formData.defaultModel.trim() ? formData.defaultModel.trim() : undefined"));
    assert.ok(modal.includes("isCompatible && formData.defaultModel.trim() ? { defaultModel: formData.defaultModel.trim() } : {}"));
  });
});

describe("Kryzen proxy global cap defaults unlimited (pro.43)", () => {
  it("Go and Node defaults no longer cut supply at 300M/day", () => {
    assert.ok(kryzenGo.includes('envLimit("KRYZEN_PROXY_DAY_TOKENS", 1<<62'));
    assert.ok(kryzenNode.includes('envLimit("KRYZEN_PROXY_DAY_TOKENS", Number.MAX_SAFE_INTEGER)'));
    assert.ok(!kryzenGo.includes("300_000_000"));
    assert.ok(!kryzenNode.includes("300_000_000"));
  });

  it("per-IP anti-abuse defaults stay", () => {
    assert.ok(kryzenGo.includes('envLimit("KRYZEN_PROXY_RPM", 30'));
    assert.ok(kryzenGo.includes('envLimit("KRYZEN_PROXY_IP_DAY_TOKENS", 10_000_000'));
  });
});
