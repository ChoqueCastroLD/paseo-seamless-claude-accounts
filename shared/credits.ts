// All arithmetic on Claude amounts is in the service's integer units. The percentage
// from the API may already be rounded, even when a few cents remain.
export interface ExtraUsage {
  enabled: boolean | null;
  used: number | null;
  limit: number | null;
  currency: string | null;
  decimals: number;
  percent: number | null;
  stopped: boolean;
}

function amount(value: unknown): number | null {
  const n = typeof value === "string" && /^\d+(\.0+)?$/.test(value.trim()) ? Number(value) : value;
  return typeof n === "number" && n >= 0 && Number.isSafeInteger(n) ? n : null;
}

export function parseExtra(raw: unknown): ExtraUsage | undefined {
  if (!raw || typeof raw !== "object") return;
  const v = raw as Record<string, unknown>;
  const currency = typeof v.currency === "string" && /^[a-z]{3}$/i.test(v.currency) ? v.currency.toUpperCase() : null;
  const decimals = v.decimal_places == null ? (currency === "USD" ? 2 : 0) : amount(v.decimal_places);
  const scaled = decimals !== null && decimals <= 9;
  const used = scaled ? amount(v.used_credits) : null;
  const limit = scaled ? amount(v.monthly_limit) : null;
  const reported =
    typeof v.utilization === "string" && /^\d+(\.\d+)?$/.test(v.utilization) ? Number(v.utilization) : v.utilization;
  const percent =
    used !== null && limit !== null && limit > 0
      ? Number((BigInt(used) * 1000n) / BigInt(limit)) / 10
      : typeof reported === "number" && Number.isFinite(reported) && reported >= 0 && limit !== 0
        ? reported
        : null;
  const enabled = v.user_disabled === true ? false : typeof v.is_enabled === "boolean" ? v.is_enabled : null;
  const stopped = v.spend_limit_reached === true;
  if (enabled === null && used === null && limit === null && percent === null && !stopped) return;
  return { enabled, used, limit, currency, decimals: scaled ? decimals : 0, percent, stopped };
}

export function formatAmount(value: number, extra: ExtraUsage): string {
  const { decimals, currency } = extra;
  const digits = String(value).padStart(decimals + 1, "0");
  const number = decimals ? digits.slice(0, -decimals) + "." + digits.slice(-decimals) : digits;
  return currency === "USD" ? "$" + number : currency ? currency + " " + number : number;
}

export function creditAmounts(extra: ExtraUsage) {
  const { used, limit } = extra;
  return {
    used: used === null ? null : formatAmount(used, extra),
    limit: limit === null ? null : formatAmount(limit, extra),
    left: limit === null || used === null ? null : formatAmount(Math.max(0, limit - used), extra),
  };
}
