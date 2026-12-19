// Prompt Injection audit fixes: API validation/error surfacing and the
// dashboard wiring behind them. Dummy strings only — no real prompts.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

vi.mock("@/shared/constants/builtinPromptTemplates", () => ({
  BUILTIN_PROMPT_TEMPLATES: [
    { id: "builtin-chat", name: "Builtin chat", mode: "chat", turns: [{ role: "user", content: "dummy-a" }] },
  ],
}));

vi.mock("@/lib/localDb", () => ({
  getInjectModelPrompts: vi.fn(async () => ({})),
  getInjectUserPrompts: vi.fn(async () => ({})),
  getInjectGlobal: vi.fn(async () => null),
  getInjectKeyModelPrompts: vi.fn(async () => ({})),
  setInjectModelPrompt: vi.fn(async () => null),
  setInjectUserPrompt: vi.fn(async () => ({ mode: "single" })),
  setInjectGlobal: vi.fn(async () => null),
  setInjectKeyModelPrompt: vi.fn(async () => ({ mode: "single" })),
  deleteInjectModelPrompt: vi.fn(async () => false),
  deleteInjectUserPrompt: vi.fn(async () => false),
  deleteInjectKeyModelPrompt: vi.fn(async () => false),
  getInjectVariants: vi.fn(async () => ({})),
  setInjectVariant: vi.fn(async (name, v) => ({ name, ...v })),
  deleteInjectVariant: vi.fn(async () => false),
  migrateModelPromptsToVariants: vi.fn(async () => {}),
  getModelAliases: vi.fn(async () => ({})),
  isReservedVariantName: vi.fn((n) => n === "global" || n === "user"),
  getPromptTemplates: vi.fn(async () => []),
  upsertPromptTemplate: vi.fn(async (t) => ({ id: "tpl-1", ...t })),
  deletePromptTemplate: vi.fn(async () => false),
}));

vi.mock("@/lib/db/repos/combosRepo.js", () => ({
  getComboByName: vi.fn(async () => null),
}));
vi.mock("@/lib/db/repos/promptInjectRepo.js", () => ({
  selectPromptInjections: vi.fn(() => []),
}));
vi.mock("@/lib/db/repos/nodesRepo.js", () => ({
  getProviderNodes: vi.fn(async () => []),
  resolveRoutableBacking: vi.fn((m) => m),
}));

import { GET, PUT, DELETE } from "@/app/api/prompt-injection/route.js";
import {
  setInjectKeyModelPrompt, setInjectVariant, deleteInjectUserPrompt, getPromptTemplates,
} from "@/lib/localDb";
import { getComboByName } from "@/lib/db/repos/combosRepo.js";

const put = (body) => PUT(new Request("http://localhost/api/prompt-injection", {
  method: "PUT",
  headers: { "Content-Type": "application/json" },
  body: typeof body === "string" ? body : JSON.stringify(body),
}));
const del = (qs) => DELETE(new Request(`http://localhost/api/prompt-injection?${qs}`, { method: "DELETE" }));

beforeEach(() => {
  vi.clearAllMocks();
  getComboByName.mockResolvedValue(null);
  getPromptTemplates.mockResolvedValue([]);
});

describe("PUT /api/prompt-injection validation", () => {
  it("rejects non-object bodies with 400, not 500", async () => {
    expect((await put('"hello"')).status).toBe(400);
    expect((await put("[1,2]")).status).toBe(400);
    expect((await put("not json")).status).toBe(400);
    expect((await put({ global: "x" })).status).toBe(400);
    expect((await put({ template: [] })).status).toBe(400);
    expect((await put({ variant: [] })).status).toBe(400);
  });

  it("trims key/model coordinates and rejects whitespace-only targets", async () => {
    expect((await put({ keyId: "   ", mode: "single", content: "dummy" })).status).toBe(400);
    const res = await put({ keyId: " key-1 ", model: " prov/model ", mode: "single", content: "dummy" });
    expect(res.status).toBe(200);
    expect(setInjectKeyModelPrompt).toHaveBeenCalledWith("key-1", "prov/model", expect.anything());
    expect(await res.json()).toMatchObject({ keyId: "key-1", model: "prov/model" });
  });

  it("trims a variant backing before combo lookup and save", async () => {
    getComboByName.mockImplementation(async (n) => (n === "mycombo" ? { name: "mycombo" } : null));
    const res = await put({ variant: { name: " v1 ", model: " mycombo ", mode: "single", content: "dummy" } });
    expect(res.status).toBe(200);
    expect(getComboByName).toHaveBeenCalledWith("mycombo");
    expect(setInjectVariant).toHaveBeenCalledWith("v1", expect.objectContaining({ name: "v1", model: "mycombo" }));
  });

  it("does not fail open when a collision lookup throws", async () => {
    getComboByName.mockRejectedValue(new Error("db down"));
    const res = await put({ variant: { name: "v1", model: "prov/model", mode: "single", content: "dummy" } });
    expect(res.status).toBe(500);
    expect(setInjectVariant).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/prompt-injection", () => {
  it("returns 404 when nothing was deleted", async () => {
    const res = await del("keyId=missing");
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ deleted: false });
  });

  it("rejects ambiguous coordinate mixes", async () => {
    expect((await del("templateId=t1&variant=v1")).status).toBe(400);
    expect((await del("variant=v1&keyId=k1")).status).toBe(400);
  });

  it("trims the coordinate before deleting", async () => {
    deleteInjectUserPrompt.mockResolvedValue(true);
    const res = await del("keyId=%20key-1%20");
    expect(res.status).toBe(200);
    expect(deleteInjectUserPrompt).toHaveBeenCalledWith("key-1");
  });
});

describe("GET template dedupe", () => {
  const get = () => GET(new Request("http://localhost/api/prompt-injection"));

  it("a stored chat template does not hide a different chat built-in", async () => {
    getPromptTemplates.mockResolvedValue([
      { id: "tpl-9", name: "Mine", mode: "chat", turns: [{ role: "user", content: "dummy-b" }] },
    ]);
    const data = await (await get()).json();
    expect(data.templates.map((t) => t.id)).toEqual(["builtin-chat", "tpl-9"]);
  });

  it("an identical stored copy still hides its built-in twin", async () => {
    getPromptTemplates.mockResolvedValue([
      { id: "tpl-9", name: "Copy", mode: "chat", turns: [{ role: "user", content: "dummy-a" }] },
    ]);
    const data = await (await get()).json();
    expect(data.templates.map((t) => t.id)).toEqual(["tpl-9"]);
  });
});

describe("dashboard wiring (source guards)", () => {
  // Resolve from this file (tests/unit/) so the guards hold from any cwd.
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const client = readFileSync(
    resolve(repoRoot, "src/app/(dashboard)/dashboard/prompt-injection/PromptInjectionClient.js"),
    "utf8"
  );
  const extras = readFileSync(
    resolve(repoRoot, "src/app/(dashboard)/dashboard/prompt-injection/InjectExtras.js"),
    "utf8"
  );

  it("imports slugVariant for legacy import (was a ReferenceError)", () => {
    expect(client).toContain('import { slugVariant, suggestVariantName }');
  });

  it("keeps the template carousel with arrows and dots", () => {
    expect(client).toContain("function TemplateCarousel");
    expect(client).toContain("snap-x");
    expect(client).toContain("Previous templates");
    expect(client).not.toContain("function TemplateGrid");
  });

  it("import never sends an all-blank chat entry (would delete live data)", () => {
    expect(client).toContain("t.content.trim().length > 0");
  });

  it("tester reuses page keys/datalist instead of refetching", () => {
    expect(extras).not.toContain('fetch("/api/keys")');
    expect(extras).not.toContain('fetch("/api/models"');
    expect(extras).not.toContain("inject-tester-models");
    expect(extras).toContain('list="pi-model-names"');
  });

  it("edit form stays bound to the source entry across scope switches", () => {
    expect(client).toContain("const boundToSource = lockSource;");
  });
});
