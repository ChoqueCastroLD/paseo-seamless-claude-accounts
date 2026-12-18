import { WaitingTurns } from "../server/waiting.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir, readFile, writeFile, stat, symlink } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { CodexLogin, deviceCode } from "../server/codex-login.ts";
import { parseCodexUsage, ProfileUsage } from "../server/codex-usage.ts";
import {
  environmentFor,
  namedProfiles,
  profilePaths,
  prepareSubscription,
  readyProfile,
  removeSubscription,
} from "../server/profiles.ts";
import { saveKey, removeKey } from "../server/keys.ts";
import { writeAtomic } from "../server/store.ts";
import { candidates } from "../server/routing.ts";
import { codexPlan, profileName } from "../shared/priority.ts";
import { addProfile, fixture, service, setLive } from "./helpers.ts";

const auth = (id: string) =>
  JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "sample-" + id, account_id: id } });
const report = (percent: number) => ({
  plan_type: "test",
  email: "private@example.test",
  rate_limit: {
    primary_window: { used_percent: percent, limit_window_seconds: 18000, reset_at: 1920000000 },
    secondary_window: { used_percent: "44", limit_window_seconds: 604800 },
  },
  spend_control: { individual_limit: { remaining_percent: 80, unit: "credit", used: "24.0023", limit: 120 } },
  credits: { balance: "0" },
});
test("spend windows and credit pools stay separate, units explicit and precise", () => {
  const usage = parseCodexUsage(report(5));
  assert.deepEqual(
    usage.windows.map((w) => [w.id, w.percent]),
    [
      ["five_hour", 5],
      ["weekly", 44],
      ["individual_limit", 20],
    ],
  );
  assert.deepEqual(
    usage.balances.map((b) => [b.unit, b.remaining]),
    [
      ["credits", 0],
      ["credits", 120 - 24.0023],
    ],
  );
  assert.ok(!JSON.stringify(usage).includes("private@example"));
  const other = parseCodexUsage({
    spend_control: { individual_limit: { unit: "USD", remaining: 0, limit: "", used: "invalid" } },
  });
  assert.deepEqual(
    other.balances.map((b) => [b.unit, b.remaining, b.used, b.limit]),
    [["usd", 0, null, null]],
  );
  assert.deepEqual(
    parseCodexUsage({ spend_control: { individual_limit: { unit: "unknown", remaining: 10 } } }).balances,
    [],
  );
});
test("named Codex plans and both kinds of keys are independent, even with matching names", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  const paths = f.store.paths;
  const names = ["blue", "green", "gold"];
  for (const name of names) {
    const slot = await profilePaths(paths, name, true);
    await saveKey(slot, "claude", "sk-ant-placeholder-" + name);
    await saveKey(slot, "codex", "sk-placeholder-" + name);
    await writeAtomic(join(await prepareSubscription(paths, name), "auth.json"), auth(name));
  }
  const ids = await namedProfiles(paths);
  assert.equal(ids.length, 9);
  const dirs = new Set<string>();
  for (const id of ids) {
    const env: Record<string, string> = await environmentFor(paths, id, {});
    const dir = env.CODEX_HOME ?? env.CLAUDE_CONFIG_DIR;
    dirs.add(dir);
    const raw = await readFile(join(dir, env.CODEX_HOME ? "auth.json" : "api-key"), "utf8");
    assert.ok(raw.includes(profileName(id)!));
    assert.ok(!JSON.stringify(env).includes("placeholder-"));
    assert.equal(raw.includes("chatgpt"), id.startsWith("@codex/"));
  }
  assert.equal(dirs.size, 9);
  await removeKey(await profilePaths(paths, "gold"), "claude");
  await removeSubscription(paths, "blue");
  assert.equal((await namedProfiles(paths)).length, 7);
  assert.equal(await readyProfile(paths, "@codex/green"), true);
  await assert.rejects(environmentFor(paths, "@codex/blue", {}));
  await assert.rejects(environmentFor(paths, "@claude-key/gold", {}));
  await assert.rejects(profilePaths(paths, "../escape", true));
  await symlink(f.home, join(paths.data, "profiles", "unsafe"));
  await assert.rejects(profilePaths(paths, "unsafe", true));
});
test("a full or stale plan cannot borrow another login’s reading", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  const paths = f.store.paths;
  const s = service(f).service;
  for (const name of ["first", "next"]) {
    await writeAtomic(join(await prepareSubscription(paths, name), "auth.json"), auth(name));
  }
  const calls: string[] = [];
  const profiles = new ProfileUsage(paths, async (url, request) => {
    assert.equal(url, "https://chatgpt.com/backend-api/wham/usage");
    assert.equal(request?.redirect, "error");
    const headers = request?.headers as Record<string, string>;
    const name = headers["ChatGPT-Account-Id"];
    assert.equal(headers.Authorization, "Bearer sample-" + name);
    calls.push(name);
    return Response.json(report(name === "first" ? 100 : 20));
  });
  const read = () =>
    candidates(s, async () => null, "ws", { force: false, profiles, paid: true, excluded: new Set([codexPlan]) });
  assert.deepEqual(await read(), ["@codex/next"]);
  assert.deepEqual(await read(), ["@codex/next"]);
  assert.equal(calls.length, 2);
  assert.ok(!JSON.stringify(await profiles.list()).includes("sample-"));
});

test("device sign-in recognizes only the expected page and code", () => {
  assert.equal(deviceCode("https://example.test\nABCD-12345"), null);
  assert.equal(deviceCode("https://auth.openai.com/codex/device\n  \x1b[34mABCD-12345\x1b[0m\n"), "ABCD-12345");
});
async function fake(t: TestContext, body: string) {
  const f = await fixture();
  t.after(f.cleanup);
  const bin = join(f.home, "fake-codex");
  await writeFile(
    bin,
    "#!/usr/bin/env node\n" +
      'const fs=require("node:fs");process.stdout.write("https://auth.openai.com/codex/device\\nTEST-12345\\n");\n' +
      body,
    { mode: 0o700 },
  );
  const paths = f.store.paths;
  await mkdir(paths.codex, { mode: 0o700 });
  const native = join(paths.codex, "auth.json");
  await writeAtomic(native, auth("old"));
  const login = new CodexLogin(paths, bin);
  t.after(() => login.dispose());
  return { paths, login, native };
}
test("the CLI signs in to a private staging home and installs just the selected slot", async (t) => {
  const { paths, login, native } = await fake(
    t,
    'fs.writeFileSync(process.env.CODEX_HOME+"/auth.json",' + JSON.stringify(auth("new")) + ");",
  );
  const start = await login.handle({ action: "start", profile: "blue" });
  assert.equal(start.status, "code");
  if (start.status !== "code") return;
  let status: string = "pending";
  for (let i = 0; status === "pending" && i < 100; i++) {
    await wait(20);
    status = (await login.handle({ action: "poll", session: start.session })).status;
  }
  assert.equal(status, "connected");
  const selected = join((await profilePaths(paths, "blue")).codex, "auth.json");
  assert.equal(await readFile(selected, "utf8"), auth("new"));
  assert.equal((await stat(selected)).mode & 0o777, 0o600);
  assert.equal(await readFile(native, "utf8"), auth("old"));
  assert.equal((await login.handle({ action: "start", profile: "blue" })).status, "failed");
});
test("device flow guards concurrent starts, foreign sessions and cancellation", async (t) => {
  const { login, native } = await fake(t, "setTimeout(()=>{},30000)");
  const start = await login.handle({ action: "start" });
  assert.equal(start.status, "code");
  if (start.status !== "code") return;
  assert.equal((await login.handle({ action: "start" })).status, "busy");
  assert.equal((await login.handle({ action: "cancel", session: "wrong" })).status, "expired");
  assert.equal((await login.handle({ action: "cancel", session: start.session })).status, "cancelled");
  assert.equal(await readFile(native, "utf8"), auth("old"));
});

test("waiting state survives a reload and never persists live objects or prompts", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  const dir = f.store.paths.data;
  const store = new WaitingTurns(dir);
  const jobs = [
    {
      id: "chat",
      workspace: "room",
      turnId: "old",
      from: "claude" as const,
      row: { reason: "limit" as const, from: "one", to: null, nextReset: null },
      paseo: { credential: "do-not-serialize" },
      prompt: "private request",
    },
  ];
  await store.save(
    jobs,
    new Map([
      ["one", 1000],
      ["@codex-key/aname", Number.POSITIVE_INFINITY],
    ]),
  );
  const file = join(dir, "waiting.json");
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.doesNotMatch(await readFile(file, "utf8"), /serialize|private request|credential|paseo/);
  const restored = await new WaitingTurns(dir).read();
  assert.equal(restored.turns[0]?.turnId, "old");
  assert.deepEqual(restored.blocked, [
    ["one", 1000],
    ["@codex-key/aname", null],
  ]);
  await store.save([], new Map());
  assert.deepEqual(await store.read(), { turns: [], blocked: [] });
});

test("Claude plans exhausted while on Codex are skipped before key fallback", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  const a = { email: "a@example.test" },
    b = { email: "b@example.test" };
  await addProfile(f.home, "one", a);
  await addProfile(f.home, "two", b);
  await setLive(f.home, a);
  const reading = { five: 3, week: 10 };
  const s = service(f, { ["at-" + a.email]: reading, ["at-" + b.email]: { five: 20, week: 22 } }).service;
  await s.know(["p"], { ws: "p" });
  await s.laneFor("ws");
  await saveKey(f.store.paths, "codex", "sk-placeholder-credit");
  reading.five = 100;
  const list = await candidates(s, async () => null, "ws", {
    profiles: new ProfileUsage(f.store.paths),
    paid: true,
    force: true,
    excluded: new Set([codexPlan]),
  });
  assert.deepEqual(list, ["two", "@codex-key"]);
  assert.equal((await s.placement()).scopes.ws, "two");
});

test("named profiles interleave with keys from both providers in the exact chosen order", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  const paths = f.store.paths;
  for (const name of ["before", "after"]) {
    const slot = await profilePaths(paths, name, true);
    await writeAtomic(join(await prepareSubscription(paths, name), "auth.json"), auth(name));
    await saveKey(slot, "claude", "sk-ant-placeholder-" + name);
    await saveKey(slot, "codex", "sk-placeholder-" + name);
  }
  const s = service(f).service;
  const order = [
    "@codex-key/after",
    "@codex/before",
    "@claude-key/before",
    "@codex/after",
    "@codex-key/before",
    "@claude-key/after",
  ];
  await s.reorder(order);
  const profiles = new ProfileUsage(paths, async () => Response.json(report(15)));
  const excluded = new Set<string>([codexPlan]);
  for (let i = 0; i <= order.length; i++) {
    const list = await candidates(s, async () => null, "ws", { profiles, paid: true, force: true, excluded });
    assert.deepEqual(list, order.slice(i));
    if (i < order.length) excluded.add(order[i]);
  }
});
