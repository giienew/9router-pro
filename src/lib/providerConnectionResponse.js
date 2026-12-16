import { AI_PROVIDERS } from "@/shared/constants/providers";

export function usesAwsCredentialForm(provider) {
  return AI_PROVIDERS[provider]?.credentialForm === "aws";
}

// Secret-bearing providerSpecificData fields that must never leave the
// server in a connection response, for any provider. Denylist (not
// allowlist) so existing UI fields keep working.
const SECRET_PSD_FIELDS = [
  "sessionToken",
  "copilotToken",
  "mimoPassToken",
  "clientSecret",
  "apiKey",
  "token",
  "secret",
  "password",
  "cookie",
];

// Mask the password in a proxy URL (scheme://user:pass@host) while keeping
// it recognizable in the edit form. Unparseable values pass through only
// when they contain no "@" credential part.
export function maskProxyUrlPassword(url) {
  if (typeof url !== "string" || !url.includes("@")) return url;
  try {
    const parsed = new URL(url);
    if (parsed.password) parsed.password = "***";
    return parsed.toString();
  } catch {
    return url.replace(/(\/\/[^:/@]+):[^@/]*@/, "$1:***@");
  }
}

export function toProviderConnectionResponse(connection) {
  const { apiKey, accessToken, refreshToken, idToken, ...safe } = connection;

  if (!connection.providerSpecificData) {
    return safe;
  }
  if (typeof connection.providerSpecificData !== "object" || Array.isArray(connection.providerSpecificData)) {
    return { ...safe, providerSpecificData: {} };
  }

  const providerSpecificData = { ...connection.providerSpecificData };
  for (const field of SECRET_PSD_FIELDS) {
    delete providerSpecificData[field];
  }
  if (providerSpecificData.connectionProxyUrl) {
    providerSpecificData.connectionProxyUrl = maskProxyUrlPassword(
      providerSpecificData.connectionProxyUrl,
    );
  }
  return { ...safe, providerSpecificData };
}
