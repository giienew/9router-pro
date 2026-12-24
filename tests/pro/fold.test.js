// Fold digest (unbloat-inspired, opt-in per key)
import assert from "node:assert";
import { foldText, FOLD_MIN_CHARS } from "../../open-sse/rtk/fold.js";
import { compressMessages } from "../../open-sse/rtk/index.js";

const big = Array.from({ length: 600 }, (_, i) => (i === 300 ? "ERROR boom" : `log ${i} ${"x".repeat(30)}`)).join("\n");
describe("fold", () => {
  it("small text untouched", () => assert.equal(foldText("hi"), null));
  it("digest deterministic, keeps anchor + head/tail, much smaller", () => {
    const a = foldText(big), b = foldText(big);
    assert.equal(a, b);
    assert.ok(a.includes("301|ERROR boom"));
    assert.ok(a.length < big.length / 4);
    assert.ok(big.length > FOLD_MIN_CHARS);
  });
  it("compressMessages folds only when opt-in; Read exempt", () => {
    const mk = (name) => ({ messages: [
      { role: "assistant", tool_calls: [{ id: "1", function: { name } }] },
      { role: "tool", tool_call_id: "1", content: big },
    ] });
    const off = mk("bash"); compressMessages(off, true);
    assert.equal(off.messages[1].content, big);
    const on = mk("bash"); const st = compressMessages(on, true, { fold: true });
    assert.equal(st.hits[0].filter, "fold");
    const read = mk("read"); compressMessages(read, true, { fold: true });
    assert.equal(read.messages[1].content, big);
  });
});
