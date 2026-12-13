import { describe, expect, it } from "vitest";
import { toProviderConnectionResponse, maskProxyUrlPassword } from "@/lib/providerConnectionResponse";

describe("provider connection response secrets", () => {
  it("strips secret psd fields for any provider and masks proxy password", () => {
    const out = toProviderConnectionResponse({
      id: "1", provider: "github", apiKey: "k", accessToken: "t",
      providerSpecificData: {
        copilotToken: "c", mimoPassToken: "m", clientSecret: "s",
        apiKey: "k2", token: "t2", sessionToken: "st",
        connectionProxyUrl: "http://user:pass@proxy.example:8080",
        nodeName: "keep-me",
      },
    });
    expect(out.apiKey).toBeUndefined();
    expect(out.accessToken).toBeUndefined();
    const psd = out.providerSpecificData;
    for (const f of ["copilotToken", "mimoPassToken", "clientSecret", "apiKey", "token", "sessionToken"]) {
      expect(psd[f]).toBeUndefined();
    }
    expect(psd.nodeName).toBe("keep-me");
    expect(psd.connectionProxyUrl).not.toContain("pass");
    expect(psd.connectionProxyUrl).toContain("proxy.example");
  });

  it("maskProxyUrlPassword handles socks and plain urls", () => {
    expect(maskProxyUrlPassword("socks5://u:p@h:1080")).not.toContain(":p@");
    expect(maskProxyUrlPassword("http://h:8080")).toBe("http://h:8080");
    expect(maskProxyUrlPassword("")).toBe("");
  });
});
