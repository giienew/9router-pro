import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;

async function setupDb() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-model-routing-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();

  const { createProviderNode, createProviderConnection, setModelAlias } = await import("@/models/index.js");
  const { getModelInfo } = await import("@/sse/services/model.js");

  return {
    createProviderNode,
    createProviderConnection,
    setModelAlias,
    getModelInfo,
    cleanup() {
      fs.rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

describe("model routing", () => {
  let cleanup = () => {};

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    cleanup();
    cleanup = () => {};
    if (originalDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = originalDataDir;
  });

  it("keeps built-in provider aliases ahead of compatible node prefixes", async () => {
    const ctx = await setupDb();
    cleanup = ctx.cleanup;

    await ctx.createProviderNode({
      id: "openai-compatible-chat-test",
      type: "openai-compatible",
      name: "Compatible CF Collision",
      prefix: "cf",
      apiType: "chat",
      baseUrl: "https://compatible.test/v1",
    });

    await expect(ctx.getModelInfo("cf/@cf/black-forest-labs/flux-2-klein-9b"))
      .resolves.toEqual({
        provider: "cloudflare-ai",
        model: "@cf/black-forest-labs/flux-2-klein-9b",
      });
  });

  it("still routes non-reserved compatible node prefixes", async () => {
    const ctx = await setupDb();
    cleanup = ctx.cleanup;

    await ctx.createProviderNode({
      id: "openai-compatible-chat-test",
      type: "openai-compatible",
      name: "Compatible OCT",
      prefix: "oct",
      apiType: "chat",
      baseUrl: "https://compatible.test/v1",
    });

    await expect(ctx.getModelInfo("oct/gpt-image-1"))
      .resolves.toEqual({
        provider: "openai-compatible-chat-test",
        model: "gpt-image-1",
      });
  });

  it("A1: routes a reserved prefix to the node when only the node holds credentials", async () => {
    const ctx = await setupDb();
    cleanup = ctx.cleanup;

    // tokenharbor/<model> as /v1/models advertises it: the connections
    // live under the node id, none under the built-in id.
    await ctx.createProviderNode({
      id: "openai-compatible-chat-th",
      type: "openai-compatible",
      name: "TokenHarbor node",
      prefix: "tokenharbor",
      apiType: "chat",
      baseUrl: "https://tokenharbor.ai/v1",
    });
    await ctx.createProviderConnection({
      provider: "openai-compatible-chat-th",
      authType: "apikey",
      name: "th-1",
      apiKey: "th-key-1",
    });

    await expect(ctx.getModelInfo("tokenharbor/deepseek-v4.1-flash:free"))
      .resolves.toEqual({
        provider: "openai-compatible-chat-th",
        model: "deepseek-v4.1-flash:free",
      });
  });

  it("A1: keeps built-in priority when the built-in provider holds credentials", async () => {
    const ctx = await setupDb();
    cleanup = ctx.cleanup;

    await ctx.createProviderNode({
      id: "openai-compatible-chat-dahl",
      type: "openai-compatible",
      name: "Dahl node",
      prefix: "dahl",
      apiType: "chat",
      baseUrl: "https://inference.dahl.global/v1",
    });
    await ctx.createProviderConnection({
      provider: "openai-compatible-chat-dahl",
      authType: "apikey",
      name: "dahl-node-1",
      apiKey: "dahl-node-key",
    });
    await ctx.createProviderConnection({
      provider: "dahl",
      authType: "apikey",
      name: "dahl-1",
      apiKey: "dahl-key",
    });

    await expect(ctx.getModelInfo("dahl/zai-org/GLM-5.3-Flash"))
      .resolves.toEqual({
        provider: "dahl",
        model: "zai-org/GLM-5.3-Flash",
      });
  });

  it("A1: keeps built-in priority when the node holds credentials too", async () => {
    const ctx = await setupDb();
    cleanup = ctx.cleanup;

    await ctx.createProviderNode({
      id: "openai-compatible-chat-cf2",
      type: "openai-compatible",
      name: "Compatible CF 2",
      prefix: "cf",
      apiType: "chat",
      baseUrl: "https://compatible.test/v1",
    });
    await ctx.createProviderConnection({
      provider: "openai-compatible-chat-cf2",
      authType: "apikey",
      name: "cf-node-1",
      apiKey: "cf-node-key",
    });
    await ctx.createProviderConnection({
      provider: "cloudflare-ai",
      authType: "apikey",
      name: "cf-1",
      apiKey: "cf-key",
    });

    await expect(ctx.getModelInfo("cf/@cf/black-forest-labs/flux-2-klein-9b"))
      .resolves.toEqual({
        provider: "cloudflare-ai",
        model: "@cf/black-forest-labs/flux-2-klein-9b",
      });
  });

  it("alias pointing at a reserved-prefix node resolves to the node", async () => {
    const ctx = await setupDb();
    cleanup = ctx.cleanup;

    await ctx.createProviderNode({
      id: "openai-compatible-chat-th",
      type: "openai-compatible",
      name: "TokenHarbor node",
      prefix: "tokenharbor",
      apiType: "chat",
      baseUrl: "https://tokenharbor.ai/v1",
    });
    await ctx.createProviderConnection({
      provider: "openai-compatible-chat-th",
      authType: "apikey",
      name: "th-1",
      apiKey: "th-key-1",
    });
    await ctx.setModelAlias("myth", "tokenharbor/deepseek-v4.1-flash:free");

    await expect(ctx.getModelInfo("myth"))
      .resolves.toEqual({
        provider: "openai-compatible-chat-th",
        model: "deepseek-v4.1-flash:free",
      });
  });

  it("B5: flags a bare alias whose provider holds no credentials", async () => {
    const ctx = await setupDb();
    cleanup = ctx.cleanup;

    await ctx.setModelAlias("dead-alias", "openai/gpt-4o");

    await expect(ctx.getModelInfo("dead-alias"))
      .resolves.toEqual({
        provider: "openai",
        model: "gpt-4o",
        noCredentials: true,
      });
  });

  it("B5: does not flag a bare alias to a no-auth provider", async () => {
    const ctx = await setupDb();
    cleanup = ctx.cleanup;

    await ctx.setModelAlias("free-alias", "opencode/some-model");

    await expect(ctx.getModelInfo("free-alias"))
      .resolves.toEqual({
        provider: "opencode",
        model: "some-model",
      });
  });
});
