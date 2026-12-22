import { DefaultExecutor } from "./default.js";
import { getCommunityProvider } from "../providers/community.js";

// Kryzen Team (Free) — community lane. The base URL lives server-only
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
}
