import { test } from "node:test";
import assert from "node:assert/strict";
import { earlierChat } from "../server/history.ts";
import { Failover, codexLimited } from "../server/failover.ts";
import { preferences, type Change } from "../shared/contracts.ts";
import { billingKey } from "../shared/routes.ts";
import { addProfile, fixture, service, setLive } from "./helpers.ts";

test("earlier_chat is limited to this chat before the switch, even with a forged cursor", async () => {
  const big = "z".repeat(2500) + "secret-in-output";
  const rows = [
    { type: "user_message", text: "earlier" },
    { type: "reasoning", text: "never share" },
    {
      type: "tool_call",
      name: "Read",
      status: "completed",
      detail: { output: big },
      metadata: { private: "never share" },
    },
    { type: "tool_call", name: "Pending", status: "running", detail: { input: "never share" } },
    { type: "provider_switch" },
    { type: "assistant_message", text: "after switch" },
  ].map((item, i) => ({ item, seqStart: i + 1 }));
  let staleCursor = false;
  const timeline = {
    refetch: async ({ direction, cursor, limit }: any) => {
      if (direction === "tail") return { epoch: "a", activeSegmentStartSeq: 5 };
      assert.ok(cursor.seq <= 5);
      return { epoch: "a", entries: rows.filter((r) => r.seqStart < cursor.seq).slice(-limit), staleCursor };
    },
  };
  const ctx: any = {
    agent: { id: "only" },
    paseo: {
      agents: {
        ref: (id: string) => {
          assert.equal(id, "only");
          return { timeline };
        },
      },
    },
  };
  const res = await earlierChat.execute({ before: 999 }, ctx);
  const page = JSON.parse(res.text!);
  assert.deepEqual(
    page.rows.map((r: any) => r.seq),
    [1, 3],
  );
  assert.equal(page.rows[1].nextOffset, 2400);
  assert.ok(!res.text?.includes("never share"));
  const part = await earlierChat.execute({ seq: 3, offset: 2400 }, ctx);
  assert.ok(part.text?.includes("secret-in-output"));
  const match = await earlierChat.execute({ query: "EARLIER" }, ctx);
  assert.deepEqual(
    JSON.parse(match.text!).rows.map((r: any) => r.seq),
    [1],
  );
  staleCursor = true;
  assert.equal((await earlierChat.execute({}, ctx)).isError, true);
});

test("Codex only falls back on a provider limit, never on ordinary text, network failures or cancellation", () => {
  assert.ok(!codexLimited({ kind: "completed" }));
  assert.ok(!codexLimited({ kind: "canceled", reason: "limit" }));
  assert.ok(!codexLimited({ kind: "failed", error: { message: "Rate limited. Try again." } }));
  assert.ok(codexLimited({ kind: "failed", error: { message: "You've hit your usage limit. Upgrade to continue." } }));
  assert.ok(codexLimited({ kind: "failed", error: { message: "limit", code: "usage_limit_reached" } }));
  assert.ok(
    codexLimited({
      kind: "failed",
      error: { message: "You’ve hit your usage limit. Visit settings to purchase more credits or try again later." },
    }),
  );
});

for (const from of ["claude", "codex"] as const) {
  test("a " + from + " limit crosses subscriptions only when explicitly enabled and only once", async (t) => {
    const f = await fixture();
    t.after(f.cleanup);
    const email = "sample@example.test";
    await addProfile(f.home, "one", { email });
    await setLive(f.home, { email });
    const { service: s } = service(f, { ["at-" + email]: { five: from === "claude" ? 100 : 10, week: 12 } });
    await s.know(["project"], { ws: "project" });
    await s.laneFor("ws");
    const changes: Change[] = [];
    const prefs = preferences.schema.parse({});
    const report = {
      fetchedAt: new Date().toISOString(),
      windows: [{ id: "weekly", summary: true, label: "Weekly", percent: 10, resetsAt: null }],
      balances: [],
      plan: "pro",
    };
    const fail = new Failover(
      s,
      async () => prefs,
      async () => "project",
      {
        async change(input) {
          changes.push(input);
          return { status: "ok" };
        },
      },
      async () => report,
    );
    let latestTurn: string | undefined = "t";
    const paseo: any = {
      agents: {
        ref: () => ({
          timeline: {
            append: async () => {},
            refetch: async () => ({
              entries: [
                { item: { type: "user_message" }, turnId: "t" },
                { item: { type: "user_message" }, turnId: latestTurn },
                { item: { type: "assistant_message", text: "[System Error] You’ve hit your usage limit." } },
              ],
            }),
          },
        }),
      },
    };
    const agent = { id: "a", workspaceId: "ws", provider: from };
    const outcome = {
      kind: "failed" as const,
      error: { message: from === "claude" ? "You've hit your session limit" : "You've hit your usage limit." },
    };
    const run = (patch = {}) => fail.onTurnEnded({ agent: { ...agent, ...patch }, turnId: "t", outcome }, paseo);
    await run();
    assert.deepEqual(changes, []);
    prefs.crossProvider = true;
    await run({ metadata: { [billingKey]: from } });
    await run({ background: true });
    prefs.autoContinue = false;
    await run();
    prefs.autoContinue = true;
    latestTurn = "newer";
    await run({ id: "stale-turn" });
    latestTurn = undefined;
    await run({ id: "untagged-prompt" });
    latestTurn = "t";
    assert.deepEqual(changes, []);
    await run();
    await run();
    assert.deepEqual(changes, [{ agentId: "a", from, to: from === "codex" ? "claude" : "codex", prompt: "continue" }]);
    if (from === "claude") {
      report.windows[0].id = "individual_limit";
      await run({ id: "spendOnly" });
      report.windows[0].id = "weekly";
      report.fetchedAt = new Date(Date.now() - 360000).toISOString();
      await run({ id: "stale" });
      report.fetchedAt = new Date().toISOString();
      assert.equal(changes.length, 1);
    }
    report.windows[0].percent = 100;
    if (from === "codex")
      await s.rules.update((r) => {
        r.workspaces.ws = ["forbidden"];
      });
    await run({ id: "other" });
    assert.equal(changes.length, 1);
  });
}
