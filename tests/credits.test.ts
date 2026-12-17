import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { creditAmounts, parseExtra } from "../shared/credits.ts";
import { noSessionLimit, peak, settle } from "../shared/usage.ts";
import { fullUntil, parseUsage } from "../server/usage.ts";
import { accountSchema } from "../shared/contracts.ts";

describe("monthly extra usage", () => {
  it("keeps the last cent visible across the RPC and a session reset", () => {
    const usage = parseUsage(
      {
        five_hour: { utilization: 100, resets_at: "2026-01-01" },
        extra_usage: {
          is_enabled: true,
          used_credits: "9999",
          monthly_limit: 10000,
          utilization: 100,
          currency: "usd",
        },
      },
      0,
    )!;
    const wire = accountSchema.shape.usage.parse(usage)!;
    assert.equal(wire.extra?.percent, 99.9);
    assert.deepEqual(creditAmounts(wire.extra!), { used: "$99.99", limit: "$100.00", left: "$0.01" });
    assert.deepEqual(settle(wire, Date.parse("2026-01-02")).extra, usage.extra);
  });

  it("does not conflate exhausted extra credits with subscription limits", () => {
    const data = parseUsage(
      {
        extra_usage: {
          is_enabled: true,
          spend_limit_reached: true,
          used_credits: 135,
          monthly_limit: 100,
          decimal_places: 3,
          currency: "KWD",
        },
      },
      0,
    )!;
    assert.equal(data.extra?.percent, 135);
    assert.deepEqual(creditAmounts(data.extra!), { used: "KWD 0.135", limit: "KWD 0.100", left: "KWD 0.000" });
    assert.equal(peak(data), null);
    assert.equal(fullUntil(data), null);
    assert.equal(noSessionLimit(data), false);
    assert.equal(data.extra?.stopped, true);
  });

  it("distinguishes disabled, unknown, zero and uncapped readings", () => {
    assert.equal(parseExtra({ is_enabled: false })?.enabled, false);
    assert.equal(parseExtra({ is_enabled: true, user_disabled: true })?.enabled, false);
    assert.equal(parseExtra({ used_credits: 0, monthly_limit: 0 })?.percent, null);
    assert.deepEqual(creditAmounts(parseExtra({ currency: "USD", used_credits: 0, monthly_limit: null })!), {
      used: "$0.00",
      limit: null,
      left: null,
    });
    assert.equal(parseExtra({ utilization: "7.5" })?.percent, 7.5);
    for (const bad of [
      undefined,
      null,
      {},
      { used_credits: "" },
      { monthly_limit: -1 },
      { used_credits: true },
      { used_credits: 42, decimal_places: -1 },
    ]) {
      assert.equal(parseExtra(bad), undefined);
      assert.equal(parseUsage({ extra_usage: bad, seven_day: { utilization: 15 } }, 0)?.week?.percent, 15);
    }
  });
});
