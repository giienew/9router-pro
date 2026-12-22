import { NextResponse } from "next/server";
import { createProviderNode, getProviderNodes } from "@/models";
import { OPENAI_COMPATIBLE_PREFIX, ANTHROPIC_COMPATIBLE_PREFIX, CUSTOM_EMBEDDING_PREFIX } from "@/shared/constants/providers";
import { generateId } from "@/shared/utils";
import { findDuplicateBaseUrl } from "@/lib/providerBaseUrlDedupe";

export const dynamic = "force-dynamic";

const OPENAI_COMPATIBLE_DEFAULTS = {
  baseUrl: "https://api.openai.com/v1",
};

const ANTHROPIC_COMPATIBLE_DEFAULTS = {
  baseUrl: "https://api.anthropic.com/v1",
};

const CUSTOM_EMBEDDING_DEFAULTS = {
  baseUrl: "https://api.openai.com/v1",
};

// GET /api/provider-nodes - List all provider nodes
export async function GET() {
  try {
    const nodes = await getProviderNodes();
    return NextResponse.json({ nodes });
  } catch (error) {
    console.log("Error fetching provider nodes:", error);
    return NextResponse.json({ error: "Failed to fetch provider nodes" }, { status: 500 });
  }
}

// POST /api/provider-nodes - Create provider node
export async function POST(request) {
  try {
    const body = await request.json();
    const { name, prefix, apiType, baseUrl, type } = body;

    if (!name?.trim()) {
      return NextResponse.json({ error: "Name is required" }, { status: 400 });
    }

    if (!prefix?.trim()) {
      return NextResponse.json({ error: "Prefix is required" }, { status: 400 });
    }

    const existingNodes = await getProviderNodes().catch(() => []);

    // Determine type
    const nodeType = type || "openai-compatible";

    // 9Router Pro: no double providers. Adding a base URL that already
    // exists — custom node or built-in — attaches to the existing
    // provider instead: the client is redirected to its detail page to
    // add/manage the API key there. Checked before the name rule so a
    // duplicate base always lands on the existing provider.
    const candidateBaseUrl = baseUrl?.trim() || (
      nodeType === "anthropic-compatible" ? ANTHROPIC_COMPATIBLE_DEFAULTS.baseUrl
        : nodeType === "custom-embedding" ? CUSTOM_EMBEDDING_DEFAULTS.baseUrl
          : OPENAI_COMPATIBLE_DEFAULTS.baseUrl
    );
    const duplicate = findDuplicateBaseUrl(candidateBaseUrl, { nodes: existingNodes });
    if (duplicate) {
      const existingNode = duplicate.source === "custom"
        ? existingNodes.find((n) => n.id === duplicate.providerId) || null
        : null;
      const redirectTo = existingNode?.type === "custom-embedding"
        ? `/dashboard/media-providers/embedding/${duplicate.providerId}`
        : `/dashboard/providers/${duplicate.providerId}`;
      return NextResponse.json({
        existing: true,
        code: "PROVIDER_BASE_URL_DUPLICATE",
        existingProvider: duplicate.name,
        existingProviderId: duplicate.providerId,
        source: duplicate.source,
        redirectTo,
        node: existingNode,
        message: `Provider "${duplicate.name}" sudah ada — langsung dipasang ke provider yang sudah ada.`,
      });
    }

    // Custom-provider names must be unique (case-insensitive, like API keys):
    // ids are generated, so no id clash, but two identically-named cards in
    // "Provider Custom" are a display confusion. Routing (by id) is unaffected.
    if (existingNodes.some((n) => (n.name || "").trim().toLowerCase() === name.trim().toLowerCase())) {
      return NextResponse.json({ error: "Provider name already exists" }, { status: 400 });
    }

    if (nodeType === "openai-compatible") {
      if (!apiType || !["chat", "responses"].includes(apiType)) {
        return NextResponse.json({ error: "Invalid OpenAI compatible API type" }, { status: 400 });
      }

      const node = await createProviderNode({
        id: `${OPENAI_COMPATIBLE_PREFIX}${apiType}-${generateId()}`,
        type: "openai-compatible",
        prefix: prefix.trim(),
        apiType,
        baseUrl: (baseUrl || OPENAI_COMPATIBLE_DEFAULTS.baseUrl).trim(),
        name: name.trim(),
      });
      return NextResponse.json({ node }, { status: 201 });
    }

    if (nodeType === "custom-embedding") {
      // Strip trailing slash and /embeddings if user pasted full endpoint
      let sanitizedBaseUrl = (baseUrl || CUSTOM_EMBEDDING_DEFAULTS.baseUrl).trim().replace(/\/$/, "");
      if (sanitizedBaseUrl.endsWith("/embeddings")) {
        sanitizedBaseUrl = sanitizedBaseUrl.slice(0, -"/embeddings".length);
      }

      const node = await createProviderNode({
        id: `${CUSTOM_EMBEDDING_PREFIX}${generateId()}`,
        type: "custom-embedding",
        prefix: prefix.trim(),
        baseUrl: sanitizedBaseUrl,
        name: name.trim(),
      });
      return NextResponse.json({ node }, { status: 201 });
    }

    if (nodeType === "anthropic-compatible") {
      // Sanitize Base URL: remove trailing slash, and remove trailing /messages if user added it
      // This prevents double-appending /messages at runtime
      let sanitizedBaseUrl = (baseUrl || ANTHROPIC_COMPATIBLE_DEFAULTS.baseUrl).trim().replace(/\/$/, "");
      if (sanitizedBaseUrl.endsWith("/messages")) {
        sanitizedBaseUrl = sanitizedBaseUrl.slice(0, -9); // remove /messages
      }

      const node = await createProviderNode({
        id: `${ANTHROPIC_COMPATIBLE_PREFIX}${generateId()}`,
        type: "anthropic-compatible",
        prefix: prefix.trim(),
        baseUrl: sanitizedBaseUrl,
        name: name.trim(),
      });
      return NextResponse.json({ node }, { status: 201 });
    }

    return NextResponse.json({ error: "Invalid provider node type" }, { status: 400 });
  } catch (error) {
    console.log("Error creating provider node:", error);
    return NextResponse.json({ error: "Failed to create provider node" }, { status: 500 });
  }
}
