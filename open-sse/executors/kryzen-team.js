import { DefaultExecutor } from "./default.js";
import { getCommunityProvider } from "../providers/community.js";

// Kryzen Team Free — community lane. The base URL lives server-only
// in providers/community.js (never in the client-imported registry),
// so this executor resolves it here. The shared API key rides the
// virtual no-auth connection from src/sse/services/auth.js.
export class KryzenTeamExecutor extends DefaultExecutor {
  constructor() {
    super("kryzen-team");
  }

  getBaseUrls() {
    const community = getCommunityProvider("kryzen-team");
    return community ? [`${community.baseUrl}/chat/completions`] : super.getBaseUrls();
  }

  // DefaultExecutor.buildUrl reads config.baseUrl directly, which is
  // intentionally absent from the registry entry for this provider.
  buildUrl() {
    return this.getBaseUrls()[0];
  }

  // Community supply lane: upstream availability errors (empty/exhausted
  // shared supply, rate limit, gateway) get one professional response
  // instead of the raw upstream body. Client request errors (400/404/
  // 422) keep their original message so callers can fix their request.
  parseError(response, bodyText) {
    if ([400, 404, 422].includes(response.status)) {
      return super.parseError(response, bodyText);
    }
    return { status: response.status, message: KRYZEN_SUPPLY_EMPTY_MESSAGE };
  }

  async execute(args) {
    try {
      return await super.execute(args);
    } catch (error) {
      if (error?.name === "AbortError" || args?.signal?.aborted) throw error;
      const wrapped = new Error(KRYZEN_SUPPLY_EMPTY_MESSAGE);
      wrapped.status = 502;
      wrapped.cause = error;
      throw wrapped;
    }
  }
}

export const KRYZEN_SUPPLY_EMPTY_MESSAGE =
  "Layanan Kryzen Team Free sedang tidak tersedia. Kemungkinan supply key sedang kosong atau telah habis. " +
  "Mohon tunggu hingga bantuan supply berikutnya tersedia, lalu coba lagi. " +
  "Silakan hubungi Nasir di 0823-5303-5070 selaku supplier key yang menangani provider Kryzen. " +
  "Terima kasih atas pengertian Anda.";
