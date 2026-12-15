// ⚠️ AGENT/DEV: Bump this by +1 EVERY TIME you change the schema below
// (add/remove/alter a table, column, or index in TABLES). It drives the
// pre-change safety backup in migrate.js: when the stored version is lower,
// one lightweight DB backup is taken before applying schema changes. Forgetting
// to bump only skips that backup — it does NOT break the additive auto-sync.
export const SCHEMA_VERSION = 10;

export const PRAGMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
PRAGMA mmap_size = 30000000;
PRAGMA cache_size = -64000;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
`;

// Declarative current schema. Used by syncSchemaFromTables() to
// auto-add missing tables/columns/indexes after versioned migrations.
// For destructive changes (drop/rename/type-change), write a migration file.
export const TABLES = {
  _meta: {
    columns: {
      key: "TEXT PRIMARY KEY",
      value: "TEXT NOT NULL",
    },
  },
  settings: {
    columns: {
      id: "INTEGER PRIMARY KEY CHECK (id = 1)",
      data: "TEXT NOT NULL",
    },
  },
  providerConnections: {
    columns: {
      id: "TEXT PRIMARY KEY",
      provider: "TEXT NOT NULL",
      authType: "TEXT NOT NULL",
      name: "TEXT",
      email: "TEXT",
      priority: "INTEGER",
      isActive: "INTEGER DEFAULT 1",
      data: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_pc_provider ON providerConnections(provider)",
      "CREATE INDEX IF NOT EXISTS idx_pc_provider_active ON providerConnections(provider, isActive)",
      "CREATE INDEX IF NOT EXISTS idx_pc_priority ON providerConnections(provider, priority)",
    ],
  },
  providerNodes: {
    columns: {
      id: "TEXT PRIMARY KEY",
      type: "TEXT",
      name: "TEXT",
      data: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: ["CREATE INDEX IF NOT EXISTS idx_pn_type ON providerNodes(type)"],
  },
  proxyPools: {
    columns: {
      id: "TEXT PRIMARY KEY",
      isActive: "INTEGER DEFAULT 1",
      testStatus: "TEXT",
      data: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_pp_active ON proxyPools(isActive)",
      "CREATE INDEX IF NOT EXISTS idx_pp_status ON proxyPools(testStatus)",
    ],
  },
  apiKeys: {
    columns: {
      id: "TEXT PRIMARY KEY",
      key: "TEXT UNIQUE NOT NULL",
      name: "TEXT",
      machineId: "TEXT",
      isActive: "INTEGER DEFAULT 1",
      createdAt: "TEXT NOT NULL",
      // Per-key access control. Additive columns, picked up by
      // syncSchemaFromTables() on boot; existing rows read as unrestricted (0).
      accessRestricted: "INTEGER DEFAULT 0",
      accessAllow: "TEXT",
      // Per-key policy (P3-26): ISO expiry; NULL = never expires.
      expiresAt: "TEXT",
      // Encrypted key envelope (AES-256-GCM, PRO_CREDENTIAL_KEY):
      // makes a key copyable after create/regenerate without storing
      // plaintext. Canonical home; apiKeysRepo.ensureKeyEncColumn()
      // backfills it lazily on pro.31 databases.
      keyEnc: "TEXT",
      note: "TEXT",
      // Per-key usage limit (USD or tokens per reset period); null = none.
      limitType: "TEXT",
      limitValue: "REAL",
      limitReset: "TEXT",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_ak_key ON apiKeys(key)",
      // opt13 M-I7: DB-level uniqueness backing the app checks (name is
      // case-insensitive in the app, hence LOWER(name); key is already
      // UNIQUE as a column — this named index makes its violations
      // identifiable too). Indexes only, no table rebuild.
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_apiKeys_key_unique ON apiKeys(key)",
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_apiKeys_name_unique ON apiKeys(LOWER(name))",
    ],
  },
  combos: {
    columns: {
      id: "TEXT PRIMARY KEY",
      name: "TEXT UNIQUE NOT NULL",
      kind: "TEXT",
      models: "TEXT NOT NULL",
      // Combo-level prompt injection (issue #2): entry JSON
      // { mode, content, turns, position, enabled } or NULL. Fires for
      // every member, after the API key's prompt, before the variant's.
      prompt: "TEXT",
      // Combo context-window mode (rival-ref sweep 2026-11-19): how the
      // combo's advertised window is derived from its members.
      // "min" (default) = smallest member; "max" = largest member;
      // "custom" = the contextWindow value below. NULL/legacy = min.
      contextWindowMode: "TEXT",
      // Custom advertised context window (tokens) when mode is "custom".
      contextWindow: "INTEGER",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_combo_name ON combos(name)",
      // opt20 m1: DB-level uniqueness backing the app checks (name is
      // case-insensitive in the app, hence LOWER(name)) — same pattern
      // as opt13 for apiKeys. Indexes only, no table rebuild, so they
      // also cover tables created before the column UNIQUE existed.
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_combos_name_unique ON combos(name)",
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_combos_name_lower_unique ON combos(LOWER(name))",
    ],
  },
  kv: {
    columns: {
      scope: "TEXT NOT NULL",
      key: "TEXT NOT NULL",
      value: "TEXT NOT NULL",
    },
    primaryKey: "PRIMARY KEY (scope, key)",
    indexes: ["CREATE INDEX IF NOT EXISTS idx_kv_scope ON kv(scope)"],
  },
  usageHistory: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      timestamp: "TEXT NOT NULL",
      provider: "TEXT",
      model: "TEXT",
      connectionId: "TEXT",
      apiKey: "TEXT",
      endpoint: "TEXT",
      promptTokens: "INTEGER DEFAULT 0",
      completionTokens: "INTEGER DEFAULT 0",
      cost: "REAL DEFAULT 0",
      status: "TEXT",
      tokens: "TEXT",
      meta: "TEXT",
      // Per-request id for usage dedup (P1-16): without it, two genuinely
      // identical requests in the same millisecond collapse to one row.
      requestId: "TEXT",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_uh_ts ON usageHistory(timestamp DESC)",
      "CREATE INDEX IF NOT EXISTS idx_uh_apikey_ts ON usageHistory(apiKey, timestamp DESC)",
      "CREATE INDEX IF NOT EXISTS idx_uh_requestid ON usageHistory(requestId)",
      "CREATE INDEX IF NOT EXISTS idx_uh_provider ON usageHistory(provider)",
      "CREATE INDEX IF NOT EXISTS idx_uh_model ON usageHistory(model)",
      "CREATE INDEX IF NOT EXISTS idx_uh_conn ON usageHistory(connectionId)",
      "CREATE INDEX IF NOT EXISTS idx_uh_key_ts ON usageHistory(apiKey, timestamp)",
    ],
  },
  usageDaily: {
    columns: {
      dateKey: "TEXT PRIMARY KEY",
      data: "TEXT NOT NULL",
    },
  },
  requestDetails: {
    columns: {
      id: "TEXT PRIMARY KEY",
      timestamp: "TEXT NOT NULL",
      provider: "TEXT",
      model: "TEXT",
      connectionId: "TEXT",
      status: "TEXT",
      data: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_rd_ts ON requestDetails(timestamp DESC)",
      "CREATE INDEX IF NOT EXISTS idx_rd_provider ON requestDetails(provider)",
      "CREATE INDEX IF NOT EXISTS idx_rd_model ON requestDetails(model)",
      "CREATE INDEX IF NOT EXISTS idx_rd_conn ON requestDetails(connectionId)",
    ],
  },
  responseCache: {
    columns: {
      key: "TEXT PRIMARY KEY",
      response: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      expiresAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_rc_exp ON responseCache(expiresAt)",
    ],
  },
  // R2 trust inbox: persistent events (quota pressure, failed requests,
  // security). Additive only; existing tables untouched. `read` = 0/1.
  trustEvents: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      kind: "TEXT NOT NULL",
      level: "TEXT NOT NULL",
      subject: "TEXT",
      title: "TEXT NOT NULL",
      detail: "TEXT",
      createdAt: "TEXT NOT NULL",
      read: "INTEGER DEFAULT 0",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_te_created ON trustEvents(createdAt DESC)",
      "CREATE INDEX IF NOT EXISTS idx_te_unread ON trustEvents(read, createdAt DESC)",
    ],
  },
  // R3 security audit log: append-only sign-in/security events.
  securityLog: {
    columns: {
      id: "INTEGER PRIMARY KEY AUTOINCREMENT",
      event: "TEXT NOT NULL",
      ip: "TEXT",
      userAgent: "TEXT",
      detail: "TEXT",
      breach: "INTEGER DEFAULT 0",
      createdAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_sl_created ON securityLog(createdAt DESC)",
      "CREATE INDEX IF NOT EXISTS idx_sl_ip ON securityLog(ip, createdAt DESC)",
    ],
  },
  // Audit item 6f: dashboard login lockout, persisted in the DB so a
  // process restart does not clear it. One row per client IP.
  loginLockouts: {
    columns: {
      ip: "TEXT PRIMARY KEY",
      fails: "INTEGER DEFAULT 0",
      lockUntil: "INTEGER DEFAULT 0",
      lockLevel: "INTEGER DEFAULT 0",
      lastFailAt: "INTEGER DEFAULT 0",
    },
  },
  // R14 eval runner: saved golden sets + runs (results as JSON).
  evalSets: {
    columns: {
      id: "TEXT PRIMARY KEY",
      name: "TEXT NOT NULL",
      model: "TEXT",
      prompts: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      updatedAt: "TEXT NOT NULL",
    },
  },
  evalRuns: {
    columns: {
      id: "TEXT PRIMARY KEY",
      setId: "TEXT NOT NULL",
      model: "TEXT NOT NULL",
      results: "TEXT NOT NULL",
      passRate: "REAL",
      createdAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_er_set ON evalRuns(setId, createdAt DESC)",
    ],
  },
  // R13 semantic cache: prompt text + response, scoped per API key + model.
  // Never shared across keys; opt-in only (see settings.responseCache.semantic).
  semanticCache: {
    columns: {
      key: "TEXT PRIMARY KEY",
      scopeKey: "TEXT NOT NULL",
      model: "TEXT NOT NULL",
      prompt: "TEXT NOT NULL",
      response: "TEXT NOT NULL",
      createdAt: "TEXT NOT NULL",
      expiresAt: "TEXT NOT NULL",
    },
    indexes: [
      "CREATE INDEX IF NOT EXISTS idx_sc_scope ON semanticCache(scopeKey, model)",
    ],
  },
};

export function buildCreateTableSql(name, def) {
  const cols = Object.entries(def.columns).map(([k, v]) => `${k} ${v}`);
  if (def.primaryKey) cols.push(def.primaryKey);
  return `CREATE TABLE IF NOT EXISTS ${name} (${cols.join(", ")})`;
}
