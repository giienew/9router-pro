import { NextResponse } from "next/server";
import { testProxyUrl } from "@/lib/network/proxyTest";

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
  }
  // Only http(s) test targets: anything else is a typo (or a probe of a
  // non-HTTP scheme through the proxy) and undici would fail obscurely.
  if (body?.testUrl) {
    let protocol = "";
    try { protocol = new URL(String(body.testUrl)).protocol; } catch {}
    if (protocol !== "http:" && protocol !== "https:") {
      return NextResponse.json({ ok: false, error: "testUrl must be a valid http(s) URL" }, { status: 400 });
    }
  }
  try {
    const result = await testProxyUrl({
      proxyUrl: body?.proxyUrl,
      testUrl: body?.testUrl,
      timeoutMs: body?.timeoutMs,
    });

    if (result?.ok) {
      return NextResponse.json(result);
    }

    const status = typeof result?.status === "number" ? result.status : 500;
    // Upstream HTTP failures carry statusText but no error field — surface
    // it instead of a bare "Proxy test failed". The invalid-proxy detail
    // from the URL parser can echo proxy credentials, so drop it.
    let error = result?.error || "Proxy test failed";
    if (error.startsWith("Invalid proxy URL")) error = "Invalid proxy URL";
    else if (!result?.error && result?.statusText) error = `Proxy test failed: HTTP ${status} ${result.statusText}`;
    return NextResponse.json({ ok: false, error }, { status });
  } catch (err) {
    const message = err?.name === "AbortError" ? "Proxy test timed out" : (err?.message || String(err));
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
