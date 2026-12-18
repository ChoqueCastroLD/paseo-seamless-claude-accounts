import type { CodexUsage } from "./contracts.ts";
type Balance = CodexUsage["balances"][number];

// A plan's credit pool can coexist with the balance of its individual spending cap.
export function individualBalance(b: Balance) {
  return b.id === "individual_limit_credits" || b.id === "individual_limit_usd";
}

// Format only at the edge. Avoid implying that a small positive balance is empty.
export function balanceAmount(amount: number, unit: string, language: string) {
  const usd = unit === "usd";
  const formatter = new Intl.NumberFormat(language, {
    minimumFractionDigits: usd ? 2 : 0,
    maximumFractionDigits: 2,
  });
  const small = amount > 0 && amount < 0.01;
  return (
    (small ? "<" : "") +
    (usd ? "$" : "") +
    formatter.format(small ? 0.01 : amount) +
    (usd || unit === "credits" ? "" : " " + unit)
  );
}
