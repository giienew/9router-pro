// Pesan limit/quota API key yang dilihat pengguna (9Router Pro).
// Satu sumber untuk semua jalur admission + per-model, supaya bahasanya
// konsisten dan profesional. Ini quota/limit API key pemanggil — bukan
// supply provider — jadi arahannya ke admin/pemilik API key.
const idNumber = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 });
const idMoney = new Intl.NumberFormat("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function formatIdNumber(value) {
  const n = Number(value);
  return idNumber.format(Number.isFinite(n) ? Math.round(n) : 0);
}

function formatUsd(value) {
  const n = Number(value);
  return `$${idMoney.format(Number.isFinite(n) ? n : 0)}`;
}

// "24 jam terakhir" / "7 hari terakhir" / "30 hari terakhir"
export function windowLabel(windowHours) {
  const h = Number(windowHours);
  if (!Number.isFinite(h) || h <= 0) return null;
  if (h > 24 && h % 24 === 0) return `${formatIdNumber(h / 24)} hari terakhir`;
  return `${formatIdNumber(h)} jam terakhir`;
}

const QUOTA_GUIDANCE = "Silakan tunggu hingga quota ter-reset, atau hubungi admin/pemilik API key untuk penambahan quota.";
const LIMIT_GUIDANCE = "Silakan coba lagi nanti, atau hubungi admin/pemilik API key untuk penambahan limit.";

export function keyTokenQuotaMessage(used, limit, windowHours) {
  const window = windowLabel(windowHours);
  return `Quota token API key Anda telah habis. Pemakaian ${formatIdNumber(used)} dari ${formatIdNumber(limit)} token${window ? ` dalam ${window}` : ""}. ${QUOTA_GUIDANCE}`;
}

export function keyCostQuotaMessage(costUsed, costLimit, windowHours) {
  const window = windowLabel(windowHours);
  return `Quota biaya API key Anda telah habis. Pemakaian ${formatUsd(costUsed)} dari ${formatUsd(costLimit)}${window ? ` dalam ${window}` : ""}. ${QUOTA_GUIDANCE}`;
}

export function keyDailyCapMessage(spent, cap, day) {
  return `Batas pengeluaran harian API key Anda telah tercapai. Pemakaian hari ini ${formatUsd(spent)} dari ${formatUsd(cap)}${day ? ` (${day} UTC)` : ""}. Silakan tunggu hingga hari berikutnya (UTC), atau hubungi admin/pemilik API key untuk penambahan quota.`;
}

export function keyRateLimitMessage(kind, verdict) {
  const used = formatIdNumber(verdict.used);
  const limit = formatIdNumber(verdict.limit);
  if (kind === "concurrency") {
    return `Batas request bersamaan API key Anda telah tercapai (${limit} request sedang berjalan). Silakan tunggu request yang sedang berjalan selesai, lalu coba lagi.`;
  }
  const window = kind === "rpm" ? "1 menit terakhir" : kind === "rph" ? "1 jam terakhir" : "24 jam terakhir";
  const scope = verdict.scope === "ip" ? " untuk IP Anda" : "";
  return `Batas request API key Anda telah tercapai. Pemakaian ${used} dari ${limit} request dalam ${window}${scope}. ${LIMIT_GUIDANCE}`;
}

export function keyTpmLimitMessage(used, limit) {
  return `Batas token per menit API key Anda telah tercapai. Pemakaian ${formatIdNumber(used)} dari ${formatIdNumber(limit)} token dalam 1 menit terakhir. ${LIMIT_GUIDANCE}`;
}

export function keyModelRpmMessage(model, used, rpm) {
  return `Batas request API key Anda untuk model ${model} telah tercapai. Pemakaian ${formatIdNumber(used)} dari ${formatIdNumber(rpm)} request dalam 1 menit terakhir. ${LIMIT_GUIDANCE}`;
}

export function keyModelQuotaMessage(model, used, limit, windowHours) {
  const window = windowLabel(windowHours);
  return `Quota token API key Anda untuk model ${model} telah habis. Pemakaian ${formatIdNumber(used)} dari ${formatIdNumber(limit)} token${window ? ` dalam ${window}` : " secara keseluruhan"}. ${QUOTA_GUIDANCE}`;
}

export function perModelRateLimitMessage(provider, model, used, limit, windowSec) {
  return `Batas request untuk model ${provider}/${model} telah tercapai. Pemakaian ${formatIdNumber(used)} dari ${formatIdNumber(limit)} request per ${formatIdNumber(windowSec)} detik. Silakan coba lagi nanti.`;
}
