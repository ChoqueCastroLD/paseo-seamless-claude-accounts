import type { PluginHandlerContext, PluginTurnOutcome } from "@getpaseo/plugin/server";
import { switchRow, type Preferences, type SwitchRow } from "../shared/contracts.ts";
import { candidates } from "./routing.ts";
import { ProfileUsage } from "./codex-usage.ts";
import { accountRoute, accountOf, profileName, metered } from "../shared/priority.ts";
import { busy } from "./switch.ts";
import { WaitingTurns, type Stopped } from "./waiting.ts";
import { readCodex, withPaseo } from "./host.ts";
import type { ChatSwitcher } from "./switch.ts";
import { routeOf, providerOf, type Route } from "../shared/routes.ts";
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
    /^exceeded retry limit, last status: 429 Too Many Requests\b/i.test(outcome.error.message.trim()) ||
    /^(?:you(?:['’]ve| have) hit your usage limit[. ·]|usage limit reached\b)/i.test(outcome.error.message.trim())
  );
}

function automatic(prefs: Preferences) {
  return prefs.autoSwitch && prefs.autoContinue && prefs.crossProvider;
}
type Turn = {
  agent: {
    id: string;
    provider: string;
    workspaceId: string | null;
    metadata?: Record<string, unknown>;
    background?: boolean;
  };
  outcome: Outcome;
  turnId?: string | null;
};
type Pending = Stopped & { paseo: PaseoApi };

export function keyLimited(outcome: Outcome, items: Item[]) {
  if (outcome.kind === "canceled") return false;
  if (
    outcome.kind === "failed" &&
    ["insufficient_quota", "billing_hard_limit_reached", "invalid_api_key", "rate_limit_exceeded"].includes(
      outcome.error.code ?? "",
    )
  )
    return true;
  const item = items.at(-1);
  const message =
    outcome.kind === "failed"
      ? outcome.error.message
      : item?.type === "assistant_message" || item?.type === "error"
        ? (item.text ?? item.message)
        : "";
  if (!message || message.length > 2048) return false;
  const envelope = /^API Error: (?:400|401|402|403|429) (\{.*\})$/i.exec(message.trim());
  if (envelope) {
    try {
      const error = JSON.parse(envelope[1]).error;
      if (typeof error?.message !== "string" || error.message.startsWith("API Error:")) return false;
      return keyLimited({ kind: "failed", error: { message: error.message, code: error.code } }, []);
    } catch {
      return false;
    }
  }
  return (
    message.length < 600 &&
    /^(?:API Error: (?:40[0123] )?(?:[·-] )?)?(?:credit balance is too low|your credit balance is too low|you exceeded your current quota|quota exceeded[.] check your plan and billing details|invalid api key|insufficient_quota)\b/i.test(
      message.trim(),
    )
  );
}

export class Failover {
  readonly #switcher?: Pick<ChatSwitcher, "change">;
  readonly profiles: ProfileUsage;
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
    profiles = new ProfileUsage(service.store.paths),
  ) {
    this.profiles = profiles;
    this.#switcher = switcher;
    this.#codex = codex;
    this.#service = service;
    this.#storage = new WaitingTurns(service.store.paths.data);
    this.#loaded = this.#storage.read().then(({ turns, blocked }) => {
      for (const job of turns) {
        this.#waiting.set(job.id, job);
        this.#last.set(job.id, job.turnId);
      }
      for (const [id, until] of blocked) this.#blocked.set(id, until ?? Number.POSITIVE_INFINITY);
    });
    this.#preferences = preferences;
    this.#projectOf = projectOf;
  }

  // One chain per chat. A quota error on a new destination must advance again,
  // while duplicate notifications about the same failed turn must do nothing.
  #last = new Map<string, string>();
  #started = new Map<string, { turnId: string; source: string }>();
  #expected = new Map<string, string>();
  #blocked = new Map<string, number>();
  readonly #storage: WaitingTurns;
  readonly #loaded: Promise<void>;
  #disposed = false;
  #retrying = false;
  #waiting = new Map<string, Stopped & { paseo?: PaseoApi }>();
  #tasks = new Map<string, Promise<void>>();

  #serial(id: string, run: () => Promise<void>) {
    const before = this.#tasks.get(id) ?? Promise.resolve();
    const task = before
      .catch(() => undefined)
      .then(run)
      .finally(() => {
        if (this.#tasks.get(id) === task) this.#tasks.delete(id);
      });
    this.#tasks.set(id, task);
    return task;
  }

  async started(id: string, turnId: string | null) {
    await this.cancelWaiting(id);
    const source = await this.#service.touch(id);
    if (source && turnId) this.#started.set(id, { turnId, source });
  }

  async cancelWaiting(id: string) {
    await this.#loaded;
    if (this.#waiting.delete(id)) await this.#save();
  }
  async cancel(id: string) {
    this.#expected.delete(id);
    await this.cancelWaiting(id);
  }
  dispose() {
    this.#disposed = true;
  }
  async changed(account: string) {
    await this.#loaded;
    this.profiles.invalidate(account);
    this.#blocked.delete(account);
    await this.retry();
  }
  #save() {
    return this.#storage
      .save(this.#waiting.values(), this.#blocked)
      .catch(() => console.error("Could not save waiting chats."));
  }
  blocked() {
    return [...this.#blocked].filter(([, until]) => Date.now() < until).map(([id]) => id);
  }
  async retry() {
    await this.#loaded;
    if (this.#disposed || !this.#waiting.size || this.#retrying) return;
    this.#retrying = true;
    try {
      const entries = [...this.#waiting];
      const run = async (host?: PaseoApi) => {
        for (const [id, job] of entries) {
          await this.#serial(id, async () => {
            const paseo = job.paseo ?? host;
            if (!paseo || this.#disposed || this.#waiting.get(id) !== job) return;
            const prefs = await this.#preferences();
            if (!automatic(prefs)) return this.cancel(id);
            await this.#route({ ...job, paseo }, prefs, true);
          }).catch(() => console.error("Could not check a waiting chat."));
        }
      };
      if (entries.some(([, job]) => !job.paseo)) await withPaseo(run);
      else await run();
    } catch {
      console.error("Could not reconnect to check waiting chats.");
    } finally {
      this.#retrying = false;
    }
  }
  async #options(workspace: string, prefs: Preferences, force: boolean, localClaude?: string | null) {
    for (const [id, until] of this.#blocked) if (Date.now() >= until) this.#blocked.delete(id);
    return candidates(this.#service, this.#codex, workspace, {
      profiles: this.profiles,
      excluded: new Set(this.#blocked.keys()),
      paid: prefs.apiFallback,
      force,
      localClaude,
    });
  }

  async first(workspace: string, paseo: PaseoApi) {
    await this.#loaded;
    const prefs = await this.#preferences();
    if (!automatic(prefs) || !(await this.#known(workspace, paseo))) return null;
    const [id] = await this.#options(workspace, prefs, false);
    if (!id) return null;
    const latest = await this.#preferences();
    if (!automatic(latest) || (!latest.apiFallback && metered(id))) return null;
    return { route: accountRoute(id), id };
  }
  async #known(workspace: string, paseo: PaseoApi) {
    if ((await this.#service.rules.read()).projectOf[workspace]) return true;
    const project = await this.#projectOf(workspace, paseo);
    if (!project) return false;
    await this.#service.know([], { [workspace]: project });
    return true;
  }

  async #current(job: Pending, route: Route, account = job.row.from) {
    const ref = job.paseo.agents.ref(job.id);
    // Paseo can append an untagged system error after a failed turn. A new
    // user message or provider change always invalidates a pending retry.
    const latest = await ref.timeline.refetch({ direction: "tail", limit: 12 });
    const turn = [...latest.entries]
      .reverse()
      .find(({ turnId, item }) => turnId != null || item.type === "user_message" || item.type === "provider_switch");
    if (turn?.turnId !== job.turnId) return false;
    if (ref.refresh) {
      const agent = (await ref.refresh())?.agent;
      if (
        !agent ||
        agent.archivedAt ||
        agent.workspaceId !== job.workspace ||
        routeOf(agent) !== route ||
        (route !== "claude" && accountOf(agent) !== account) ||
        busy(agent)
      )
        return false;
      const queue = await ref.queue.list();
      if (queue.held || queue.items.length) return false;
    }
    return true;
  }

  async #note(ref: ReturnType<PaseoApi["agents"]["ref"]>, data: SwitchRow) {
    await ref.timeline.append({
      type: "plugin",
      id: "account-switch-" + Date.now(),
      kind: switchRow.kind,
      version: switchRow.version,
      data,
    });
  }

  async #route(job: Pending, prefs: Preferences, retry: boolean) {
    const { id, workspace, paseo, from, row } = job;
    const ref = paseo.agents.ref(id);
    if (!this.#switcher || !(await this.#current(job, from))) return this.cancel(id);
    const known = await this.#known(workspace, paseo);
    const options = known
      ? await this.#options(workspace, prefs, !retry, !retry && from === "claude" ? row.to : undefined)
      : [];
    if (this.#disposed || (retry && this.#waiting.get(id)?.turnId !== job.turnId)) return;
    if (!(await this.#current(job, from))) return this.cancel(id);
    const latest = await this.#preferences();
    if (!automatic(latest)) return this.cancel(id);
    for (const target of options) {
      if (!latest.apiFallback && metered(target)) continue;
      const to = accountRoute(target);
      if (!retry && target === row.from) continue;
      if (to !== from || (from !== "claude" && target !== row.from)) {
        const fromProfile = profileName(row.from),
          toProfile = profileName(target);
        const result = await this.#switcher.change(
          {
            agentId: id,
            from,
            to,
            prompt: prefs.continuePrompt,
            ...(fromProfile && { fromProfile }),
            ...(toProfile && { toProfile }),
          },
          paseo,
        );
        if (result.status === "key" || result.status === "failed") {
          if (await this.#current(job, from)) continue;
          return this.cancel(id);
        }
        if (result.status !== "ok" && result.status !== "moved") return this.cancel(id);
      }
      await this.cancelWaiting(id);
      this.#expected.set(id, target);
      // Cross-provider switching already sends the request. A switch of
      // credentials within one provider only reloads the session.
      if (providerOf(from) !== providerOf(to)) return;
      if (!(await this.#current(job, to, target))) return this.cancel(id);
      await this.#note(ref, { ...row, to: target, nextReset: null });
      await ref.send(prefs.continuePrompt, { activeTurnBehavior: "queue" });
      if (to === "claude") this.#service.noteResumed(target, 1);
      return;
    }
    if (!retry) {
      this.#waiting.set(id, job);
      await this.#save();
      await this.#note(ref, { ...row, to: null, waiting: true });
    }
  }

  onTurnEnded(event: Turn, paseo: PaseoApi) {
    return this.#serial(event.agent.id, () => this.#ended(event, paseo));
  }
  async #ended(event: Turn, paseo: PaseoApi) {
    await this.#loaded;
    const from = routeOf(event.agent);
    const { id, workspaceId } = event.agent;
    if (!from || (event.turnId && this.#last.get(id) === event.turnId)) return;
    const prefs = await this.#preferences();
    const ordered = automatic(prefs) && !!this.#switcher && !event.agent.background;
    const api = from !== providerOf(from);
    const started = this.#started.get(id);
    this.#started.delete(id);
    const expected = started && started.turnId === event.turnId ? started.source : this.#expected.get(id);
    await this.cancel(id);
    if (!prefs.autoSwitch || event.outcome.kind === "canceled" || (api && !(ordered && prefs.apiFallback))) return;
    const ref = paseo.agents.ref(id);
    if (providerOf(from) === "claude") {
      const page = await ref.timeline.refetch({ direction: "tail", limit: 8 });
      const items = page.entries
        .filter((e) => event.turnId == null || e.turnId === event.turnId)
        .map((e) => e.item as Item);
      if (!hitLimit(event.outcome, items) && !(api && keyLimited(event.outcome, items))) return;
    } else if (!codexLimited(event.outcome) && !(api && keyLimited(event.outcome, []))) return;
    const row: SwitchRow = { from: accountOf(event.agent) ?? "", to: null, reason: "limit", nextReset: null };
    const job =
      ordered && workspaceId && event.turnId
        ? { id, paseo, workspace: workspaceId, turnId: event.turnId, from, row }
        : null;
    if (job && !(await this.#current(job, from))) return;
    if (from === "claude") {
      const project = await this.#projectOf(workspaceId, paseo);
      const scope = await this.#service.scopeOfAgent(id, workspaceId, project);
      const decision = await this.#switchAfterLimit(scope, !prefs.returnToPriority, expected);
      row.from = decision.from ?? "";
      row.to = decision.to;
      row.nextReset = decision.nextReset;
      if (row.from && job) {
        const until = (await this.#service.list()).accounts.find((a) => a.id === row.from)?.exhaustedUntil;
        if (until) this.#blocked.set(row.from, Date.parse(until));
      }
    } else if (!job) return;
    else {
      const rate =
        event.outcome.kind === "failed" &&
        (event.outcome.error.code === "rate_limit_exceeded" || /\b429\b/.test(event.outcome.error.message));
      this.#blocked.set(row.from, api && !rate ? Number.POSITIVE_INFINITY : Date.now() + RESUME_EVERY_MS);
    }
    if (job) {
      this.#last.set(id, job.turnId);
      return this.#route(job, prefs, false);
    }
    // Legacy Claude-only switching also covers older hosts without turn IDs.
    await this.#note(ref, row);
    const now = Date.now();
    if (!row.to || !prefs.autoContinue || now - (this.#resumedAt.get(id) ?? 0) < RESUME_EVERY_MS) return;
    this.#resumedAt.set(id, now);
    await ref.send(prefs.continuePrompt, { activeTurnBehavior: "queue" });
    this.#service.noteResumed(row.to, 1);
  }
  #switchAfterLimit(
    scope: string | null,
    sticky: boolean,
    expected?: string,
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
      const { before, after, ...result } = await this.#service.failover(scope, sticky, {
        now,
        settled,
        source: expected,
      });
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
