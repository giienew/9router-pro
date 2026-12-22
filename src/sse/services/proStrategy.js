// Pro strategy (9Router Pro signature pattern, owner definition):
// whichever provider last returned 200 keeps serving — sticky healthy.
// The moment it errors, the combo failover (handleComboChat) moves
// straight to the next member until one returns 200 again, and that
// member becomes the new sticky. No rotation away from a working
// provider, no extra LLM call like smart/fusion.
//
// Order per request: sticky member first (even if its fleet now looks
// locked — one failed attempt re-pins via failover), then the rest by
// live healthy capacity, dead members last in configured order. With
// no sticky yet (fresh start), capacity order picks the first try.
import { capacityScores } from "./capacityOrder.js";

// Last-200 member per combo. Single-process assumption, same as combo
// rotation/breaker state.
const stickyByCombo = new Map();

export function recordProSuccess(comboName, member) {
  if (comboName && member) stickyByCombo.set(comboName, member);
}

export function resetProRotation(comboName) {
  if (comboName) stickyByCombo.delete(comboName);
  else stickyByCombo.clear();
}

/**
 * @param {string[]} models - combo members in configured order
 * @param {object[]} connections - flattened provider connections
 * @param {object} [opts]
 * @param {string} [opts.comboName] - sticky state key
 * @param {function} [opts.resolveBacking] - variant backing resolver
 * @param {number} [opts.now] - ms epoch (test seam)
 * @returns {string[]} attempt order for this request
 */
export function orderModelsPro(models, connections = [], { comboName = "", resolveBacking = null, now = Date.now() } = {}) {
  if (!Array.isArray(models) || models.length <= 1) return models;
  const scored = capacityScores(models, connections, { resolveBacking, now });
  const healthy = scored.filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.i - b.i);
  const dead = scored.filter((x) => x.s <= 0);
  const rest = [...healthy, ...dead].map((x) => x.m);
  const sticky = stickyByCombo.get(comboName);
  if (sticky && models.includes(sticky)) {
    return [sticky, ...rest.filter((m) => m !== sticky)];
  }
  return rest.length ? rest : models;
}
