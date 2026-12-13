import { describe, expect, it, vi } from "vitest";
import { handleComboChat } from "../../open-sse/services/combo.js";

describe("combo credit fallback", () => {
  // All 400s advance to the next member: credit-400s via account fallback,
  // generic 400s via request-scoped rotation (5cdcddf5: a request-scoped 4xx
  // advances past the member instead of ending the combo — another member
  // may accept the request, e.g. with a bigger context window). The two
  // paths differ in account cooldown, not in whether the combo continues.
  it.each([
    ["You have insufficient credits to make this request.", true],
    ["Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.", true],
    ["Bad request", true],
  ])("routes a 400 response correctly: %s", async (message, shouldContinue) => {
    const body = { messages: [{ role: "user", content: "Hello" }] };
    const models = ["cmc/deepseek/deepseek-v4-pro", "mistral/mistral-medium-latest"];
    const failure = Response.json({ error: { message } }, { status: 400 });
    const success = Response.json({ choices: [{ message: { content: "Hello" } }] });
    const handleSingleModel = vi.fn()
      .mockResolvedValueOnce(failure)
      .mockResolvedValueOnce(success);

    const response = await handleComboChat({
      body, models, handleSingleModel,
      log: { info: vi.fn(), warn: vi.fn() },
      comboName: "credit-fallback", comboStrategy: "fallback",
    });

    expect(response).toBe(shouldContinue ? success : failure);
    // Non-streaming members with a fallback left now get an attempt-budget
    // AbortSignal (COMBO_ATTEMPT_TIMEOUT_MS); the last member gets null.
    expect(handleSingleModel.mock.calls).toEqual(
      (shouldContinue ? models : models.slice(0, 1)).map((model, i, arr) => [
        body, model, i < arr.length - 1 ? expect.any(AbortSignal) : null,
      ])
    );
  });
});
