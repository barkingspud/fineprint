const LEGAL_SUFFIXES = new Set([
  "inc", "incorporated", "llc", "ltd", "limited", "co", "company", "corp", "corporation", "lp", "llp", "plc",
]);

/** Lower-case, strip punctuation and legal suffixes: "Harbor Freight Partners, LLC" -> "harbor freight partners". */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !LEGAL_SUFFIXES.has(w))
    .join(" ");
}

export function normalizeCode(code: string): string {
  return code.trim().toUpperCase().replace(/[\s_]+/g, "-");
}

export function formatCents(cents: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
}

/** Round half away from zero to a whole number of cents. */
export function roundCents(x: number): number {
  return Math.sign(x) * Math.round(Math.abs(x));
}

// ---- Dates (UTC, ISO yyyy-mm-dd) -------------------------------------------

export function parseDate(iso: string): Date {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new Error(`Invalid date: ${iso}`);
  return d;
}

export function toIso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addMonths(iso: string, months: number): string {
  const d = parseDate(iso);
  const day = d.getUTCDate();
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return toIso(target);
}

export function addDays(iso: string, days: number): string {
  const d = parseDate(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return toIso(d);
}

/** Whole 12-month steps from `from` up to and including `on`. 0 if `on` is before `from`. */
export function anniversariesReached(from: string, on: string): number {
  if (on < from) return 0;
  let n = 0;
  while (addMonths(from, 12 * (n + 1)) <= on) n++;
  return n + 1;
}

/** "2026-03" for any date in March 2026. */
export function monthKey(iso: string): string {
  return iso.slice(0, 7);
}

export function quarterKey(iso: string): string {
  const m = Number(iso.slice(5, 7));
  return `${iso.slice(0, 4)}-Q${Math.ceil(m / 3)}`;
}

/** First and last day of the month or quarter containing `iso`. */
export function periodBounds(iso: string, period: "month" | "quarter"): { start: string; end: string } {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7)) - 1;
  const startMonth = period === "month" ? m : Math.floor(m / 3) * 3;
  const len = period === "month" ? 1 : 3;
  const start = new Date(Date.UTC(y, startMonth, 1));
  const end = new Date(Date.UTC(y, startMonth + len, 0));
  return { start: toIso(start), end: toIso(end) };
}
