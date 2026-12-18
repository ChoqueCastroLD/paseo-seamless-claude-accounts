import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import type { UsageReportEntry } from "@getpaseo/protocol/messages";
import type { CodexUsage } from "../shared/contracts.ts";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { Provider } from "../shared/routes.ts";

// Only depend on the host protocol in a shipped plugin. The contract test
// checks these operations against the installed SDK during development.
export interface HostClient {
  connect(): Promise<void>;
  close(): Promise<void>;
  getLastServerInfoMessage(): { serverId: string } | null;
  switchAgentProvider(
    id: string,
    input: ModelChoice & { provider: Provider; text: string; messageId: string },
  ): Promise<{ deliveryStatus?: "queued"; agent?: { provider: string } }>;
  withdrawAgentQueueItem(id: string, messageId: string): Promise<{ withdrawn: boolean }>;
  listUsageReports(options?: { reportIds: string[]; forceRefresh: boolean }): Promise<{ reports: UsageReportEntry[] }>;
}

// The 0.21 plugin facade lacks switchAgentProvider and per-report usage timestamps.
// Use the daemon's own installed SDK and local transport. Never accept an address,
// credentials or a provider command from an RPC caller.
export function localTarget(listen: string) {
  const port = /^(?:127\.0\.0\.1|0\.0\.0\.0|localhost|\[::1?\]):(\d{1,5})$/.exec(listen)?.[1];
  if (!port || Number(port) > 65535 || Number(port) === 0) throw new Error("Paseo requires a local TCP listener.");
  return (listen.startsWith("[") ? "[::1]:" : "127.0.0.1:") + port;
}

export async function withHost<T>(run: (client: HostClient) => Promise<T>): Promise<T> {
  const root = process.env.PASEO_HOME || join(homedir(), ".paseo");
  const pid = JSON.parse(await readFile(join(root, "paseo.pid"), "utf8")) as { listen: string; serverId: string };
  if (!pid.serverId) throw new Error("Missing Paseo server ID.");
  const sdk = createRequire(process.argv[1])("@getpaseo/client/node/lean") as {
    createLeanHostClient(
      address: string,
      options: {
        clientId: string;
        clientType: "cli";
        reconnect: { enabled: false };
        localCredential: () => Promise<string>;
      },
    ): HostClient;
  };
  const client = sdk.createLeanHostClient(localTarget(pid.listen), {
    clientId: "seamless-" + randomUUID(),
    clientType: "cli",
    reconnect: { enabled: false },
    localCredential: async () => (await readFile(join(root, "local-credential"), "utf8")).trim(),
  });
  try {
    await client.connect();
    if (client.getLastServerInfoMessage()?.serverId !== pid.serverId) throw new Error("Paseo host changed.");
    return await run(client);
  } finally {
    await client.close();
  }
}

// A timer after a plugin reload has no live hook context. Reconnect to this
// daemon only while a previously stopped turn needs checking.
export function withPaseo(run: (paseo: PluginHandlerContext["paseo"]) => Promise<void>) {
  return withHost(async (client) => {
    const sdk = createRequire(process.argv[1])("@getpaseo/client") as {
      createPaseoApi(client: HostClient): PluginHandlerContext["paseo"];
    };
    await run(sdk.createPaseoApi(client));
  });
}

export interface ModelChoice {
  model?: string;
  thinkingOptionId?: string;
}

export async function moveChat(agentId: string, provider: Provider, text: string, choice: ModelChoice) {
  return withHost(async (client) => {
    const messageId = randomUUID();
    const result = await client.switchAgentProvider(agentId, { provider, text, messageId, ...choice });
    if (result.deliveryStatus === "queued") {
      // Another send won the race. Cancel just our own queued request. If it is
      // already dispatching, keep its billing selection and never send it again.
      const canceled = await client.withdrawAgentQueueItem(agentId, messageId).catch(() => null);
      if (!canceled?.withdrawn) return "queued" as const;
    }
    if (result.agent?.provider !== provider) throw new Error("Switch not confirmed.");
    return "ok" as const;
  });
}

export function codexReading(reports: UsageReportEntry[]): CodexUsage | null {
  const matches = reports.filter((r) => r.sourceId === "codex");
  if (matches.length !== 1) return null; // never present another store's account as the CLI login
  const { report, fetchedAt, successfulAt } = matches[0];
  if (report.status !== "available") return null;
  return {
    fetchedAt: successfulAt ?? fetchedAt,
    plan: report.planLabel ?? null,
    windows: report.windows.flatMap((w) =>
      w.usedPct == null
        ? []
        : [{ id: w.id, label: w.label, percent: w.usedPct, resetsAt: w.resetsAt ?? null, summary: w.summary === true }],
    ),
    balances: (report.balances ?? []).map((b) => ({
      id: b.id,
      label: b.label,
      unit: b.unit,
      used: b.used ?? null,
      remaining: b.remaining ?? null,
      limit: b.limit ?? null,
    })),
  };
}

export async function readCodex(force: boolean) {
  return withHost(async (client) => {
    let { reports } = await client.listUsageReports();
    const ids = reports.filter((r) => r.sourceId === "codex").map((r) => r.id);
    if (force && ids.length) ({ reports } = await client.listUsageReports({ reportIds: ids, forceRefresh: true }));
    return codexReading(reports);
  });
}
