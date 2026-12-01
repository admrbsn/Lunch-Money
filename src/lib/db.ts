// Small helpers over D1. Settings are JSON values keyed by name.

export async function getSettings(db: D1Database): Promise<Record<string, unknown>> {
  const { results } = await db.prepare("SELECT key, value FROM settings").all<{ key: string; value: string }>();
  const out: Record<string, unknown> = {};
  for (const row of results) {
    try {
      out[row.key] = JSON.parse(row.value);
    } catch {
      out[row.key] = row.value;
    }
  }
  return out;
}

/** Writes a setting and records the change, so we can see what changed before results changed. */
export async function setSetting(db: D1Database, key: string, value: unknown, reason: string): Promise<void> {
  const next = JSON.stringify(value);
  const prev = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
  if (prev?.value === next) return;
  await db.batch([
    db
      .prepare(
        "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, datetime('now')) " +
          "ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = datetime('now')",
      )
      .bind(key, next),
    db
      .prepare("INSERT INTO config_history (key, old_value, new_value, reason) VALUES (?, ?, ?, ?)")
      .bind(key, prev?.value ?? null, next, reason),
  ]);
}

/** Writes a status value (heartbeat, peak equity). Not a settings change, so no history row. */
export async function setStatus(db: D1Database, key: string, value: unknown): Promise<void> {
  await db
    .prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, datetime('now')) " +
        "ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = datetime('now')",
    )
    .bind(key, JSON.stringify(value))
    .run();
}

export async function logEvent(
  db: D1Database,
  level: "info" | "warn" | "error",
  kind: string,
  detail?: unknown,
): Promise<void> {
  await db
    .prepare("INSERT INTO events (level, kind, detail) VALUES (?, ?, ?)")
    .bind(level, kind, detail === undefined ? null : JSON.stringify(detail))
    .run();
}
