import assert from "node:assert";
import {
  formatIdNumber,
  keyTokenQuotaMessage,
  keyCostQuotaMessage,
  keyDailyCapMessage,
  keyRateLimitMessage,
  keyTpmLimitMessage,
  keyModelRpmMessage,
  keyModelQuotaMessage,
  perModelRateLimitMessage,
} from "../../src/lib/keyLimitMessages.js";

describe("key limit messages (profesional, id-ID)", () => {
  it("formats numbers with id-ID thousand separators", () => {
    assert.equal(formatIdNumber(4000120702), "4.000.120.702");
    assert.equal(formatIdNumber(4000000000), "4.000.000.000");
    assert.equal(formatIdNumber(0), "0");
    assert.equal(formatIdNumber("abc"), "0");
  });

  it("token quota: exact member case, no Nasir, admin guidance", () => {
    const msg = keyTokenQuotaMessage(4000120702, 4000000000, 24);
    assert.equal(
      msg,
      "Quota token API key Anda telah habis. Pemakaian 4.000.120.702 dari 4.000.000.000 token dalam 24 jam terakhir. Silakan tunggu hingga quota ter-reset, atau hubungi admin/pemilik API key untuk penambahan quota.",
    );
    assert.ok(!msg.includes("Nasir"));
    assert.ok(keyTokenQuotaMessage(10, 10, 168).includes("7 hari terakhir"));
    assert.ok(keyTokenQuotaMessage(10, 10, 720).includes("30 hari terakhir"));
  });

  it("cost quota + daily cap use id-ID money", () => {
    assert.ok(keyCostQuotaMessage(1234.5, 1000, 24).includes("$1.234,50 dari $1.000,00 dalam 24 jam terakhir"));
    const daily = keyDailyCapMessage(12.3, 10, "2026-12-25");
    assert.ok(daily.includes("Batas pengeluaran harian API key Anda telah tercapai"));
    assert.ok(daily.includes("$12,30 dari $10,00 (2026-12-25 UTC)"));
  });

  it("rate limits rpm/rph/rpd/tpm/concurrency in Indonesian", () => {
    assert.ok(keyRateLimitMessage("rpm", { used: 61, limit: 60, scope: "ip" }).includes("61 dari 60 request dalam 1 menit terakhir untuk IP Anda"));
    assert.ok(keyRateLimitMessage("rph", { used: 1001, limit: 1000 }).includes("1.001 dari 1.000 request dalam 1 jam terakhir"));
    assert.ok(keyRateLimitMessage("rpd", { used: 10001, limit: 10000 }).includes("24 jam terakhir"));
    assert.ok(keyRateLimitMessage("concurrency", { used: 5, limit: 5 }).includes("Batas request bersamaan"));
    assert.ok(keyTpmLimitMessage(1000001, 1000000).includes("1.000.001 dari 1.000.000 token dalam 1 menit terakhir"));
  });

  it("per-model messages name the model, all-time quota labelled", () => {
    assert.ok(keyModelRpmMessage("gemini", 11, 10).includes("untuk model gemini telah tercapai. Pemakaian 11 dari 10 request"));
    assert.ok(keyModelQuotaMessage("savant", 500001, 500000, 168).includes("500.001 dari 500.000 token dalam 7 hari terakhir"));
    assert.ok(keyModelQuotaMessage("savant", 5, 5, null).includes("secara keseluruhan"));
    assert.ok(perModelRateLimitMessage("custom", "gpt-x", 121, 120, 60).includes("model custom/gpt-x telah tercapai. Pemakaian 121 dari 120 request per 60 detik"));
  });
});
