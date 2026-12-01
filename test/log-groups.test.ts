import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { groupOf, whereFor } from "../src/lib/log-groups";

describe("bot log filters", () => {
  it("puts each kind of entry in one group, and anything unknown under system", () => {
    expect(groupOf("daily_call")).toBe("calls");
    expect(groupOf("look_skipped")).toBe("calls");
    expect(groupOf("trade_closed")).toBe("trades");
    expect(groupOf("news_alert")).toBe("feeds");
    expect(groupOf("settings_changed")).toBe("system");
    expect(groupOf("something_new")).toBe("system");
  });

  it("filters the log in the database, so old entries are found too", async () => {
    await env.DB.prepare("DELETE FROM events").run();
    const add = (level: string, kind: string) => env.DB.prepare("INSERT INTO events (level, kind, detail) VALUES (?, ?, '{}')").bind(level, kind).run();
    await add("info", "daily_call");
    await add("warn", "call_failed");
    await add("info", "trade_opened");
    await add("error", "tick_failed");
    await add("info", "scan_started");
    const kinds = async (filter: string) => {
      const w = whereFor(filter);
      return (await env.DB.prepare(`SELECT kind FROM events WHERE ${w.sql} ORDER BY id`).bind(...w.binds).all<{ kind: string }>()).results.map((r) => r.kind);
    };
    expect(await kinds("calls")).toEqual(["daily_call", "call_failed"]);
    expect(await kinds("trades")).toEqual(["trade_opened"]);
    expect(await kinds("problems")).toEqual(["call_failed", "tick_failed"]);
    expect(await kinds("system")).toEqual(["tick_failed", "scan_started"]);
    expect((await kinds("all")).length).toBe(5);
    expect((await kinds("'; DROP TABLE events; --")).length).toBe(5); // an unknown filter means everything, and never reaches the SQL
  });
});
