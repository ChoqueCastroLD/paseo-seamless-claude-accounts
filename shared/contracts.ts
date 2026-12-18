import { PROFILE_NAME } from "./names.ts";
import { providers, routes } from "./routes.ts";
import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

const windowSchema = z.object({
  percent: z.number(),
  resetsAt: z.string().nullable(),
});

const usageSchema = z.object({
  fiveHour: windowSchema.nullable(),
  week: windowSchema.nullable(),
  extra: z
    .object({
      enabled: z.boolean().nullable(),
      stopped: z.boolean(),
      currency: z.string().nullable(),
      decimals: z.number().int().min(0).max(9),
      used: z.number().nullable(),
      limit: z.number().nullable(),
      percent: z.number().nullable(),
    })
    .optional(),
  models: z.array(windowSchema.extend({ model: z.string() })),
  fetchedAt: z.string(),
});

export const accountStatus = z.enum(["ready", "no-login", "relogin"]);

export const accountSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  plan: z.string(),
  organization: z.string(),
  status: accountStatus,
  // Serves the chats outside projects and every project that has no better account.
  active: z.boolean(),
  // Workspaces (or, for chats opened by 1.3, projects) served by this account when it is not active.
  usedBy: z.array(z.string()),
  priority: z.number().int(),
  // Known projects that may use the account.
  allowed: z.array(z.string()),
  everywhere: z.boolean(),
  usage: usageSchema.nullable(),
  tokenExpiresAt: z.string().nullable(),
  loginExpiresAt: z.string().nullable(),
  exhaustedUntil: z.string().nullable(),
});
export type Account = z.infer<typeof accountSchema>;

export const switchReason = z.enum(["manual", "limit", "threshold", "priority"]);
export type SwitchReason = z.infer<typeof switchReason>;

const historyEntrySchema = z.object({
  at: z.string(),
  everywhere: z.boolean(),
  scopes: z.array(z.string()),
  from: z.string(),
  to: z.string(),
  reason: switchReason,
  resumed: z.number(),
});
export type HistoryEntry = z.infer<typeof historyEntrySchema>;

export const errorCode = z.enum([
  "unknown-account",
  "no-login",
  "invalid-login",
  "invalid-name",
  "name-taken",
  "active-account",
  "login-expired",
  "login-failed",
  "login-duplicate",
  "claude-missing",
  "io",
]);
export type ErrorCode = z.infer<typeof errorCode>;

const failure = z.object({ ok: z.literal(false), error: errorCode, detail: z.string() });

export const listAccounts = defineRpc({
  name: "seamless-claude.list",
  input: z.object({
    refresh: z.boolean().default(false),
  }),
  output: z.object({
    accounts: z.array(accountSchema),
    target: z.string(),
    order: z.array(z.string()).default([]),
    history: z.array(historyEntrySchema),
    projects: z.array(z.object({ id: z.string(), name: z.string() })),
    workspaces: z.array(z.object({ id: z.string(), name: z.string(), projectId: z.string() })),
    // Workspace id to the accounts it may use, for workspaces that do not follow their project.
    choices: z.record(z.string(), z.array(z.string())),
    // Project id to the accounts it may not use.
    excluded: z.record(z.string(), z.array(z.string())),
  }),
});

const codexSchema = z.object({
  plan: z.string().nullable(),
  fetchedAt: z.string(),
  windows: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      percent: z.number(),
      resetsAt: z.string().nullable(),
      summary: z.boolean(),
    }),
  ),
  balances: z.array(
    z.object({
      id: z.string().optional(),
      label: z.string(),
      unit: z.string(),
      used: z.number().nullable(),
      limit: z.number().nullable(),
      remaining: z.number().nullable(),
    }),
  ),
});
export type CodexUsage = z.infer<typeof codexSchema>;

const profile = z.string().regex(PROFILE_NAME);
export const keyStatus = defineRpc({
  name: "seamless-claude.keys",
  input: z.object({}),
  output: z.object({ claude: z.boolean(), codex: z.boolean(), ids: z.array(z.string()).default([]) }),
});

export const backends = defineRpc({
  name: "seamless-claude.backends",
  input: z.object({ refresh: z.boolean().default(false) }),
  output: z.object({
    keys: z.object({ claude: z.boolean(), codex: z.boolean() }),
    codex: codexSchema.nullable(),
    connected: z.boolean().default(false),
    blocked: z.array(z.string()).default([]),
    profiles: z.array(z.object({ id: z.string(), usage: codexSchema.nullable(), stale: z.boolean() })).default([]),
    stale: z.boolean(),
  }),
});

export const editKey = defineRpc({
  name: "seamless-claude.key-edit",
  input: z.object({
    provider: z.enum(providers),
    profile: profile.optional(),
    value: z.string().nullable(),
    replace: z.boolean(),
  }),
  output: z.object({ status: z.enum(["saved", "removed", "invalid", "changed", "in-use", "failed"]) }),
});

export const codexLogin = defineRpc({
  name: "seamless-claude.codex-login",
  input: z.discriminatedUnion("action", [
    z.object({ action: z.literal("start"), profile: profile.optional(), replace: z.boolean().optional() }),
    z.object({ action: z.literal("poll"), session: z.string() }),
    z.object({ action: z.literal("cancel"), session: z.string() }),
  ]),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("code"), session: z.string(), code: z.string() }),
    z.object({ status: z.enum(["pending", "connected", "failed", "expired", "busy", "cancelled"]) }),
  ]),
});

export const removeCodex = defineRpc({
  name: "seamless-claude.codex-remove",
  input: z.object({ profile }),
  output: z.object({ status: z.enum(["removed", "in-use", "failed"]) }),
});
export const changeRoute = defineRpc({
  name: "seamless-claude.route",
  input: z.object({
    agentId: z.string().min(1),
    from: z.enum(routes),
    fromProfile: profile.optional(),
    toProfile: profile.optional(),
    to: z.enum(routes),
    prompt: z.string().trim().min(1).max(4000).optional(),
  }),
  output: z.object({ status: z.enum(["ok", "busy", "changed", "key", "failed", "moved", "queued", "unsupported"]) }),
});
export type Change = z.infer<typeof changeRoute.input>;
export type Result = z.infer<typeof changeRoute.output>;

export const switchAccount = defineRpc({
  name: "seamless-claude.use",
  input: z.object({ id: z.string() }),
  output: z.discriminatedUnion("ok", [
    // `placed` is false when nothing can use the account right now: used up, signed out or limited.
    z.object({ ok: z.literal(true), email: z.string(), placed: z.boolean() }),
    failure,
  ]),
});

export const renameAccount = defineRpc({
  name: "seamless-claude.rename",
  input: z.object({ id: z.string(), name: z.string() }),
  output: z.discriminatedUnion("ok", [z.object({ ok: z.literal(true), id: z.string() }), failure]),
});

export const removeAccount = defineRpc({
  name: "seamless-claude.remove",
  input: z.object({ id: z.string() }),
  output: z.discriminatedUnion("ok", [z.object({ ok: z.literal(true), trash: z.string() }), failure]),
});

export const reorderAccounts = defineRpc({
  name: "seamless-claude.reorder",
  input: z.object({ ids: z.array(z.string()) }),
  output: z.object({}),
});

export const assignProjects = defineRpc({
  name: "seamless-claude.projects",
  // `everywhere` lets every project use the account, including projects created later. Otherwise
  // `projects` may use it out of `known`, the projects the person deciding could see.
  input: z.object({
    id: z.string(),
    projects: z.array(z.string()),
    known: z.array(z.string()),
    everywhere: z.boolean(),
  }),
  output: z.discriminatedUnion("ok", [z.object({ ok: z.literal(true) }), failure]),
});

export const assignWorkspace = defineRpc({
  name: "seamless-claude.workspace",
  // `null` makes the workspace follow its project again.
  input: z.object({ workspaceId: z.string(), accounts: z.array(z.string()).nullable() }),
  output: z.discriminatedUnion("ok", [z.object({ ok: z.literal(true) }), failure]),
});

export const startLogin = defineRpc({
  name: "seamless-claude.login-start",
  input: z.object({
    name: z.string(),
  }),
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), session: z.string(), url: z.string(), id: z.string() }),
    failure,
  ]),
});

export const finishLogin = defineRpc({
  name: "seamless-claude.login-finish",
  input: z.object({ session: z.string(), code: z.string() }),
  output: z.discriminatedUnion("ok", [z.object({ ok: z.literal(true), id: z.string(), email: z.string() }), failure]),
});

export const cancelLogin = defineRpc({
  name: "seamless-claude.login-cancel",
  input: z.object({ session: z.string() }),
  output: z.object({}),
});

export const languages = ["auto", "es", "en"] as const;

export const preferences = defineSettings({
  id: "preferences",
  scope: "host",
  version: 1,
  schema: z.object({
    crossProvider: z.boolean().default(false),
    apiFallback: z.boolean().default(false),
    autoSwitch: z.boolean().default(true),
    autoContinue: z.boolean().default(true),
    continuePrompt: z.string().min(1).max(500).default("continue"),
    preemptive: z.boolean().default(false),
    sessionThreshold: z.number().int().min(10).max(100).default(90),
    weekThreshold: z.number().int().min(10).max(100).default(95),
    checkMinutes: z.number().int().min(1).max(60).default(3),
    returnToPriority: z.boolean().default(true),
    language: z.enum(languages).default("auto"),
  }),
});
export type Preferences = z.infer<typeof preferences.schema>;

export const switchRow = {
  kind: "account-switch",
  version: 1,
  schema: z.object({
    from: z.string(),
    to: z.string().nullable(),
    reason: switchReason,
    nextReset: z.string().nullable(),
    waiting: z.boolean().optional(),
  }),
} as const;
export type SwitchRow = z.infer<typeof switchRow.schema>;
