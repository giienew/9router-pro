import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getSettings } from "@/lib/localDb";
import { buildSamlAuthorizeUrl, getSamlBaseUrl, isSamlConfigured } from "@/lib/auth/saml.js";
import { shouldSetSecureCookie } from "@/lib/auth/secureCookie";

export async function GET(request) {
  let origin;
  try {
    const settings = await getSettings();
    origin = getSamlBaseUrl(request, settings);
    if (!isSamlConfigured(settings)) {
      return NextResponse.redirect(new URL("/login?error=saml_not_configured", origin));
    }

    const { authorizeUrl, requestId } = await buildSamlAuthorizeUrl(request, settings);

    const cookieStore = await cookies();
    cookieStore.set("saml_state", requestId, {
      httpOnly: true,
      secure: shouldSetSecureCookie(request),
      sameSite: "lax",
      path: "/",
      maxAge: 10 * 60,
    });

    return NextResponse.redirect(authorizeUrl);
  } catch (error) {
    // Raw messages can carry IdP/config internals into browser history
    // and logs via the redirect URL; log server-side, send a stable code.
    console.error("[auth:saml-start]", error);
    return NextResponse.redirect(
      new URL("/login?error=saml_start_failed", origin || new URL(request.url).origin)
    );
  }
}
