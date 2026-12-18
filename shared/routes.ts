export const providers = ["claude", "codex"] as const;
export type Provider = (typeof providers)[number];
export const routes = ["claude", "codex", "claude-key", "codex-key"] as const;
export type Route = (typeof routes)[number];
export const historyKey = "seamless-claude-accounts.history";
export const priorityKey = "seamless-claude-accounts.priority";
export const billingKey = "seamless-claude-accounts.api";
export function providerOf(route: Route): Provider {
  return route === "claude" || route === "claude-key" ? "claude" : "codex";
}
export function routeOf(agent: {
  provider: string;
  metadata?: Readonly<Record<string, unknown>> | null;
}): Route | null {
  const p = agent.provider;
  if (p !== "claude" && p !== "codex") return null;
  return agent.metadata?.[billingKey] === p ? `${p}-key` : p;
}
