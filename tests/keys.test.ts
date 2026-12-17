import assert from "node:assert/strict";
import { chmod, mkdir, readFile, realpath, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { hasKey, keyEnvironment, saveKey } from "../server/keys.ts";
import { fixture, readJson } from "./helpers.ts";

for (const provider of ["claude", "codex"] as const) {
  const isClaude = provider === "claude";
  const dummy = isClaude ? "sk-ant-test-fake-00000" : "sk-test-fake-other-00000";
  test(provider + " keeps API credentials private and resumes the original transcripts", async (t) => {
    const f = await fixture();
    t.after(f.cleanup);
    const paths = f.store.paths;
    const original = join(f.home, isClaude ? ".claude" : ".codex");
    const sessions = isClaude ? "projects" : "sessions";
    await mkdir(join(original, sessions), { recursive: true });
    const oauth = join(original, isClaude ? ".credentials.json" : "auth.json");
    await writeFile(oauth, "OAuth marker");
    await writeFile(join(original, sessions, "turn"), "keep this");
    await writeFile(join(original, "settings.json"), JSON.stringify({ language: "english" }));
    assert.equal(await hasKey(paths, provider), false);
    await saveKey(paths, provider, dummy + "\n");
    assert.equal(await hasKey(paths, provider), true);
    const env = await keyEnvironment(paths, provider, {});
    const dir = env[isClaude ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"];
    assert.deepEqual(Object.values(env), [dir]);
    assert.equal(JSON.stringify(env).includes(dummy), false);
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
    assert.equal(await realpath(join(dir, sessions)), join(original, sessions));
    assert.equal(await readFile(join(dir, sessions, "turn"), "utf8"), "keep this");
    const secret = join(dir, isClaude ? "api-key" : "auth.json");
    assert.equal((await stat(secret)).mode & 0o777, 0o600);
    if (isClaude) {
      const settings = await readJson(join(dir, "settings.json"));
      assert.equal(settings.language, "english");
      assert.ok(settings.apiKeyHelper.includes(secret));
      assert.ok(!settings.apiKeyHelper.includes(dummy));
    } else {
      assert.deepEqual(await readJson(secret), { auth_mode: "apikey", OPENAI_API_KEY: dummy });
    }
    await saveKey(paths, provider, dummy + "-rotated");
    assert.deepEqual(await keyEnvironment(paths, provider, {}), env);
    assert.equal(await readFile(oauth, "utf8"), "OAuth marker");
    await chmod(secret, 0o644);
    assert.equal(await hasKey(paths, provider), false);
    await assert.rejects(keyEnvironment(paths, provider, {}));
  });

  test(provider + " rejects mixed auth sources, wrong providers and symlinked profiles", async (t) => {
    const f = await fixture();
    t.after(f.cleanup);
    const paths = f.store.paths;
    await assert.rejects(saveKey(paths, isClaude ? "codex" : "claude", dummy));
    await assert.rejects(saveKey(paths, provider, dummy + "\n" + dummy));
    const parent = join(paths.data, "keys");
    await mkdir(parent, { recursive: true, mode: 0o700 });
    await symlink(f.home, join(parent, provider));
    await assert.rejects(saveKey(paths, provider, dummy));
    assert.equal(await hasKey(paths, provider), false);
  });
}

test("a custom endpoint cannot silently capture the key", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  const paths = f.store.paths;
  await saveKey(paths, "claude", "sk-ant-test-fake-00000");
  await assert.rejects(keyEnvironment(paths, "claude", { ANTHROPIC_BASE_URL: "https://example.invalid" }));
  await saveKey(paths, "codex", "sk-test-fake-other-00000");
  await assert.rejects(keyEnvironment(paths, "codex", { OPENAI_API_KEY: "other" }));
  await assert.rejects(keyEnvironment(paths, "codex", { OPENAI_BASE_URL: "https://example.invalid" }));
});

test("Codex respects file storage and refuses alternate login or endpoint configuration", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  const paths = f.store.paths;
  await saveKey(paths, "codex", "sk-test-fake-other-00000");
  await mkdir(paths.codex, { recursive: true });
  const config = join(paths.codex, "config.toml");
  const content = 'cli_auth_credentials_store = "file" # keep this\nmodel = "example"';
  await writeFile(config, content);
  const { CODEX_HOME } = await keyEnvironment(paths, "codex", {});
  assert.equal(await readFile(join(CODEX_HOME, "config.toml"), "utf8"), content);
  for (const setting of [
    'cli_auth_credentials_store="keyring"',
    '"openai_base_url" = "https://example.invalid"',
    'model_provider = "custom"',
  ]) {
    await writeFile(config, setting);
    await assert.rejects(keyEnvironment(paths, "codex", {}));
  }
});

test("Claude blocks accidental OAuth login inside its API profile", async (t) => {
  const f = await fixture();
  t.after(f.cleanup);
  const paths = f.store.paths;
  await saveKey(paths, "claude", "sk-ant-test-fake-00000");
  const { CLAUDE_CONFIG_DIR } = await keyEnvironment(paths, "claude", {});
  await writeFile(join(CLAUDE_CONFIG_DIR, ".credentials.json"), JSON.stringify({ claudeAiOauth: {} }));
  await assert.rejects(keyEnvironment(paths, "claude", {}));
});
