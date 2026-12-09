import { baseUnitsToUSD } from "../trust/deriveInputs";

export interface SaleLite {
  payer: string;
  amount: string;
  timestamp: Date;
}

const DAY = 86_400_000;
const round2 = (n: number) => Math.round(n * 100) / 100;

/// Start of the local day containing `at`, for a phone whose
/// Date.getTimezoneOffset() is `tzOffsetMinutes` (Lagos is -60).
export function localDayStart(at: Date, tzOffsetMinutes: number): number {
  const shifted = at.getTime() - tzOffsetMinutes * 60_000;
  return Math.floor(shifted / DAY) * DAY + tzOffsetMinutes * 60_000;
}

/// What a shop owner wants to see at a glance: today against yesterday, who
/// was new, and the busiest hour. Times are in the phone's own time zone.
export function computeToday(sales: SaleLite[], tzOffsetMinutes: number, now = new Date()) {
  const tz = Number.isFinite(tzOffsetMinutes) ? Math.max(-840, Math.min(840, tzOffsetMinutes)) : 0;
  const todayStart = localDayStart(now, tz);
  const yesterdayStart = todayStart - DAY;
  const today = sales.filter((s) => s.timestamp.getTime() >= todayStart);
  const yesterday = sales.filter((s) => s.timestamp.getTime() >= yesterdayStart && s.timestamp.getTime() < todayStart);
  const before = new Set(sales.filter((s) => s.timestamp.getTime() < todayStart).map((s) => s.payer.toLowerCase()));
  const customers = new Set(today.map((s) => s.payer.toLowerCase()));
  const hours = new Map<number, number>();
  for (const s of today) {
    const h = new Date(s.timestamp.getTime() - tz * 60_000).getUTCHours();
    hours.set(h, (hours.get(h) ?? 0) + 1);
  }
  let bestHour: number | null = null;
  for (const [h, n] of hours) if (bestHour === null || n > (hours.get(bestHour) ?? 0)) bestHour = h;
  const sum = (xs: SaleLite[]) => round2(xs.reduce((a, s) => a + baseUnitsToUSD(s.amount), 0));
  const week: { date: string; sales: number; volumeUSD: number }[] = [];
  for (let i = 6; i >= 0; i--) {
    const start = todayStart - i * DAY;
    const xs = sales.filter((s) => s.timestamp.getTime() >= start && s.timestamp.getTime() < start + DAY);
    week.push({ date: new Date(start - tz * 60_000).toISOString().slice(0, 10), sales: xs.length, volumeUSD: sum(xs) });
  }
  return {
    today: {
      sales: today.length,
      volumeUSD: sum(today),
      customers: customers.size,
      newCustomers: [...customers].filter((c) => !before.has(c)).length,
      bestHour,
    },
    yesterday: { sales: yesterday.length, volumeUSD: sum(yesterday) },
    week,
  };
}

/// Visits of one customer to one shop, and whether this visit unlocks the
/// shop's reward ("every Nth visit").
export function visitState(visits: number, reward: { everyN: number; text: string } | null) {
  const everyN = reward && reward.everyN >= 2 ? reward.everyN : null;
  const unlocked = Boolean(everyN && visits > 0 && visits % everyN === 0);
  const toNext = everyN ? (unlocked ? everyN : everyN - (visits % everyN)) : null;
  return { visits, reward: everyN ? { everyN, text: reward!.text } : null, unlocked, toNext };
}

export interface LeaderPayment {
  merchantWallet: string;
  payer: string;
  timestamp: Date;
}

/// Shops of the week: ranked by distinct customers in the last 7 days, using
/// the same organic rules as the traction page (no team wallets, no shop
/// paying itself or another shop).
export function weeklyLeaders(payments: LeaderPayment[], merchantWallets: string[], team: Set<string>, now = new Date(), limit = 10) {
  const merchants = new Set(merchantWallets.map((w) => w.toLowerCase()));
  const since = now.getTime() - 7 * DAY;
  const byShop = new Map<string, { customers: Set<string>; sales: number }>();
  for (const p of payments) {
    const m = p.merchantWallet.toLowerCase();
    const c = p.payer.toLowerCase();
    if (p.timestamp.getTime() < since || team.has(m) || team.has(c) || c === m || merchants.has(c)) continue;
    const row = byShop.get(p.merchantWallet) ?? { customers: new Set<string>(), sales: 0 };
    row.customers.add(c);
    row.sales += 1;
    byShop.set(p.merchantWallet, row);
  }
  return [...byShop.entries()]
    .map(([wallet, r]) => ({ wallet, customers: r.customers.size, sales: r.sales }))
    .sort((a, b) => b.customers - a.customers || b.sales - a.sales)
    .slice(0, limit);
}
