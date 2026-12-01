import { createScheduledController } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

describe("worker", () => {
  it("reports health and paper mode", async () => {
    const res = await exports.default.fetch("http://example.com/api/health");
    expect(await res.json()).toEqual({ ok: true, mode: "paper" });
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
});
