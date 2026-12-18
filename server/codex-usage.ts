import { z } from "zod";
import type { CodexUsage } from "../shared/contracts.ts";
import { accountRoute, profileName } from "../shared/priority.ts";
import { profilePaths, subscription, namedProfiles } from "./profiles.ts";
import type { StorePaths } from "./store.ts";

const amount = z
  .preprocess(
    (value) => (typeof value === "string" && value.trim() ? Number(value) : value),
    z.number().finite().nullable(),
  )
  .catch(null);
const window = z.object({ used_percent: amount, reset_at: amount, limit_window_seconds: amount }).nullish();
const limits = z.object({ primary_window: window, secondary_window: window }).nullish();
const usage = z.object({
  plan_type: z.string().nullish(),
  rate_limit: limits,
  additional_rate_limits: z.array(z.object({ limit_name: z.string().nullish(), rate_limit: limits })).nullish(),
  code_review_rate_limit: limits,
  credits: z.object({ balance: amount }).nullish(),
  spend_control: z
    .object({
      individual_limit: z
        .object({
          used: amount,
          limit: amount,
          remaining: amount,
          used_percent: amount,
          remaining_percent: amount,
          unit: z.string().nullish(),
          reset_at: amount,
        })
        .nullish(),
    })
    .nullish(),
});
const iso = (time: number | null) =>
  time !== null && time > 0 && time < 8640000000000 ? new Date(time * 1000).toISOString() : null;

// Only allow-listed windows and balances leave the host. Do not infer money
// from a rounded percentage or combine a spend cap with a separate credit pool.
export function parseCodexUsage(value: unknown): CodexUsage {
  const data = usage.parse(value);
  const windows: CodexUsage["windows"] = [],
    balances: CodexUsage["balances"] = [];
  function append(pair: typeof data.rate_limit, label?: string) {
    for (const [index, w] of [pair?.primary_window, pair?.secondary_window].entries()) {
      if (!w || w.used_percent === null) continue;
      const [id, title] =
        w.limit_window_seconds === 18000
          ? ["five_hour", "5-hour"]
          : w.limit_window_seconds === 604800
            ? ["weekly", "Weekly"]
            : ["other_" + index, index ? "Secondary" : "Primary"];
      windows.push({
        id,
        label: label ? label + " · " + title : title,
        summary: !label,
        percent: w.used_percent,
        resetsAt: iso(w.reset_at),
      });
    }
  }
  append(data.rate_limit);
  for (const extra of data.additional_rate_limits ?? []) append(extra.rate_limit, extra.limit_name || "Additional");
  append(data.code_review_rate_limit, "Code review");
  const credit = data.credits?.balance;
  if (credit != null)
    balances.push({ id: "credits", label: "Credits", unit: "credits", remaining: credit, used: null, limit: null });
  const cap = data.spend_control?.individual_limit;
  if (cap) {
    const percent = cap.used_percent ?? (cap.remaining_percent == null ? null : 100 - cap.remaining_percent);
    if (percent !== null)
      windows.push({
        id: "individual_limit",
        label: "Individual spend limit",
        summary: true,
        percent,
        resetsAt: iso(cap.reset_at),
      });
    const unit = cap.unit
      ?.trim()
      .toLowerCase()
      .replace(/^credit$/, "credits");
    const { used, limit } = cap;
    const remaining = cap.remaining ?? (limit === null || used === null ? null : Math.max(0, limit - used));
    if ((unit === "usd" || unit === "credits") && (remaining !== null || limit !== null || used !== null))
      balances.push({
        id: "individual_limit_" + unit,
        label: unit === "usd" ? "Spend limit" : "Spend credits",
        unit,
        remaining,
        limit,
        used,
      });
  }
  return { plan: data.plan_type ?? null, windows, balances, fetchedAt: new Date().toISOString() };
}

interface Reading {
  id: string;
  usage: CodexUsage | null;
  stale: boolean;
}
export class ProfileUsage {
  readonly #fetch: typeof fetch;
  readonly #paths: StorePaths;
  #cache = new Map<string, { at: number; reading: Promise<Reading> }>();
  constructor(paths: StorePaths, request = fetch) {
    this.#paths = paths;
    this.#fetch = request;
  }
  invalidate(id: string) {
    this.#cache.delete(id);
  }
  async #read(id: string) {
    const slot = await profilePaths(this.#paths, profileName(id));
    const { tokens } = JSON.parse(await subscription(slot.codex));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const response = await this.#fetch("https://chatgpt.com/backend-api/wham/usage", {
        headers: {
          Authorization: "Bearer " + tokens.access_token,
          Accept: "application/json",
          ...(tokens.account_id ? { "ChatGPT-Account-Id": tokens.account_id } : {}),
        },
        redirect: "error",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("Usage unavailable.");
      return parseCodexUsage(await response.json());
    } finally {
      clearTimeout(timer);
    }
  }
  async list(force = false): Promise<Reading[]> {
    const ids = await namedProfiles(this.#paths);
    const results: Reading[] = [];
    let index = 0;
    const worker = async () => {
      while (index < ids.length) {
        const at = index++,
          id = ids[at];
        if (accountRoute(id) !== "codex") {
          results[at] = { id, usage: null, stale: false };
          continue;
        }
        const previous = this.#cache.get(id);
        if (previous && Date.now() - previous.at < (force ? 5000 : 60000)) {
          results[at] = await previous.reading;
          continue;
        }
        const reading = this.#read(id).then(
          (usage) => ({ id, usage, stale: false }),
          async () => ({ id, usage: (await previous?.reading)?.usage ?? null, stale: true }),
        );
        this.#cache.set(id, { at: Date.now(), reading });
        results[at] = await reading;
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, ids.length) }, worker));
    return results;
  }
}
