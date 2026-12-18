import { join } from "node:path";
import { lstat, mkdir, readdir, readFile, unlink } from "node:fs/promises";
import { PROFILE_NAME } from "../shared/names.ts";
import { accountRoute, namedId, profileName } from "../shared/priority.ts";
import { providers, providerOf } from "../shared/routes.ts";
import { hasKey, codexEnvironment, keyEnvironment } from "./keys.ts";
import type { StorePaths } from "./store.ts";

async function privateDir(dir: string, create: boolean) {
  if (create) await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.mode & 0o077 || (process.getuid && info.uid !== process.getuid()))
    throw new Error("Insecure profile directory.");
}

// A display name never becomes an arbitrary path. Each named slot has its own
// CLI home for each kind of login. Existing anonymous keys keep their paths.
export async function profilePaths(paths: StorePaths, profile?: string, create = false) {
  if (profile === undefined) return paths;
  if (!PROFILE_NAME.test(profile)) throw new Error("Invalid profile.");
  const base = join(paths.data, "profiles"),
    data = join(base, profile);
  await privateDir(base, create);
  await privateDir(data, create);
  return { ...paths, data, codex: join(data, "codex") };
}

export async function subscription(dir: string) {
  const raw = await readFile(join(dir, "auth.json"), "utf8");
  const auth = JSON.parse(raw);
  if (
    (auth.auth_mode && auth.auth_mode !== "chatgpt") ||
    auth.OPENAI_API_KEY ||
    typeof auth.tokens?.access_token !== "string" ||
    !auth.tokens.access_token
  )
    throw new Error("Expected a ChatGPT login.");
  return raw;
}
export async function codexConnected(paths: StorePaths) {
  return subscription(paths.codex).then(
    () => true,
    () => false,
  );
}

export async function namedProfiles(paths: StorePaths) {
  const base = join(paths.data, "profiles");
  const names = await readdir(base, { withFileTypes: true }).catch(() => []);
  const ids: string[] = [];
  for (const item of names) {
    if (!item.isDirectory() || !PROFILE_NAME.test(item.name)) continue;
    const slot = await profilePaths(paths, item.name).catch(() => null);
    if (!slot) continue;
    if (await codexConnected(slot)) ids.push(namedId("codex", item.name));
    for (const p of providers) {
      if (await hasKey(slot, p)) ids.push(namedId(p === "claude" ? "claude-key" : "codex-key", item.name));
    }
  }
  return ids.sort();
}
export async function readyProfile(paths: StorePaths, id: string) {
  const route = accountRoute(id);
  if (route === "claude") return false;
  const slot = await profilePaths(paths, profileName(id)).catch(() => null);
  return slot !== null && (route === "codex" ? await codexConnected(slot) : await hasKey(slot, providerOf(route)));
}

export async function environmentFor(paths: StorePaths, id: string, env: Record<string, string | undefined>) {
  const route = accountRoute(id);
  const name = profileName(id);
  const slot = await profilePaths(paths, name);
  if (route === "codex" && name) {
    await privateDir(slot.codex, false);
    await subscription(slot.codex);
    return codexEnvironment(paths, slot.codex, env);
  }
  if (route !== "codex-key" && route !== "claude-key") throw new Error("Invalid account.");
  return keyEnvironment({ ...slot, codex: paths.codex }, providerOf(route), env);
}

export async function removeSubscription(paths: StorePaths, profile: string) {
  const dir = (await profilePaths(paths, profile)).codex;
  await privateDir(dir, false);
  await unlink(join(dir, "auth.json"));
}

export async function prepareSubscription(paths: StorePaths, profile?: string) {
  const slot = await profilePaths(paths, profile, true);
  if (profile) await privateDir(slot.codex, true);
  else await mkdir(slot.codex, { recursive: true, mode: 0o700 });
  return slot.codex;
}
