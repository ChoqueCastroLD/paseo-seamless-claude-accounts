import type { PluginHandlerContext, PluginTurnOutcome } from "@getpaseo/plugin/server";
import { switchRow, type Preferences, type SwitchRow } from "../shared/contracts.ts";
import { allows } from "./policy.ts";
import { peak } from "../shared/usage.ts";
import { readCodex } from "./host.ts";
import type { ChatSwitcher } from "./switch.ts";
import { routeOf } from "../shared/routes.ts";
import type { AccountService } from "./service.ts";

// "You've hit your session limit · resets 11:30pm". Anchored and short so replies that merely
// discuss limits never match: after "limit" a notice ends, goes on with "·", "|", "—" or "(", or
// tells how to carry on ("Switch to another model", "/model", "Run /usage-credits").
const LIMIT_NOTICE =
  /^\s*(?:you'?ve|you have) (?:hit|reached) your (?:[\w'-]+ ){0,3}limit(?:\.?\s*(?:$|[·|—(])|\.\s+(?:switch to another model|\/model\b|run \/usage-credits))|^\s*you'?ve hit your team'?s shared budget\b|^\s*(?:claude ai )?usage limit reached\b|^\s*you'?re out of (?:extra usage|usage credits)\b|^\s*your org is out of usage\b/i;
const NOTICE_MAX_LENGTH = 300;

// Chats hitting the limit within this window follow the switch already made.
const SETTLE_MS = 90_000;
// Caps resumes per chat so a loop cannot drain every account.
const RESUME_EVERY_MS = 3 * 60_000;

export function isLimitNotice(text: string): boolean {
  return text.length <= NOTICE_MAX_LENGTH && LIMIT_NOTICE.test(text.replaceAll("’", "'"));
}

type PaseoApi = PluginHandlerContext["paseo"];
type Outcome = PluginTurnOutcome;
type Item = { type: string; text?: string; message?: string };

export function hitLimit(outcome: Outcome, items: readonly Item[]): boolean {
  if (outcome.kind === "canceled") return false;
  if (outcome.kind === "failed" && isLimitNotice(outcome.error.message)) return true;
  for (const item of [...items].reverse()) {
    if (item.type === "user_message") return false;
    if (item.type === "assistant_message" || item.type === "error" || item.type === "notification") {
      return isLimitNotice(item.text ?? item.message ?? "");
    }
  }
  return false;
}

export function codexLimited(outcome: Outcome) {
  if (outcome.kind !== "failed") return false;
  return (
    outcome.error.code === "usage_limit_reached" ||
    /^(?:you(?:['’]ve| have) hit your usage limit[. ·]|usage limit reached\b)/i.test(outcome.error.message.trim())
  );
}

export class Failover {
  readonly #switcher?: Pick<ChatSwitcher, "change">;
  readonly #codex: typeof readCodex;
  readonly #service: AccountService;
  readonly #preferences: () => Promise<Preferences>;
  readonly #projectOf: (workspaceId: string | null, paseo: PaseoApi) => Promise<string | null>;
  #moved = new Map<string, { at: number; from: string | null; to: string | null; nextReset: string | null }>();
  #resumedAt = new Map<string, number>();
  #queue: Promise<unknown> = Promise.resolve();

  constructor(
    service: AccountService,
    preferences: () => Promise<Preferences>,
    projectOf: (workspaceId: string | null, paseo: PaseoApi) => Promise<string | null>,
    switcher?: Pick<ChatSwitcher, "change">,
    codex = readCodex,
  ) {
    this.#switcher = switcher;
    this.#codex = codex;
    this.#service = service;
    this.#preferences = preferences;
    this.#projectOf = projectOf;
  }

  // Crossing a provider boundary shares history and always sends a turn. Only a
  // confirmed, recent subscription reading can authorize the destination.
  async #available(to: "claude" | "codex", workspace: string | null) {
    const fresh = (at: string) => Date.parse(at) > Date.now() - 5 * 60_000;
    if (to === "codex") {
      const report = await this.#codex(true).catch(() => null);
      const windows = report?.windows.filter((w) => w.summary) ?? [];
      return (
        report !== null &&
        fresh(report.fetchedAt) &&
        windows.some((w) => w.id === "five_hour" || w.id === "weekly") &&
        windows.every((w) => w.percent >= 0 && w.percent < 100)
      );
    }
    const scope = await this.#service.laneFor(workspace);
    if (workspace && !scope) return false;
    const { accounts } = await this.#service.list();
    const current = accounts.find((a) => workspace && a.usedBy.includes(workspace)) ?? accounts.find((a) => a.active);
    return (
      !!current &&
      current.status === "ready" &&
      current.exhaustedUntil === null &&
      allows(await this.#service.rules.read(), current.id, workspace) &&
      !!current.usage &&
      fresh(current.usage.fetchedAt) &&
      (peak(current.usage) ?? 100) < 100
    );
  }

  async onTurnEnded(
    event: {
      agent: {
        id: string;
        provider: string;
        workspaceId: string | null;
        metadata?: Record<string, unknown>;
        background?: boolean;
      };
      outcome: Outcome;
      turnId?: string | null;
    },
    paseo: PaseoApi,
  ): Promise<void> {
    const from = routeOf(event.agent);
    if (from !== "claude" && from !== "codex") return;
    const prefs = await this.#preferences();
    if (!prefs.autoSwitch) return;
    const { id, workspaceId } = event.agent;
    const cross = async () => {
      if (!this.#switcher || !prefs.crossProvider || !prefs.autoContinue || event.agent.background || !workspaceId)
        return false;
      const to = from === "claude" ? "codex" : "claude";
      const now = Date.now();
      if (now - (this.#resumedAt.get(id) ?? 0) < RESUME_EVERY_MS) return false;
      this.#resumedAt.set(id, now);
      if (to === "claude" && !(await this.#service.rules.read()).projectOf[workspaceId]) {
        const project = await this.#projectOf(workspaceId, paseo);
        if (!project) return false;
        await this.#service.know([], { [workspaceId]: project });
      }
      if (!(await this.#available(to, workspaceId))) return false;
      // Do not resume an old failure after another prompt has arrived.
      if (!event.turnId) return false;
      // Paseo appends an untagged [System Error] after a failed Codex turn.
      // Stop at any new request or provider change, even one without a turn ID.
      const latest = await paseo.agents.ref(id).timeline.refetch({ direction: "tail", limit: 8 });
      const turn = [...latest.entries]
        .reverse()
        .find(({ turnId, item }) => turnId != null || item.type === "user_message" || item.type === "provider_switch");
      if (turn?.turnId !== event.turnId) return false;
      const result = await this.#switcher.change({ agentId: id, from, to, prompt: prefs.continuePrompt }, paseo);
      return result.status === "ok" || result.status === "moved";
    };
    if (from === "codex") {
      if (codexLimited(event.outcome)) await cross();
      return;
    }
    const agent = paseo.agents.ref(event.agent.id);
    const page = await agent.timeline.refetch({ direction: "tail", limit: 8 });
    if (
      !hitLimit(
        event.outcome,
        page.entries
          .filter((entry) => event.turnId == null || entry.turnId === event.turnId)
          .map((entry: { item: unknown }) => entry.item as Item),
      )
    )
      return;

    const project = await this.#projectOf(event.agent.workspaceId, paseo);
    const scope = await this.#service.scopeOfAgent(event.agent.id, event.agent.workspaceId, project);
    const decision = await this.#switchAfterLimit(scope, !prefs.returnToPriority);
    const now = Date.now();
    const recently = this.#resumedAt.get(event.agent.id);
    const resume =
      decision.to !== null && prefs.autoContinue && (recently === undefined || now - recently > RESUME_EVERY_MS);

    if (decision.to === null && (await cross())) return;
    const row: SwitchRow = {
      from: decision.from ?? "",
      to: decision.to,
      reason: "limit",
      nextReset: decision.nextReset,
    };
    await agent.timeline.append({
      type: "plugin",
      id: `account-switch-${now}`,
      kind: switchRow.kind,
      version: switchRow.version,
      data: row,
    });
    if (!resume) return;
    this.#resumedAt.set(event.agent.id, now);
    await agent.send(prefs.continuePrompt, { activeTurnBehavior: "queue" });
    if (decision.to !== null) this.#service.noteResumed(decision.to, 1);
  }

  #switchAfterLimit(
    scope: string | null,
    sticky: boolean,
  ): Promise<{ from: string | null; to: string | null; nextReset: string | null }> {
    const run = this.#queue.then(async () => {
      const now = Date.now();
      const key = scope ?? "";
      const settled = (current: string | null) => {
        const last = this.#moved.get(key);
        return last !== undefined && now - last.at < SETTLE_MS && (last.to === current || last.from === current)
          ? { from: last.from, to: last.to, nextReset: last.nextReset }
          : null;
      };
      const { before, after, ...result } = await this.#service.failover(scope, sticky, { now, settled });
      if (before === after) return result;
      const note = (moved: string, from: string | null, to: string | null) => {
        if (from !== to) this.#moved.set(moved, { at: now, from, to, nextReset: null });
      };
      note("", before.default, after.default);
      for (const [moved, id] of Object.entries(after.scopes)) note(moved, before.scopes[moved] ?? before.default, id);
      this.#moved.set(key, { at: now, ...result });
      return result;
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async rebalance(): Promise<boolean> {
    const prefs = await this.#preferences();
    if (!prefs.preemptive && !prefs.returnToPriority) return false;
    const below = prefs.preemptive ? { session: prefs.sessionThreshold, week: prefs.weekThreshold } : undefined;
    const run = this.#queue.then(() => this.#service.rebalance({ below, returnToPriority: prefs.returnToPriority }));
    this.#queue = run.catch(() => undefined);
    return run;
  }
}
