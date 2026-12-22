// Key/connection routing strategies (9Router Pro): one shared list for
// every surface that picks how keys of a provider are chosen — the
// provider Connections header, the media-provider ConnectionsCard and
// Profile → Routing Strategy. All render as the same themed custom
// dropdown as the Combos strategy selector. Values are the
// fallbackStrategy strings honored by src/sse/services/auth.js
// (provider override wins over the global setting). Order matches the
// Combos strategy dropdown: 9Router Pro sits last in every list.
export const KEY_ROUTING_STRATEGIES = [
  {
    value: "balanced",
    label: "Balanced — healthiest accounts first",
    desc: "Healthiest accounts first, rested longest — optimal from a few accounts to tens of thousands",
  },
  {
    value: "round-robin",
    label: "Round Robin — rotate",
    desc: "Cycle through accounts to distribute load",
  },
  {
    value: "fill-first",
    label: "Fill First — priority order",
    desc: "Use accounts in priority order until one fails",
  },
  {
    value: "sticky-random",
    label: "Sticky Random — stick until fail",
    desc: "Stick to one working account until it fails, then pick another at random",
  },
  {
    value: "least-busy",
    label: "Least Busy — fewest live requests",
    desc: "Send each request to the account with the fewest live requests — spreads agent load across farmed keys",
  },
  {
    value: "pro",
    label: "9Router Pro - Sticky Last Active Instant Failover",
    desc: "The key that last returned 200 keeps serving; on error it moves to the next key until one returns 200",
  },
];

// Per-provider override list: empty value clears the override and the
// provider follows the global Profile strategy again.
export const PROVIDER_STRATEGY_OPTIONS = [
  { value: "", label: "Default — follow global strategy" },
  ...KEY_ROUTING_STRATEGIES,
];
