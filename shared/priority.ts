import { PROFILE_NAME } from "./names.ts";
import { providers, routeOf, type Provider, type Route } from "./routes.ts";

// '@' isn't a valid character in Claude profile slugs.
export const codexPlan = "@codex";
export const keyId = (provider: Provider) => "@" + provider + "-key";
export const profileKey = "seamless-claude-accounts.profile";
export function profileName(id: string) {
  const [kind, ...rest] = id.split("/");
  const name = rest[0];
  return rest.length === 1 && [codexPlan, keyId("claude"), keyId("codex")].includes(kind) && PROFILE_NAME.test(name)
    ? name
    : undefined;
}
export function namedId(route: Route, profile?: string) {
  if (profile !== undefined && (!PROFILE_NAME.test(profile) || route === "claude")) throw new Error("Invalid profile.");
  return "@" + route + (profile ? "/" + profile : "");
}
export function accountOf(agent: Parameters<typeof routeOf>[0]) {
  const route = routeOf(agent);
  if (!route || route === "claude") return null;
  const id = agent.metadata?.[profileKey];
  if (typeof id === "string" && profileName(id) && accountRoute(id) === route) return id;
  return namedId(route);
}
export function accountRoute(id: string): Route {
  if (profileName(id)) id = id.split("/")[0];
  if (id === codexPlan) return "codex";
  if (id === keyId("claude")) return "claude-key";
  if (id === keyId("codex")) return "codex-key";
  return "claude";
}
export function metered(id: string) {
  return accountRoute(id).endsWith("-key");
}

export function priority(order: readonly string[], ids: readonly string[]) {
  const present = new Set(ids);
  // Keep every explicit move, even a paid key above a plan. Newly discovered
  // subscriptions go ahead of trailing fallback keys. New keys go last.
  const sorted = [...new Set(order.filter((id) => present.has(id)))];
  const added = [...present].filter((id) => !sorted.includes(id));
  let end = sorted.length;
  while (end > 0 && metered(sorted[end - 1])) end--;
  sorted.splice(end, 0, ...added.filter((id) => !metered(id)));
  return [...sorted, ...added.filter(metered)];
}

export function configured(plans: string[], connected: boolean, keys: Record<Provider, boolean>) {
  return [...plans, ...(connected ? [codexPlan] : []), ...providers.filter((p) => keys[p]).map(keyId)];
}
