import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { profileKey, namedId } from "../shared/priority.ts";
import { ChatSwitcher, handoffPrompt } from "../server/switch.ts";
import { billingKey, historyKey, routeOf, providerOf, routes, type Route } from "../shared/routes.ts";
import { localTarget, codexReading, type HostClient } from "../server/host.ts";
import type { createLeanHostClient } from "@getpaseo/client/node/lean";

// Compile-time check only. The host provides this client at runtime.
type Compatible<T extends HostClient> = T;
export type InstalledHost = Compatible<ReturnType<typeof createLeanHostClient>>;

function chat(start: Route = "claude") {
  const provider = providerOf(start);
  const metadata: Record<string, unknown> = { unrelated: 42 };
  if (start !== provider) metadata[billingKey] = provider;
  const agent = {
    id: "chat",
    provider,
    metadata,
    status: "idle",
    activeTurn: null as unknown,
    backgroundWork: { count: 0 },
    pendingPermissions: [] as string[],
    archivedAt: null as string | null,
  };
  const queue = { held: false, items: [] as string[] };
  const calls: string[] = [];
  const ref = {
    queue: { list: async () => queue },
    refresh: async () => ({ agent: structuredClone(agent) }),
    setMetadata: async (patch: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) Reflect.deleteProperty(metadata, key);
        else metadata[key] = value;
      }
    },
    reload: async () => {
      calls.push("reload");
      return { agent };
    },
  };
  const paseo = {
    agents: {
      ref: (id: string) => {
        assert.equal(id, agent.id);
        return ref;
      },
    },
  } as never;
  const change = new ChatSwitcher(
    async () => true,
    async (id, target, prompt) => {
      assert.equal(id, agent.id);
      calls.push(prompt);
      agent.provider = target;
      return "ok" as const;
    },
  );
  const move = (to: Route) => change.change({ agentId: agent.id, from: start, to }, paseo);
  return { agent, queue, calls, ref, paseo, move, change };
}

describe("per-chat billing", () => {
  for (const route of ["codex", "claude-key", "codex-key"] as const) {
    it("reloads only this chat for " + route + " A → B and rejects a stale sender", async () => {
      const { agent, calls, paseo, change } = chat(route);
      agent.metadata[profileKey] = namedId(route, "alpha");
      const input = { agentId: "chat", from: route, to: route, fromProfile: "alpha", toProfile: "beta" };
      assert.equal((await change.change(input, paseo)).status, "ok");
      assert.equal(agent.metadata[profileKey], namedId(route, "beta"));
      assert.deepEqual(calls, ["reload"]);
      assert.equal((await change.change(input, paseo)).status, "changed");
      assert.equal((await change.change({ ...input, fromProfile: "beta", toProfile: undefined }, paseo)).status, "ok");
      assert.equal(agent.metadata[profileKey], undefined);
      assert.deepEqual(calls, ["reload", "reload"]);
    });
  }
  it("restores the original named account when a replacement fails to open", async () => {
    const { agent, paseo, ref, change } = chat("claude-key");
    agent.metadata[profileKey] = namedId("claude-key", "first");
    ref.reload = async () => {
      throw new Error("failure");
    };
    const result = await change.change(
      { agentId: "chat", from: "claude-key", to: "claude-key", fromProfile: "first", toProfile: "next" },
      paseo,
    );
    assert.equal(result.status, "failed");
    assert.equal(agent.metadata[profileKey], namedId("claude-key", "first"));
  });
  for (const from of routes)
    for (const to of routes)
      if (from !== to) {
        it(from + " → " + to + " opens exactly once", async () => {
          const { move, agent, calls } = chat(from);
          assert.equal((await move(to)).status, "ok");
          const cross = providerOf(from) !== providerOf(to);
          assert.deepEqual(calls, [cross ? handoffPrompt : "reload"]);
          assert.equal(routeOf(agent), to);
          assert.equal(agent.metadata.unrelated, 42);
          assert.equal(agent.metadata[historyKey], cross ? true : undefined);
        });
      }
  it("remembers model and explicit reasoning separately per provider without copying permissions", async () => {
    const { agent, paseo } = chat();
    const choices: unknown[] = [];
    const switcher = new ChatSwitcher(
      async () => true,
      async (_, target, _prompt, choice) => {
        choices.push(choice);
        agent.provider = target;
        return "ok" as const;
      },
    );
    const move = (from: Route, to: Route) => switcher.change({ agentId: "chat", from, to }, paseo);
    Object.assign(agent, { model: "haiku", thinkingOptionId: "medium", modeId: "dangerous" });
    assert.equal((await move("claude", "codex")).status, "ok");
    Object.assign(agent, { model: "gpt-5.4", thinkingOptionId: "low" });
    assert.equal((await move("codex", "claude-key")).status, "ok");
    assert.equal((await move("claude-key", "codex-key")).status, "ok");
    assert.deepEqual(choices, [
      {},
      { model: "haiku", thinkingOptionId: "medium" },
      { model: "gpt-5.4", thinkingOptionId: "low" },
    ]);
    assert.ok(!JSON.stringify(agent.metadata).includes("dangerous"));
  });
  it("keeps the intended key if a raced message is already dispatching", async () => {
    const { agent, paseo } = chat();
    const switcher = new ChatSwitcher(
      async () => true,
      async () => "queued" as const,
    );
    assert.equal(
      (await switcher.change({ agentId: agent.id, from: "claude", to: "codex-key" }, paseo)).status,
      "queued",
    );
    assert.equal(agent.metadata[billingKey], "codex");
    assert.equal(agent.metadata[historyKey], true);
  });
  it("refuses stale clients, missing keys and background work before mutating anything", async () => {
    const { agent, ref, queue, calls, move, paseo } = chat();
    let writes = 0;
    ref.setMetadata = async () => {
      writes++;
    };
    agent.provider = "codex";
    assert.equal((await move("claude-key")).status, "changed");
    agent.provider = "claude";
    const switcher = new ChatSwitcher(async () => false);
    assert.equal((await switcher.change({ agentId: "chat", from: "claude", to: "codex-key" }, paseo)).status, "key");
    for (const patch of [
      { status: "running" },
      { activeTurn: {} },
      { pendingPermissions: ["p"] },
      { backgroundWork: { count: 1 } },
    ]) {
      const original = structuredClone(agent);
      Object.assign(agent, patch);
      assert.equal((await move("claude-key")).status, "busy");
      Object.assign(agent, original);
    }
    queue.items.push("work");
    assert.equal((await move("codex")).status, "busy");
    queue.items = [];
    queue.held = true;
    assert.equal((await move("claude-key")).status, "busy");
    assert.equal(writes, 0);
    assert.deepEqual(calls, []);
  });
  it("handles two taps and work starting during the switch without interrupting a turn", async () => {
    const { agent, move, ref, calls } = chat();
    const set = ref.setMetadata;
    ref.setMetadata = async (patch) => {
      await set(patch);
      agent.status = "running";
    };
    const results = await Promise.all([move("claude-key"), move("codex")]);
    assert.deepEqual(
      results.map((r) => r.status),
      ["busy", "busy"],
    );
    assert.deepEqual(agent.metadata, { unrelated: 42 });
    assert.deepEqual(calls, []);
  });
  it("rolls back a failed open and preserves a committed handoff without a retry", async () => {
    for (const committed of [false, true]) {
      const { agent, paseo } = chat("claude-key");
      let attempts = 0;
      const switcher = new ChatSwitcher(
        async () => true,
        async (_, provider) => {
          attempts++;
          if (committed) agent.provider = provider;
          throw new Error("interrupted");
        },
      );
      assert.equal(
        (await switcher.change({ agentId: "chat", from: "claude-key", to: "codex-key" }, paseo)).status,
        committed ? "moved" : "failed",
      );
      assert.equal(attempts, 1);
      assert.equal(routeOf(agent), committed ? "codex-key" : "claude-key");
      assert.equal(switcher.pending("chat"), false);
    }
  });
  it("restores the previous billing selection when the native session fails to reopen", async () => {
    const { agent, ref, move } = chat("codex-key");
    ref.reload = async () => {
      throw new Error("failed");
    };
    assert.equal((await move("codex")).status, "failed");
    assert.equal(routeOf(agent), "codex-key");
  });
  it("sends credentials only over a local connection", () => {
    assert.equal(localTarget("0.0.0.0:6767"), "127.0.0.1:6767");
    assert.equal(localTarget("[::]:6767"), "[::1]:6767");
    for (const address of ["https://example.org", "10.0.0.1:6767", "127.0.0.1:0", "localhost:22/x", "127.0.0.1:67777"])
      assert.throws(() => localTarget(address));
  });
  it("keeps native Codex windows, zero balances and refresh timestamps without account details", () => {
    const report: any = {
      sourceId: "codex",
      fetchedAt: "older",
      successfulAt: "latest",
      account: { label: "private" },
      report: {
        status: "available",
        planLabel: "pro",
        windows: [
          { id: "weekly", label: "Weekly", usedPct: 0, summary: true },
          { label: "Unknown", usedPct: null },
        ],
        balances: [{ label: "Spend", unit: "credits", remaining: 0, used: 10, limit: 10 }],
      },
    };
    const result = codexReading([report]);
    assert.equal(result?.fetchedAt, "latest");
    assert.equal(result?.windows.length, 1);
    assert.equal(result?.windows[0].percent, 0);
    assert.equal(result?.balances[0].remaining, 0);
    assert.ok(!JSON.stringify(result).includes("private"));
    assert.equal(codexReading([report, report]), null);
    assert.equal(codexReading([]), null);
  });
});
