import assert from "node:assert/strict";
import fsp, { chmod, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { parseIdentity, parseLogin, pathsFor, StoreError, writeAtomic } from "../server/store.ts";
import { slug } from "../shared/names.ts";
import {
  accountBlock,
  addProfile,
  credentials,
  fixture,
  readJson,
  registerToken,
  setLive,
  type Fixture,
} from "./helpers.ts";

// Runs `run`, calling `after` right after the first file renamed into `path`: another writer, or a
// crash, landing between the plugin's write and anything it does next.
async function afterNextWriteTo<T>(path: string, after: () => Promise<void>, run: () => Promise<T>): Promise<T> {
  const rename = fsp.rename;
  let fired = false;
  fsp.rename = (async (from: string, to: string) => {
    await rename(from, to);
    if (!fired && to === path) {
      fired = true;
      await after();
    }
  }) as typeof fsp.rename;
  syncBuiltinESMExports();
  try {
    return await run();
  } finally {
    fsp.rename = rename;
    syncBuiltinESMExports();
  }
}

describe("parsing", () => {
  it("reads the OAuth login and ignores everything else", () => {
    const login = parseLogin(credentials({ email: "a@x.io", expiresAt: 5, refreshExpiresAt: 9 }));
    assert.deepEqual(login, { accessToken: "at-a@x.io", refreshToken: "rt-a@x.io", expiresAt: 5, refreshExpiresAt: 9 });
  });

  it("rejects files without a claude.ai token", () => {
    assert.equal(parseLogin("not json"), null);
    assert.equal(parseLogin(JSON.stringify({ claudeAiOauth: { accessToken: "" } })), null);
    assert.equal(parseLogin(JSON.stringify({ apiKey: "sk-ant" })), null);
  });

  it("accepts a refresh expiry stored as a string", () => {
    const raw = JSON.stringify({ claudeAiOauth: { accessToken: "t", refreshTokenExpiresAt: "1795000000000" } });
    assert.equal(parseLogin(raw)?.refreshExpiresAt, 1795000000000);
  });

  it("keys an identity by account and organization, falling back to the email", () => {
    assert.equal(parseIdentity(accountBlock("a@x.io"))?.key, "uuid-a@x.io/org");
    assert.equal(parseIdentity({ emailAddress: "A@X.io" })?.key, "email:a@x.io");
    assert.equal(parseIdentity({}), null);
    assert.equal(parseIdentity(null), null);
  });

  it("turns free text into a safe profile name", () => {
    assert.equal(slug("Trabajo Señor"), "trabajo-senor");
    assert.equal(slug("../../etc"), "etc");
    assert.equal(slug("///"), null);
    assert.equal(slug("-a-"), "a");
  });

  it("finds the live login under CLAUDE_CONFIG_DIR when it is set", () => {
    assert.deepEqual(pathsFor("/h"), {
      home: "/h",
      codex: "/h/.codex",
      live: "/h/.claude",
      liveSettings: "/h/.claude.json",
      data: "/h/.local/share/seamless-claude-accounts",
    });
    const custom = pathsFor("/h", { CLAUDE_CONFIG_DIR: "/srv/claude", CODEX_HOME: "/srv/codex" });
    assert.equal(custom.codex, "/srv/codex");
    assert.equal(custom.live, "/srv/claude");
    assert.equal(custom.liveSettings, "/srv/claude/.claude.json");
  });
});

describe("writeAtomic", () => {
  let f: Fixture;
  beforeEach(async () => (f = await fixture()));
  afterEach(() => f.cleanup());

  it("writes owner-only and leaves no temporary file", async () => {
    const path = join(f.home, "secret.json");
    await writeAtomic(path, "{}");
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.deepEqual(await readdir(f.home), ["secret.json"]);
  });

  it("never loosens the mode of the file it replaces", async () => {
    const path = join(f.home, "settings.json");
    await writeFile(path, "{}", { mode: 0o644 });
    await writeAtomic(path, '{"a":1}');
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    await chmod(path, 0o400);
    await writeAtomic(path, "{}");
    assert.equal((await stat(path)).mode & 0o777, 0o400);
  });
});

describe("Store", () => {
  let f: Fixture;
  beforeEach(async () => (f = await fixture()));
  afterEach(() => f.cleanup());

  it("discovers profiles and ignores what is not one", async () => {
    await addProfile(f.home, "work", { email: "w@x.io" });
    await mkdir(join(f.home, ".claude-empty"));
    await mkdir(join(f.home, ".claude-pending"));
    await writeFile(join(f.home, ".claude-pending", ".claude.json"), "{}");
    await mkdir(join(f.home, ".claude-bad name"));
    await writeFile(join(f.home, ".claude-bad name", ".credentials.json"), "{}");
    await setLive(f.home, { email: "w@x.io" });

    const profiles = await f.store.profiles();
    assert.deepEqual(
      profiles.map((profile) => [profile.id, profile.login !== null, profile.identity?.email ?? null]),
      [
        ["pending", false, null],
        ["work", true, "w@x.io"],
      ],
    );
  });

  it("saves a live login that has no profile before anything can replace it", async () => {
    await setLive(f.home, { email: "jane.doe@x.io" });
    const owner = await f.store.sync();
    assert.equal(owner?.id, "jane-doe");
    const saved = await readFile(join(f.home, ".claude-jane-doe", ".credentials.json"), "utf8");
    assert.equal(saved, await readFile(join(f.home, ".claude", ".credentials.json"), "utf8"));
    assert.equal((await stat(join(f.home, ".claude-jane-doe"))).mode & 0o777, 0o700);
    assert.equal(
      (await readJson(join(f.home, ".claude-jane-doe", ".claude.json"))).oauthAccount.emailAddress,
      "jane.doe@x.io",
    );
  });

  it("does not take a name that is already in use", async () => {
    await addProfile(f.home, "luis", { email: "other@x.io" });
    await setLive(f.home, { email: "luis@x.io" });
    assert.equal((await f.store.sync())?.id, "luis-2");
  });

  it("copies a token Claude Code renewed back into the profile", async () => {
    await addProfile(f.home, "work", {
      email: "w@x.io",
      token: "old",
      refresh: "old-r",
      expiresAt: Date.now() + 1_000,
    });
    await setLive(f.home, { email: "w@x.io", token: "new", refresh: "new-r", expiresAt: Date.now() + 2_000 });
    await f.store.sync();
    const stored = parseLogin(await readFile(join(f.home, ".claude-work", ".credentials.json"), "utf8"));
    assert.equal(stored?.refreshToken, "new-r");
  });

  it("never overwrites a newer login in the profile with an older live one", async () => {
    await addProfile(f.home, "work", { email: "w@x.io", token: "fresh", expiresAt: 9_000 });
    await setLive(f.home, { email: "w@x.io", token: "stale", expiresAt: 1_000 });
    await f.store.sync();
    const stored = parseLogin(await readFile(join(f.home, ".claude-work", ".credentials.json"), "utf8"));
    assert.equal(stored?.accessToken, "fresh");
  });

  it("recognizes the owner by refresh token when the account block is missing", async () => {
    await addProfile(f.home, "work", { email: "w@x.io", refresh: "shared" });
    await mkdir(join(f.home, ".claude"), { recursive: true });
    await writeFile(join(f.home, ".claude", ".credentials.json"), credentials({ email: "w@x.io", refresh: "shared" }));
    assert.equal((await f.store.sync())?.id, "work");
    assert.equal((await f.store.profiles()).length, 1);
  });

  it("switches by replacing the credential file and moving the account block", async () => {
    await addProfile(f.home, "home", { email: "h@x.io" });
    await addProfile(f.home, "work", { email: "w@x.io" });
    await setLive(f.home, { email: "h@x.io" }, { theme: "dark", projects: { a: 1 } });

    const result = await f.store.install("work");
    assert.equal(result.changed, true);
    assert.equal(result.from?.id, "home");
    const live = await readFile(join(f.home, ".claude", ".credentials.json"), "utf8");
    assert.equal(live, await readFile(join(f.home, ".claude-work", ".credentials.json"), "utf8"));
    assert.equal((await stat(join(f.home, ".claude", ".credentials.json"))).mode & 0o777, 0o600);
    const settings = await readJson(join(f.home, ".claude.json"));
    assert.equal(settings.oauthAccount.emailAddress, "w@x.io");
    assert.equal(settings.theme, "dark");
    assert.deepEqual(settings.projects, { a: 1 });
  });

  it("switching back restores the first login exactly, including renewals made while live", async () => {
    await addProfile(f.home, "home", { email: "h@x.io", expiresAt: 1_000 });
    await addProfile(f.home, "work", { email: "w@x.io" });
    await setLive(f.home, { email: "h@x.io", token: "renewed", expiresAt: 5_000 });
    await f.store.install("work");
    await f.store.install("home");
    const live = parseLogin(await readFile(join(f.home, ".claude", ".credentials.json"), "utf8"));
    assert.equal(live?.accessToken, "renewed");
  });

  it("keeps a config dir's MCP logins and plugin secrets across switches", async () => {
    await addProfile(f.home, "home", { email: "h@x.io" });
    await addProfile(f.home, "work", { email: "w@x.io" });
    await setLive(f.home, { email: "h@x.io" });
    const file = join(f.home, ".claude", ".credentials.json");
    const extras = {
      mcpOAuth: { "kite|1": { accessToken: "mcp-at", refreshToken: "mcp-rt" } },
      mcpOAuthClientConfig: { "kite|1": { clientSecret: "secret" } },
      pluginSecrets: { tool: { key: "value" } },
    };
    await writeFile(file, JSON.stringify({ ...(await readJson(file)), ...extras }), { mode: 0o600 });

    await f.store.install("work");
    const onWork = await readJson(file);
    assert.equal(onWork.claudeAiOauth.accessToken, "at-w@x.io");
    assert.deepEqual({ ...onWork, claudeAiOauth: undefined }, { ...extras, claudeAiOauth: undefined });

    // An MCP login made while on work stays with the dir when it switches back.
    onWork.mcpOAuth["zomato|2"] = { accessToken: "z" };
    await writeFile(file, JSON.stringify(onWork), { mode: 0o600 });
    await f.store.install("home");
    const back = await readJson(file);
    assert.equal(back.claudeAiOauth.accessToken, "at-h@x.io");
    assert.deepEqual(Object.keys(back.mcpOAuth).sort(), ["kite|1", "zomato|2"]);
  });

  it("starts an account's own config dir with its login and the live dir's fixed secrets only", async () => {
    const dir = await addProfile(f.home, "home", { email: "h@x.io" });
    // A profile saved from a live dir holds that dir's MCP logins: copied on, they would be live twice.
    const saved = join(dir, ".credentials.json");
    await writeFile(
      saved,
      JSON.stringify({ ...(await readJson(saved)), mcpOAuth: { "kite|1": { refreshToken: "x" } } }),
    );
    await setLive(f.home, { email: "w@x.io" });
    const live = join(f.home, ".claude", ".credentials.json");
    const fixed = { mcpOAuthClientConfig: { "kite|1": { clientSecret: "s" } }, pluginSecrets: { tool: { key: "v" } } };
    const liveLogins = { mcpOAuth: { "kite|1": { refreshToken: "live" } }, trustedDeviceToken: "device-w" };
    await writeFile(live, JSON.stringify({ ...(await readJson(live)), ...fixed, ...liveLogins }));
    const seat = f.store.accountSeat("home");
    const file = join(seat.dir, ".credentials.json");

    await f.store.install("home", seat, null);
    const first = await readJson(file);
    assert.equal(first.claudeAiOauth.accessToken, "at-h@x.io");
    assert.equal(first.mcpOAuth, undefined);
    assert.equal(first.trustedDeviceToken, undefined);
    assert.deepEqual(first.mcpOAuthClientConfig, fixed.mcpOAuthClientConfig);
    assert.deepEqual(first.pluginSecrets, fixed.pluginSecrets);

    // What the dir holds itself wins over the seed.
    const own = { mcpOAuth: { "zomato|2": { accessToken: "own" } }, pluginSecrets: { own: {} } };
    await writeFile(file, JSON.stringify({ ...first, ...own }));
    await f.store.install("home", seat, null);
    const again = await readJson(file);
    assert.deepEqual(again.mcpOAuth, own.mcpOAuth);
    assert.deepEqual(again.pluginSecrets, own.pluginSecrets);
  });

  it("moves the trusted device token with its login, as it belongs to the organization", async () => {
    const work = await addProfile(f.home, "work", { email: "w@x.io" });
    const home = await addProfile(f.home, "home", { email: "h@x.io" });
    await setLive(f.home, { email: "h@x.io" });
    const live = join(f.home, ".claude", ".credentials.json");
    for (const [file, device] of [
      [live, "device-h"],
      [join(home, ".credentials.json"), "device-h"],
      [join(work, ".credentials.json"), "device-w"],
    ]) {
      await writeFile(file, JSON.stringify({ ...(await readJson(file)), trustedDeviceToken: device }), { mode: 0o600 });
    }
    await f.store.install("work");
    assert.equal((await readJson(live)).trustedDeviceToken, "device-w");
    await f.store.install("home");
    assert.equal((await readJson(live)).trustedDeviceToken, "device-h");
  });

  it("adopts a newer profile login without dropping the dir's other logins", async () => {
    await addProfile(f.home, "home", { email: "h@x.io", token: "newer", expiresAt: Date.now() + 9_000_000 });
    const seat = f.store.accountSeat("home");
    await mkdir(seat.dir, { recursive: true });
    await writeFile(
      join(seat.dir, ".credentials.json"),
      JSON.stringify({ ...JSON.parse(credentials({ email: "h@x.io", token: "older" })), mcpOAuth: { "kite|1": {} } }),
    );
    await f.store.adopt(seat, "home");
    const adopted = await readJson(join(seat.dir, ".credentials.json"));
    assert.equal(adopted.claudeAiOauth.accessToken, "newer");
    assert.deepEqual(Object.keys(adopted.mcpOAuth), ["kite|1"]);
  });

  it("reports no change when asked for the account already live", async () => {
    await addProfile(f.home, "home", { email: "h@x.io" });
    await setLive(f.home, { email: "h@x.io" });
    assert.equal((await f.store.install("home")).changed, false);
  });

  it("refuses unknown, empty and malformed profiles", async () => {
    await setLive(f.home, { email: "h@x.io" });
    await mkdir(join(f.home, ".claude-pending"));
    await writeFile(join(f.home, ".claude-pending", ".claude.json"), "{}");
    await mkdir(join(f.home, ".claude-broken"));
    await writeFile(join(f.home, ".claude-broken", ".credentials.json"), "{oops");
    const code = (id: string) =>
      f.store.install(id).then(
        () => "ok",
        (error: StoreError) => error.code,
      );
    assert.equal(await code("nobody"), "unknown-account");
    assert.equal(await code("pending"), "no-login");
    assert.equal(await code("broken"), "invalid-login");
    const live = parseLogin(await readFile(join(f.home, ".claude", ".credentials.json"), "utf8"));
    assert.equal(live?.accessToken, "at-h@x.io");
  });

  it("leaves a settings file that is not JSON alone", async () => {
    await addProfile(f.home, "work", { email: "w@x.io" });
    await setLive(f.home, { email: "h@x.io" });
    await writeFile(join(f.home, ".claude.json"), "{corrupt");
    await f.store.install("work");
    assert.equal(await readFile(join(f.home, ".claude.json"), "utf8"), "{corrupt");
  });

  it("serializes concurrent switches", async () => {
    await addProfile(f.home, "a", { email: "a@x.io" });
    await addProfile(f.home, "b", { email: "b@x.io" });
    await setLive(f.home, { email: "a@x.io" });
    await Promise.all([f.store.install("b"), f.store.install("a"), f.store.install("b")]);
    const settings = await readJson(join(f.home, ".claude.json"));
    assert.equal(settings.oauthAccount.emailAddress, "b@x.io");
    assert.equal(
      parseLogin(await readFile(join(f.home, ".claude", ".credentials.json"), "utf8"))?.accessToken,
      "at-b@x.io",
    );
  });

  it("renames a profile and validates the new name", async () => {
    await addProfile(f.home, "work", { email: "w@x.io" });
    await addProfile(f.home, "home", { email: "h@x.io" });
    assert.equal(await f.store.rename("work", "Office"), "office");
    assert.deepEqual(
      (await f.store.profiles()).map((profile) => profile.id),
      ["home", "office"],
    );
    await assert.rejects(f.store.rename("office", "home"), { code: "name-taken" });
    await assert.rejects(f.store.rename("office", "../x"), { code: "invalid-name" });
    await assert.rejects(f.store.rename("nobody", "x"), { code: "unknown-account" });
  });

  it("moves a removed profile to the trash and refuses the live one", async () => {
    await addProfile(f.home, "home", { email: "h@x.io" });
    await addProfile(f.home, "work", { email: "w@x.io" });
    await setLive(f.home, { email: "h@x.io" });
    await assert.rejects(f.store.remove("home"), { code: "active-account" });
    const trash = await f.store.remove("work");
    assert.ok(trash.startsWith(join(f.home, ".local", "share", "seamless-claude-accounts", "trash", ".claude-work-")));
    assert.equal((await readJson(join(trash, ".claude.json"))).oauthAccount.emailAddress, "w@x.io");
    assert.deepEqual(
      (await f.store.profiles()).map((profile) => profile.id),
      ["home"],
    );
  });

  it("only discards profile directories in the home", async () => {
    const outside = join(f.home, "keep");
    await mkdir(outside);
    await f.store.discard(outside);
    await f.store.discard(join(f.home, ".claude"));
    assert.ok((await stat(outside)).isDirectory());
  });
});

describe("Store ownership of the default login", () => {
  let f: Fixture;
  beforeEach(async () => (f = await fixture()));
  afterEach(() => f.cleanup());

  const later = () => Date.now() + 9_000_000;

  it("sends a renewed token to its real account even when the settings name another", async () => {
    await addProfile(f.home, "home", { email: "h@x.io" });
    await addProfile(f.home, "work", { email: "w@x.io" });
    await setLive(f.home, { email: "h@x.io" });
    await f.store.sync();
    registerToken("at-h-renewed", "h@x.io");
    await writeFile(
      join(f.home, ".claude", ".credentials.json"),
      credentials({ email: "h@x.io", token: "at-h-renewed", refresh: "rt-h-2", expiresAt: later() }),
    );
    await writeFile(
      join(f.home, ".claude.json"),
      JSON.stringify({ theme: "dark", oauthAccount: accountBlock("w@x.io") }),
    );
    const owner = await f.store.sync();
    assert.equal(owner?.id, "home");
    const home = parseLogin(await readFile(join(f.home, ".claude-home", ".credentials.json"), "utf8"));
    const work = parseLogin(await readFile(join(f.home, ".claude-work", ".credentials.json"), "utf8"));
    assert.equal(home?.accessToken, "at-h-renewed");
    assert.equal(work?.accessToken, "at-w@x.io");
    const settings = await readJson(join(f.home, ".claude.json"));
    assert.equal(settings.oauthAccount.emailAddress, "h@x.io");
    assert.equal(settings.theme, "dark");
  });

  it("copies nothing when neither Anthropic nor the settings can say whose a new token is", async () => {
    await addProfile(f.home, "home", { email: "h@x.io" });
    await setLive(f.home, { email: "h@x.io" });
    await f.store.sync();
    await writeFile(
      join(f.home, ".claude", ".credentials.json"),
      JSON.stringify({ claudeAiOauth: { accessToken: "mystery", refreshToken: "rt-mystery", expiresAt: later() } }),
    );
    await writeFile(join(f.home, ".claude.json"), JSON.stringify({ theme: "dark" }));
    assert.equal(await f.store.sync(), null);
    const home = parseLogin(await readFile(join(f.home, ".claude-home", ".credentials.json"), "utf8"));
    assert.equal(home?.accessToken, "at-h@x.io");
    assert.deepEqual(
      (await f.store.profiles()).map((profile) => profile.id),
      ["home"],
    );
  });

  it("saves a login rotated while offline and since expired, going by the account block", async () => {
    await addProfile(f.home, "home", { email: "h@x.io", expiresAt: 1_000 });
    await addProfile(f.home, "work", { email: "w@x.io" });
    await setLive(f.home, { email: "h@x.io", expiresAt: 1_000 });
    await f.store.sync();
    await writeFile(
      join(f.home, ".claude", ".credentials.json"),
      JSON.stringify({ claudeAiOauth: { accessToken: "unreachable", refreshToken: "rt-h-9", expiresAt: 2_000 } }),
    );
    assert.equal((await f.store.sync())?.id, "home");
    const home = parseLogin(await readFile(join(f.home, ".claude-home", ".credentials.json"), "utf8"));
    assert.equal(home?.refreshToken, "rt-h-9");
  });

  // Two organizations of one person: profiles "one" and "two" share the account and the address.
  const block = (organizationUuid: string) => ({ emailAddress: "p@x.io", accountUuid: "uuid-p", organizationUuid });
  const twoOrganizations = async () => {
    for (const id of ["one", "two"]) {
      const dir = join(f.home, `.claude-${id}`);
      await mkdir(dir, { recursive: true });
      const login = { accessToken: `at-${id}`, refreshToken: `rt-${id}`, expiresAt: later() };
      await writeFile(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: login }));
      await writeFile(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: block(`org-${id}`) }));
    }
  };
  const live = async (login: { accessToken: string; refreshToken: string }, organization: string) => {
    await mkdir(join(f.home, ".claude"), { recursive: true });
    const oauth = { ...login, expiresAt: later() };
    await writeFile(join(f.home, ".claude", ".credentials.json"), JSON.stringify({ claudeAiOauth: oauth }));
    await writeFile(join(f.home, ".claude.json"), JSON.stringify({ oauthAccount: block(organization) }));
  };
  // A token Anthropic cannot place, as when the profile endpoint is unreachable.
  const rotated = { accessToken: "unreachable", refreshToken: "rt-rotated" };
  const savedRefresh = async (id: string) =>
    parseLogin(await readFile(join(f.home, `.claude-${id}`, ".credentials.json"), "utf8"))?.refreshToken;

  it("does not let the account block alone choose between two organizations of one person", async () => {
    await twoOrganizations();
    // A new login nobody has seen here, and settings naming org one.
    await live(rotated, "org-one");
    assert.equal(await f.store.sync(), null);
    assert.equal(await savedRefresh("one"), "rt-one");
  });

  it("follows the account block between organizations when the last owner here agrees", async () => {
    await twoOrganizations();
    await live({ accessToken: "at-one", refreshToken: "rt-one" }, "org-one");
    assert.equal((await f.store.sync())?.id, "one");
    // Claude Code renews org one's token while Anthropic cannot be asked.
    await live(rotated, "org-one");
    assert.equal((await f.store.sync())?.id, "one");
    assert.equal(await savedRefresh("one"), "rt-rotated");
  });

  it("copies nothing when the account block names another organization than the last owner", async () => {
    await twoOrganizations();
    await live({ accessToken: "at-two", refreshToken: "rt-two" }, "org-two");
    assert.equal((await f.store.sync())?.id, "two");
    // A switch cut short, or a racing settings write, left the settings naming org one.
    await live(rotated, "org-one");
    assert.equal(await f.store.sync(), null);
    assert.equal(await savedRefresh("one"), "rt-one");
    assert.equal(await savedRefresh("two"), "rt-two");
  });

  it("corrects settings that name the other organization of the same person", async () => {
    await twoOrganizations();
    await live({ accessToken: "at-two", refreshToken: "rt-two" }, "org-one");
    assert.equal((await f.store.sync())?.id, "two");
    assert.equal((await readJson(join(f.home, ".claude.json"))).oauthAccount.organizationUuid, "org-two");
  });

  it("copies nothing after a switch between organizations is cut short", async () => {
    await twoOrganizations();
    await live({ accessToken: "at-one", refreshToken: "rt-one" }, "org-one");
    await f.store.sync();
    const file = join(f.home, ".claude", ".credentials.json");
    // The plugin dies right after writing org two's login, before the settings name it.
    const killed = async () => {
      throw new Error("killed");
    };
    await assert.rejects(
      afterNextWriteTo(file, killed, () => f.store.install("two")),
      /killed/,
    );
    // Org two's token is renewed while Anthropic cannot be asked.
    await writeFile(file, JSON.stringify({ claudeAiOauth: { ...rotated, expiresAt: later() } }));
    assert.equal(await f.store.sync(), null);
    assert.equal(await savedRefresh("one"), "rt-one");
  });

  it("keeps a switch when another write lands beside the new login", async () => {
    await addProfile(f.home, "home", { email: "h@x.io" });
    await addProfile(f.home, "work", { email: "w@x.io" });
    await setLive(f.home, { email: "h@x.io" });
    const file = join(f.home, ".claude", ".credentials.json");
    // Claude Code saves an MCP login into the file right after the switch wrote it.
    const mcpLogin = async () => {
      await writeFile(file, JSON.stringify({ ...(await readJson(file)), mcpOAuth: { "kite|1": {} } }));
    };
    const result = await afterNextWriteTo(file, mcpLogin, () => f.store.install("work"));
    assert.equal(result.changed, true);
    assert.equal((await readJson(file)).claudeAiOauth.accessToken, "at-w@x.io");
    assert.equal((await readJson(join(f.home, ".claude.json"))).oauthAccount.emailAddress, "w@x.io");
  });

  it("puts the old account back when its renewal overwrote the switch", async () => {
    await addProfile(f.home, "home", { email: "h@x.io" });
    await addProfile(f.home, "work", { email: "w@x.io" });
    await setLive(f.home, { email: "h@x.io" });
    const file = join(f.home, ".claude", ".credentials.json");
    const renewal = () => writeFile(file, credentials({ email: "h@x.io", token: "at-h-2", refresh: "rt-h-2" }));
    await assert.rejects(
      afterNextWriteTo(file, renewal, () => f.store.install("work")),
      (error: unknown) => error instanceof StoreError && error.code === "invalid-login",
    );
    assert.equal((await readJson(join(f.home, ".claude.json"))).oauthAccount.emailAddress, "h@x.io");
    assert.equal((await f.store.sync())?.id, "home");
    assert.equal(
      (await readJson(join(f.home, ".claude-home", ".credentials.json"))).claudeAiOauth.refreshToken,
      "rt-h-2",
    );
  });

  it("keeps a switch when the incoming account renewed its token at once", async () => {
    await addProfile(f.home, "home", { email: "h@x.io" });
    await addProfile(f.home, "work", { email: "w@x.io" });
    await setLive(f.home, { email: "h@x.io" });
    const file = join(f.home, ".claude", ".credentials.json");
    // A chat on the switched dir renews work's stored token the moment it reads it.
    const renewal = () => writeFile(file, credentials({ email: "w@x.io", token: "at-w-2", refresh: "rt-w-2" }));
    const result = await afterNextWriteTo(file, renewal, () => f.store.install("work"));
    assert.equal(result.changed, true);
    assert.equal((await readJson(join(f.home, ".claude.json"))).oauthAccount.emailAddress, "w@x.io");
    assert.equal((await f.store.sync())?.id, "work");
  });

  it("forgets the last owner when nobody can tell whose renewal replaced a switch", async () => {
    await twoOrganizations();
    await live({ accessToken: "at-one", refreshToken: "rt-one" }, "org-one");
    await f.store.sync();
    const file = join(f.home, ".claude", ".credentials.json");
    const unknown = () => writeFile(file, JSON.stringify({ claudeAiOauth: { ...rotated, expiresAt: later() } }));
    await assert.rejects(afterNextWriteTo(file, unknown, () => f.store.install("two")));
    assert.equal(await f.store.sync(), null);
    assert.equal(await savedRefresh("one"), "rt-one");
    assert.equal(await savedRefresh("two"), "rt-two");
  });

  it("keeps an account signed in by hand while offline as a new profile", async () => {
    await addProfile(f.home, "home", { email: "h@x.io" });
    await setLive(f.home, { email: "h@x.io" });
    await f.store.sync();
    await writeFile(
      join(f.home, ".claude", ".credentials.json"),
      JSON.stringify({ claudeAiOauth: { accessToken: "new-offline", refreshToken: "rt-new", expiresAt: later() } }),
    );
    await writeFile(join(f.home, ".claude.json"), JSON.stringify({ oauthAccount: accountBlock("new.person@x.io") }));
    assert.equal((await f.store.sync())?.id, "new-person");
    const saved = parseLogin(await readFile(join(f.home, ".claude-new-person", ".credentials.json"), "utf8"));
    assert.equal(saved?.accessToken, "new-offline");
  });

  it("recognizes a profile whose block lacks the organization", async () => {
    await mkdir(join(f.home, ".claude-old"), { recursive: true });
    await writeFile(join(f.home, ".claude-old", ".credentials.json"), credentials({ email: "o@x.io" }));
    await writeFile(
      join(f.home, ".claude-old", ".claude.json"),
      JSON.stringify({ oauthAccount: { emailAddress: "o@x.io", accountUuid: "uuid-o@x.io" } }),
    );
    registerToken("at-o-renewed", "o@x.io");
    await mkdir(join(f.home, ".claude"), { recursive: true });
    await writeFile(
      join(f.home, ".claude", ".credentials.json"),
      credentials({ email: "o@x.io", token: "at-o-renewed", refresh: "rt-o-2", expiresAt: later() }),
    );
    assert.equal((await f.store.sync())?.id, "old");
    assert.deepEqual(
      (await f.store.profiles()).map((profile) => profile.id),
      ["old"],
    );
  });

  it("keeps a copy of a login nobody can place before replacing it", async () => {
    await addProfile(f.home, "work", { email: "w@x.io" });
    await mkdir(join(f.home, ".claude"), { recursive: true });
    await writeFile(
      join(f.home, ".claude", ".credentials.json"),
      JSON.stringify({ claudeAiOauth: { accessToken: "orphan", refreshToken: "rt-orphan", expiresAt: later() } }),
    );
    await f.store.install("work");
    const trash = join(f.home, ".local", "share", "seamless-claude-accounts", "trash");
    const copies = await readdir(trash);
    assert.equal(copies.length, 1);
    assert.equal(parseLogin(await readFile(join(trash, copies[0]!), "utf8"))?.accessToken, "orphan");
  });

  it("prefers the profile that matches the account exactly", async () => {
    await mkdir(join(f.home, ".claude-a"), { recursive: true });
    await writeFile(join(f.home, ".claude-a", ".credentials.json"), credentials({ email: "x@x.io", token: "a-tok" }));
    await writeFile(
      join(f.home, ".claude-a", ".claude.json"),
      JSON.stringify({ oauthAccount: { emailAddress: "x@x.io", accountUuid: "uuid-b@x.io" } }),
    );
    await addProfile(f.home, "b", { email: "b@x.io" });
    registerToken("b-renewed", "b@x.io");
    await mkdir(join(f.home, ".claude"), { recursive: true });
    await writeFile(
      join(f.home, ".claude", ".credentials.json"),
      credentials({ email: "b@x.io", token: "b-renewed", refresh: "rt-b-2", expiresAt: later() }),
    );
    assert.equal((await f.store.sync())?.id, "b");
  });

  it("names a hand sign-in after Anthropic's answer so later renewals find it", async () => {
    await addProfile(f.home, "home", { email: "h@x.io" });
    await setLive(f.home, { email: "h@x.io" });
    await f.store.sync();
    registerToken("bob-1", "bob@x.io");
    await writeFile(
      join(f.home, ".claude", ".credentials.json"),
      credentials({ email: "bob@x.io", token: "bob-1", refresh: "rt-bob-1", expiresAt: later() }),
    );
    assert.equal((await f.store.sync())?.id, "bob");
    registerToken("bob-2", "bob@x.io");
    await writeFile(
      join(f.home, ".claude", ".credentials.json"),
      credentials({ email: "bob@x.io", token: "bob-2", refresh: "rt-bob-2", expiresAt: later() + 1 }),
    );
    await writeFile(join(f.home, ".claude-bob", "unrelated"), "");
    assert.equal((await f.store.sync())?.id, "bob");
    assert.deepEqual(
      (await f.store.profiles()).map((profile) => profile.id),
      ["bob", "home"],
    );
  });

  it("leaves the settings alone when they name the same account with other fields", async () => {
    await addProfile(f.home, "home", { email: "h@x.io" });
    await setLive(f.home, { email: "h@x.io" });
    const richer = { ...accountBlock("h@x.io"), organizationName: "Home", seatTier: "max" };
    await writeFile(join(f.home, ".claude.json"), JSON.stringify({ oauthAccount: richer }));
    await f.store.sync();
    assert.equal((await readJson(join(f.home, ".claude.json"))).oauthAccount.seatTier, "max");
  });

  it("keeps knowing the owner after a rename", async () => {
    await addProfile(f.home, "home", { email: "h@x.io" });
    await addProfile(f.home, "work", { email: "w@x.io" });
    await setLive(f.home, { email: "h@x.io" });
    await f.store.install("work");
    await f.store.rename("work", "office");
    await writeFile(join(f.home, ".claude.json"), JSON.stringify({ oauthAccount: accountBlock("h@x.io") }));
    assert.equal((await f.store.sync())?.id, "office");
  });
});
