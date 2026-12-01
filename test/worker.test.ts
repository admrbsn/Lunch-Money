import { createScheduledController } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

/** Tests in this file share one database, so each switch test sets the state it needs. */
async function setState(peakCents: number, opts: { paused?: boolean; tripped?: boolean } = {}) {
  await env.DB.batch([
    env.DB.prepare("UPDATE settings SET value = ? WHERE key = 'peak_equity_cents'").bind(String(peakCents)),
    env.DB.prepare("UPDATE settings SET value = ? WHERE key = 'paused'").bind(String(opts.paused ?? false)),
    env.DB.prepare("UPDATE settings SET value = ? WHERE key = 'kill_switch_tripped'").bind(String(opts.tripped ?? false)),
  ]);
}

describe("worker", () => {
  it("reports health and paper mode", async () => {
    const res = await exports.default.fetch("http://example.com/api/health");
    expect(await res.json()).toEqual({ ok: true, mode: "paper", enabled: false });
  });

  it("starts unpaused at ramp stage 1", async () => {
    const state = (await (await exports.default.fetch("http://example.com/api/state")).json()) as any;
    expect(state.paused).toBe(false);
    expect(state.stage).toEqual({ positionCents: 10_000, maxOpen: 2, riskCents: 400 });
  });

  it("pauses, and records the change", async () => {
    const res = await exports.default.fetch("http://example.com/api/pause", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ paused: true }),
    });
    expect(res.status).toBe(200);
    const state = (await (await exports.default.fetch("http://example.com/api/state")).json()) as any;
    expect(state.paused).toBe(true);
    const history = await env.DB.prepare("SELECT key, new_value, reason FROM config_history").all();
    expect(history.results).toEqual([{ key: "paused", new_value: "true", reason: "dashboard pause button" }]);
  });

  it("rejects a malformed pause request", async () => {
    const res = await exports.default.fetch("http://example.com/api/pause", { method: "POST", body: "{\"paused\":\"yes\"}" });
    expect(res.status).toBe(400);
  });

  it("records a heartbeat on each scheduled tick", async () => {
    await worker.scheduled(createScheduledController({ scheduledTime: Date.UTC(2026, 11, 1, 15, 0), cron: "* * * * *" }), env);
    const state = (await (await exports.default.fetch("http://example.com/api/state")).json()) as any;
    expect(state.lastTick).toBe("2026-12-01T15:00:00.000Z");
  });

  it("is switched off by default, and only keeps a heartbeat while off", async () => {
    const state = (await (await exports.default.fetch("http://example.com/api/state")).json()) as any;
    expect(state.enabled).toBe(false);
    expect(state.status).toBe("off");

    // Even a book far below its peak does nothing while the master switch is off.
    await setState(900_000);
    await worker.scheduled(createScheduledController({ scheduledTime: Date.now(), cron: "* * * * *" }), env);
    const after = (await (await exports.default.fetch("http://example.com/api/state")).json()) as any;
    expect(after.killSwitchTripped).toBe(false);
    expect(after.lastTick).not.toBeNull();
  });

  it("trips the kill switch when enabled and the book is $300 under its peak", async () => {
    const on = { ...env, BOT_ENABLED: "true" } as unknown as typeof env;
    await setState(280_000);
    await worker.scheduled(createScheduledController({ scheduledTime: Date.now(), cron: "* * * * *" }), on);
    const s = await env.DB.prepare("SELECT value FROM settings WHERE key = 'kill_switch_tripped'").first<{ value: string }>();
    expect(s?.value).toBe("true");
    const ev = await env.DB.prepare("SELECT level FROM events WHERE kind = 'kill_switch_tripped'").first<{ level: string }>();
    expect(ev?.level).toBe("error");
  });

  it("does nothing while paused, even when enabled", async () => {
    const on = { ...env, BOT_ENABLED: "true" } as unknown as typeof env;
    await setState(900_000, { paused: true });
    await worker.scheduled(createScheduledController({ scheduledTime: Date.now(), cron: "* * * * *" }), on);
    const s = await env.DB.prepare("SELECT value FROM settings WHERE key = 'kill_switch_tripped'").first<{ value: string }>();
    expect(s?.value).toBe("false");
  });

  it("leaves the kill switch alone at a normal drawdown", async () => {
    const on = { ...env, BOT_ENABLED: "true" } as unknown as typeof env;
    await setState(270_000);
    await worker.scheduled(createScheduledController({ scheduledTime: Date.now(), cron: "* * * * *" }), on);
    const s = await env.DB.prepare("SELECT value FROM settings WHERE key = 'kill_switch_tripped'").first<{ value: string }>();
    expect(s?.value).toBe("false");
  });

  it("resets the kill switch only by request, and stays paused", async () => {
    await setState(280_000, { tripped: true });
    const res = await exports.default.fetch("http://example.com/api/kill-switch/reset", { method: "POST" });
    expect(await res.json()).toEqual({ killSwitchTripped: false, paused: true });
  });

  it("refuses to run the backtest anywhere but a local dev server", async () => {
    const res = await exports.default.fetch("http://example.com/api/backtest");
    expect(res.status).toBe(404);
  });
});

