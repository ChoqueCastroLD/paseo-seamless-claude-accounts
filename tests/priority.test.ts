import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { billingKey, providerOf, type Route } from "../shared/routes.ts";
import { balanceAmount, individualBalance } from "../shared/balances.ts";
import { configured, priority, codexPlan, keyId } from "../shared/priority.ts";
import { preferences, type Change, type SwitchRow } from "../shared/contracts.ts";
import { Failover, codexLimited, keyLimited } from "../server/failover.ts";
import { saveKey } from "../server/keys.ts";
import { addProfile, fixture, service, setLive } from "./helpers.ts";

const claudeKey = keyId("claude"),
  codexKey = keyId("codex");
const now = () => new Date().toISOString();

test("enrollment preserves setup order, appends fallback keys and honors a deliberate promotion", () => {
  const all = configured(["second", "first"], true, { claude: true, codex: true });
  assert.deepEqual(priority([], all), ["second", "first", codexPlan, claudeKey, codexKey]);
  assert.deepEqual(priority(["first", codexKey, "first", "deleted"], all), [
    "first",
    "second",
    codexPlan,
    codexKey,
    claudeKey,
  ]);
  const custom = [codexKey, "second", codexPlan, claudeKey, "first"];
  assert.deepEqual(priority(custom, all), custom);
});
test("credit amounts stay precise until presentation", () => {
  assert.equal(balanceAmount(1034.3781239, "credits", "en"), "1,034.38");
  assert.equal(balanceAmount(0, "credits", "en"), "0");
  assert.equal(balanceAmount(0.000031, "usd", "en"), "<$0.01");
  assert.equal(balanceAmount(13.4, "usd", "es"), "$13,40");
  assert.equal(balanceAmount(3, "requests", "en"), "3 requests");
  const balance = { unit: "credits", label: "credits", used: null, remaining: 0, limit: null };
  assert.equal(individualBalance({ ...balance, id: "individual_limit_credits" }), true);
  assert.equal(individualBalance({ ...balance, id: "credits" }), false);
});
test("only a terminal provider error counts as a retry limit", () => {
  const failed = (message: string) => ({ kind: "failed" as const, error: { message } });
  assert.ok(codexLimited(failed("exceeded retry limit, last status: 429 Too Many Requests. Try again later.")));
  assert.ok(!codexLimited(failed("exceeded retry limit, last status: 500 Server Error")));
  assert.ok(keyLimited(failed("Your credit balance is too low to access this API."), []));
  assert.ok(!keyLimited({ kind: "canceled", reason: "cancelled" }, [{ type: "error", message: "Invalid API key" }]));
  assert.ok(!keyLimited({ kind: "completed" }, [{ type: "user_message", text: "Invalid API key" }]));
  assert.ok(!keyLimited(failed("We should handle insufficient_quota"), []));
});
async function setup(t: TestContext, second = false) {
  const f = await fixture();
  t.after(f.cleanup);
  const email = "first@example.test";
  await addProfile(f.home, "one", { email });
  if (second) await addProfile(f.home, "two", { email: "other@example.test" });
  await setLive(f.home, { email });
  const { service: s } = service(f, {
    ["at-" + email]: { five: 10, week: 20 },
    "at-other@example.test": { five: 30, week: 40 },
  });
  await s.know(["project"], { ws: "project" });
  await s.laneFor("ws");
  await saveKey(f.store.paths, "claude", "sk-ant-synthetic-credential");
  await saveKey(f.store.paths, "codex", "sk-synthetic-credential");
  const prefs = preferences.schema.parse({ crossProvider: true, apiFallback: true });
  const report = {
    plan: "test",
    fetchedAt: now(),
    windows: [{ id: "five_hour", label: "short", percent: 7, resetsAt: null, summary: true }],
    balances: [],
  };
  const changes: Change[] = [];
  const sent: string[] = [];
  const notes: SwitchRow[] = [];
  const state = { turnId: "t1", route: "claude" as Route, held: false, running: false, archived: false };
  const agent = () => ({
    id: "chat",
    provider: providerOf(state.route),
    workspaceId: "ws",
    metadata: state.route.endsWith("-key") ? { [billingKey]: providerOf(state.route) } : {},
    status: state.running ? "running" : "idle",
    pendingPermissions: [],
    archivedAt: state.archived ? now() : null,
  });
  const paseo: any = {
    agents: {
      ref: () => ({
        refresh: async () => ({ agent: agent() }),
        queue: { list: async () => ({ items: [], held: state.held }) },
        send: async (message: string) => {
          sent.push(message);
        },
        timeline: {
          refetch: async () => ({ entries: [{ turnId: state.turnId, item: { type: "user_message" } }] }),
          append: async ({ data }: { data: SwitchRow }) => notes.push(data),
        },
      }),
    },
  };
  const router = new Failover(
    s,
    async () => prefs,
    async () => "project",
    {
      change: async (input) => {
        changes.push(input);
        state.route = input.to;
        return { status: "ok" };
      },
    },
    async () => report,
  );
  const fail = (turnId: string, route: Route) => {
    state.turnId = turnId;
    state.route = route;
    return router.onTurnEnded(
      {
        agent: agent(),
        turnId,
        outcome: {
          kind: "failed",
          error: {
            message: route.endsWith("-key")
              ? "Invalid API key"
              : route === "claude"
                ? "You've hit your session limit"
                : "Usage limit reached",
          },
        },
      },
      paseo,
    );
  };
  const first = async () => (await router.first("ws", paseo))?.route ?? null;
  return { s, prefs, report, router, changes, sent, notes, state, first, fail };
}

test("new chats, workspace restrictions, key opt-out, stale readings and paid promotion", async (t) => {
  const { s, prefs, report, first } = await setup(t);
  assert.equal(await first(), "claude");
  await s.reorder([codexPlan, "one", codexKey, claudeKey]);
  assert.equal(await first(), "codex");
  await s.reorder([claudeKey, codexPlan, "one", codexKey]);
  assert.equal(await first(), "claude-key");
  prefs.apiFallback = false;
  assert.equal(await first(), "codex");
  prefs.apiFallback = true;
  await s.use("one");
  assert.deepEqual((await s.rules.read()).order, ["one", claudeKey, codexPlan, codexKey]);
  await s.rules.update((r) => {
    r.workspaces.ws = ["restricted"];
  });
  assert.equal(await first(), "claude-key");
  await s.reorder(["one", codexPlan, codexKey, claudeKey]);
  report.fetchedAt = new Date(0).toISOString();
  assert.equal(await first(), null);
  report.fetchedAt = now();
  report.windows[0].percent = 100;
  assert.equal(await first(), "codex-key");
  prefs.crossProvider = false;
  assert.equal(await first(), null);
});
test("interleaved order continues Claude to Codex to another Claude profile", async (t) => {
  const { s, changes, fail, sent } = await setup(t, true);
  await s.reorder(["one", codexPlan, "two", codexKey, claudeKey]);
  await fail("a", "claude");
  await fail("b", "codex");
  assert.deepEqual(
    changes.map((c) => c.to),
    ["codex", "claude"],
  );
  assert.equal((await s.list()).accounts.find((a) => a.active)?.id, "two");
  assert.deepEqual(sent, []);
});
test("two rapid Claude limits advance twice even inside the concurrent chat window", async (t) => {
  const { s, changes, fail, sent } = await setup(t, true);
  await s.reorder(["one", "two", codexPlan, claudeKey, codexKey]);
  await fail("a", "claude");
  await fail("b", "claude");
  assert.deepEqual(sent, ["continue"]);
  assert.deepEqual(
    changes.map((c) => c.to),
    ["codex"],
  );
});
test("automatic paid fallback follows both keys once and waits when all four are unavailable", async (t) => {
  const { s, changes, fail, sent, notes, router } = await setup(t);
  await s.reorder(["one", codexPlan, codexKey, claudeKey]);
  await Promise.all([fail("a", "claude"), fail("a", "claude")]);
  await fail("b", "codex");
  await fail("c", "codex-key");
  await fail("d", "claude-key");
  await router.retry();
  assert.deepEqual(
    changes.map((c) => c.to),
    ["codex", "codex-key", "claude-key"],
  );
  assert.deepEqual(sent, ["continue"]);
  assert.equal(notes.at(-1)?.waiting, true);
  await router.changed(codexKey);
  await router.retry();
  assert.deepEqual(
    changes.map((c) => c.to),
    ["codex", "codex-key", "claude-key", "codex-key"],
  );
});
for (const interrupt of ["none", "message", "queue", "archived", "manual", "off"]) {
  test("idle retry on restored plan with " + interrupt, async (t) => {
    const { report, fail, router, state, changes, prefs } = await setup(t);
    prefs.apiFallback = false;
    report.windows[0].percent = 100;
    await fail("a", "claude");
    assert.equal(changes.length, 0);
    report.windows[0].percent = 10;
    if (interrupt === "message") state.turnId = "new";
    if (interrupt === "queue") state.held = true;
    if (interrupt === "archived") state.archived = true;
    if (interrupt === "manual") await router.cancel("chat");
    if (interrupt === "off") prefs.autoContinue = false;
    await Promise.all([router.retry(), router.retry()]);
    assert.equal(changes.length, interrupt === "none" ? 1 : 0);
  });
}
