/// A sales goal for one month, in the currency the owner typed it in.
export interface Goal {
  /// "2027-01", by the phone's own calendar.
  month: string;
  currency: string;
  amount: number;
}

interface Sold {
  timestamp: string;
  amountUSD: number;
  local?: { currency: string; amount: number } | null;
}

export const monthOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

/// A sale typed in the goal's currency counts exactly as typed. The rest are
/// converted at today's rate.
export function goalProgress(goal: Goal, sales: Sold[], rate: number, now = new Date()) {
  const sold = sales.filter((s) => monthOf(new Date(s.timestamp)) === goal.month).reduce((a, s) => a + (s.local?.currency === goal.currency ? s.local.amount : s.amountUSD * rate), 0);
  const left = Math.max(0, goal.amount - sold);
  // Today still counts as a day to sell.
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate() - now.getDate() + 1;
  return { sold, left, days, perDay: left / days, percent: Math.min(100, Math.floor((sold / goal.amount) * 100)), done: sold >= goal.amount };
}

const key = (shop: string) => `veriga.goal.v1:${shop.toLowerCase()}`;

export function readGoal(shop: string): Goal | null {
  try {
    const g = JSON.parse(localStorage.getItem(key(shop)) ?? "null") as Goal | null;
    return g && typeof g.month === "string" && typeof g.currency === "string" && g.amount > 0 ? g : null;
  } catch {
    return null;
  }
}

export function saveGoal(shop: string, goal: Goal) {
  try {
    localStorage.setItem(key(shop), JSON.stringify(goal));
  } catch {
    // Private browsing: the goal lasts until the page closes.
  }
}
