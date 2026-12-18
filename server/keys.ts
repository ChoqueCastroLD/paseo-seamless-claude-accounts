import { unlink, lstat, mkdir, readFile, readlink, symlink } from "node:fs/promises";
import { join } from "node:path";
import { writeAtomic, type StorePaths } from "./store.ts";
import type { Provider } from "../shared/routes.ts";

// A provider's key belongs to its CLI. Only the directory name crosses the hook boundary.
// Keep these homes outside .claude-* (the subscription profile discovery pattern).
const directory = (paths: StorePaths, provider: Provider) => join(paths.data, "keys", provider);
const file = (provider: Provider) => (provider === "claude" ? "api-key" : "auth.json");
const authOverrides = [
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_SECURESTORAGE_CONFIG_DIR",
];
const valid = (value: unknown): value is string => typeof value === "string" && /^sk-[A-Za-z0-9_-]{12,}$/.test(value);

async function privateDirectory(path: string) {
  const info = await lstat(path);
  return (
    info.isDirectory() && (info.mode & 0o077) === 0 && (process.getuid === undefined || info.uid === process.getuid())
  );
}

export function validKey(provider: Provider, input: string) {
  const key = input.trim();
  return key.length <= 4096 && valid(key) && (provider === "claude") === key.startsWith("sk-ant-");
}

export async function removeKey(paths: StorePaths, provider: Provider) {
  if (!(await hasKey(paths, provider))) throw new Error("Key unavailable.");
  await unlink(join(directory(paths, provider), file(provider)));
}

export async function saveKey(paths: StorePaths, provider: Provider, input: string) {
  const key = input.trim();
  if (!validKey(provider, key)) throw new Error("Check the provider and key format.");
  const dir = directory(paths, provider);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await privateDirectory(dir))) throw new Error("The key directory must be private (0700).");
  const body = provider === "claude" ? key : JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: key });
  await writeAtomic(join(dir, file(provider)), body + "\n");
}

export async function hasKey(paths: StorePaths, provider: Provider): Promise<boolean> {
  try {
    const dir = directory(paths, provider);
    if (!(await privateDirectory(dir))) return false;
    const path = join(dir, file(provider));
    const info = await lstat(path);
    if (
      !info.isFile() ||
      info.size > 8192 ||
      (info.mode & 0o077) !== 0 ||
      (process.getuid && info.uid !== process.getuid())
    )
      return false;
    const body = (await readFile(path, "utf8")).trim();
    if (provider === "claude") return valid(body) && body.startsWith("sk-ant-");
    const auth = JSON.parse(body) as Record<string, unknown>;
    return (
      auth.auth_mode === "apikey" &&
      !auth.tokens &&
      valid(auth.OPENAI_API_KEY) &&
      !auth.OPENAI_API_KEY.startsWith("sk-ant-")
    );
  } catch {
    return false;
  }
}

async function linkShared(base: string, dir: string, names: string[]) {
  for (const name of names) {
    const target = join(base, name);
    const path = join(dir, name);
    if (!(await lstat(target).catch(() => null))) continue;
    try {
      await symlink(target, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || (await readlink(path).catch(() => null)) !== target)
        throw new Error("Could not share " + name + " with the isolated key profile.", { cause: error });
    }
  }
}

async function settings(path: string) {
  const raw = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "{}";
    throw error;
  });
  return JSON.parse(raw) as Record<string, unknown>;
}

// The CLI must find the original transcript on a reload in either direction. In
// particular, never symlink auth.json, .credentials.json or their refresh locks.
export async function keyEnvironment(
  paths: StorePaths,
  provider: Provider,
  env: Record<string, string | undefined>,
): Promise<Record<string, string>> {
  if (!(await hasKey(paths, provider))) throw new Error("Missing or insecure API key. Check Accounts.");
  const dir = directory(paths, provider);
  if (provider === "codex") return codexEnvironment(paths, dir, env);
  const credentials = await settings(join(dir, ".credentials.json"));
  if (credentials.claudeAiOauth) throw new Error("Unexpected subscription in the Claude API key profile.");
  const user = await settings(join(paths.live, "settings.json"));
  const overrides = (user.env ?? {}) as Record<string, unknown>;
  if (
    authOverrides.some((k) => env[k] || overrides[k]) ||
    (env.CLAUDE_CONFIG_DIR && env.CLAUDE_CONFIG_DIR !== paths.live)
  )
    throw new Error("Conflicting Claude authentication settings.");
  await mkdir(join(paths.live, "projects"), { recursive: true, mode: 0o700 });
  await linkShared(paths.live, dir, [
    "projects",
    "skills",
    "plugins",
    "rules",
    "CLAUDE.md",
    "agents",
    "commands",
    "hooks",
    "plans",
    "todos",
    "tasks",
    "output-styles",
  ]);

  // Quoted absolute path. The helper keeps the key out of argv, session env and child shells.
  const path = join(dir, file(provider)).replaceAll("'", "'\\''");
  await writeAtomic(join(dir, "settings.json"), JSON.stringify({ ...user, apiKeyHelper: "/bin/cat '" + path + "'" }));
  return { CLAUDE_CONFIG_DIR: dir };
}

export async function codexEnvironment(paths: StorePaths, dir: string, env: Record<string, string | undefined>) {
  const base = paths.codex;
  if (env.CODEX_HOME && env.CODEX_HOME !== base) throw new Error("Conflicting Codex profile.");
  if (env.CODEX_API_KEY || env.OPENAI_API_KEY || env.CODEX_ACCESS_TOKEN || env.OPENAI_BASE_URL)
    throw new Error("Conflicting Codex authentication settings.");
  await mkdir(join(base, "sessions"), { recursive: true, mode: 0o700 });
  await linkShared(base, dir, [
    "sessions",
    "archived_sessions",
    "skills",
    "rules",
    "hooks.json",
    "plugins",
    "AGENTS.md",
    "prompts",
  ]);
  const config = await readFile(join(base, "config.toml"), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  const store = /^\s*cli_auth_credentials_store\s*=\s*["']file["'][ \t]*(?:#.*)?$/m;
  if (
    /^\s*["']?(?:model_provider|openai_base_url|forced_login_method|cli_auth_credentials_store)["']?\s*=/m.test(
      config.replace(store, ""),
    )
  )
    throw new Error("Codex API profiles require the default OpenAI provider and file authentication.");
  await writeAtomic(
    join(dir, "config.toml"),
    store.test(config) ? config : 'cli_auth_credentials_store = "file"\n' + config,
  );
  return { CODEX_HOME: dir };
}
