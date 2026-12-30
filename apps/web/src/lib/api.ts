import { API_BASE } from "./config";

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`API ${path} failed: ${res.status}`);
  return res.json() as Promise<T>;
}

export interface ScoreBreakdown {
  score: number;
  settledComponent: number;
  attestedComponent: number;
  breadthComponent: number;
  repeatComponent: number;
  consistencyComponent: number;
  ageComponent: number;
  identityComponent: number;
  creditComponent: number;
  concentrationPenalty: number;
  defaultPenalty: number;
  settledTxCount: number;
  settledVolumeUSD: number;
  attestedTxCount: number;
  attestedVolumeUSD: number;
  distinctCustomers: number;
  repeatCustomerRate: number;
  activeWeeksInLast12: number;
  daysSinceRegistration: number;
  passVerified: boolean;
  hasQieName: boolean;
  advancesRepaid: number;
  defaults: number;
  topPayerShare: number;
}

export interface MerchantProfile {
  wallet: `0x${string}`;
  profileURI: string;
  qieName: string | null;
  passVerified: boolean;
  active: boolean;
  createdAt: string;
  trustScore: number;
  scoreBreakdown: ScoreBreakdown;
  credit: {
    advancesRepaid: number;
    defaults: number;
    openAdvance: null | {
      principalUSD: number;
      feeUSD: number;
      outstandingUSD: number;
      repayBps: number;
      startedAt: string;
      dueAt: string;
      status: string;
    };
  };
  onChainCheckpoint: null | { score: number; periodId: number; inputsHash: string; txHash: string | null };
}

/// What the shop typed in its own currency, when it was saved with the sale.
export type LocalAmount = { currency: string; amount: number };

export interface SaleRecord {
  receiptId: string;
  payer: string;
  amountUSD: number;
  local?: LocalAmount | null;
  repaidToPoolUSD: number;
  invoiceRef: string;
  timestamp: string;
  txHash: string;
  tier: "settled" | "attested";
  method: "qusdc" | "qie" | "cash";
}

export interface AdvanceRecord {
  principalUSD: number;
  feeUSD: number;
  outstandingUSD: number;
  repayBps: number;
  status: string;
  startedAt: string;
  dueAt: string;
  closedAt: string | null;
  txHash: string;
  repayments: { amountUSD: number; automatic: boolean; from: string; remainingUSD: number; txHash: string; timestamp: string }[];
}

export interface CustomerReceipt {
  receiptId: string;
  merchant: string;
  merchantProfileURI: string;
  merchantPassVerified: boolean;
  merchantQieName: string | null;
  amountUSD: number;
  local?: LocalAmount | null;
  invoiceRef: string;
  timestamp: string;
  txHash: string;
  tier: "settled" | "attested";
  method: "qusdc" | "qie" | "cash";
}

export interface Traction {
  organic: {
    merchantsRegistered: number;
    merchantsWithSales: number;
    activeMerchants7d: number;
    distinctCustomers: number;
    repeatCustomers: number;
    receipts: number;
    settledReceipts: number;
    attestedReceipts: number;
    settledVolumeUSD: number;
    attestedVolumeUSD: number;
    autoRepaidUSD: number;
  };
  excluded: { receipts: number; volumeUSD: number; teamWalletCount: number };
  daily: { date: string; receipts: number; customers: number; volumeUSD: number }[];
  credit: { advancesIssued: number; lentUSD: number; closed: number; open: number; defaulted: number };
  signers: {
    distinctWallets: number;
    events: {
      receiptId: string;
      txHash: string;
      timestamp: string;
      merchantWallet: string;
      payer: string;
      amountUSD: number;
      tier: "settled" | "attested";
      method: "qusdc" | "qie" | "cash";
    }[];
  };
  generatedAt: string;
  method: string;
}

export interface ScoreProof {
  version: string;
  merchant: string;
  inputs: Record<string, number | boolean>;
  canonical: string;
  inputsHash: string;
  score: number;
  onChainCheckpoint: null | { score: number; periodId: number; inputsHash: string; publishTxHash: string | null };
  howToVerify: string;
}

export const fetchMerchant = (id: string) => getJson<MerchantProfile>(`/merchants/${encodeURIComponent(id)}`).catch(() => null);
/// Like fetchMerchant, but a lost network is an error instead of "no such shop".
export const findMerchant = (id: string) =>
  getJson<MerchantProfile>(`/merchants/${encodeURIComponent(id)}`).catch((e) => {
    if (/: 404$/.test(String((e as Error)?.message))) return null;
    throw new Error("rs.offline");
  });
export const fetchMerchantSales = (id: string, limit = 100) =>
  getJson<{ payments: SaleRecord[] }>(`/merchants/${encodeURIComponent(id)}/payments?limit=${limit}`).then((d) => d.payments);
export const fetchMerchantAdvances = (id: string) =>
  getJson<{ advances: AdvanceRecord[] }>(`/merchants/${encodeURIComponent(id)}/advances`).then((d) => d.advances);
export const fetchScoreHistory = (id: string) =>
  getJson<{ history: { periodId: number; score: number; computedAt: string; publishedOnChain: boolean }[] }>(
    `/merchants/${encodeURIComponent(id)}/score-history`
  ).then((d) => d.history);
export const fetchScoreProof = (id: string) => getJson<ScoreProof>(`/merchants/${encodeURIComponent(id)}/score-proof`);
export const fetchCustomerReceipts = (wallet: string) =>
  getJson<{ receipts: CustomerReceipt[] }>(`/customers/${wallet}/receipts`).then((d) => d.receipts);
export const fetchTraction = () => getJson<Traction>("/traction");
export const fetchFx = () => getJson<{ rates: Record<string, number>; updatedAt: string | null }>("/fx");
export const fetchRelayStatus = () => getJson<{ enabled: boolean; relayer?: string; balanceQIE?: string }>("/relay/status");
export const statementUrl = (id: string, format: "csv" | "xml", from?: string, to?: string) => {
  const q = new URLSearchParams();
  if (from) q.set("from", from);
  if (to) q.set("to", to);
  return `${API_BASE}/merchants/${encodeURIComponent(id)}/statement.${format}${q.size ? `?${q}` : ""}`;
};

/// Profile metadata is stored on-chain as a small data: URI (no IPFS dependency).
export interface ShopProfile {
  name: string;
  category?: string;
  city?: string;
  country?: string;
  currency?: string;
  /** Wallet of the shop that brought this one in (referral credit). */
  ref?: string;
}

export function encodeProfile(p: ShopProfile): string {
  const json = JSON.stringify(p);
  return `data:application/json;base64,${btoa(unescape(encodeURIComponent(json)))}`;
}

export function decodeProfile(uri: string | undefined | null): ShopProfile {
  if (!uri) return { name: "Merchant" };
  try {
    if (uri.startsWith("data:application/json;base64,")) {
      const json = decodeURIComponent(escape(atob(uri.slice("data:application/json;base64,".length))));
      const p = JSON.parse(json) as ShopProfile;
      return { ...p, name: p.name || "Merchant" };
    }
  } catch {
    // fall through
  }
  return { name: uri.replace(/^ipfs:\/\//, "") || "Merchant" };
}

export interface DirectoryMerchant {
  wallet: `0x${string}`;
  profileURI: string;
  qieName: string | null;
  passVerified: boolean;
  active: boolean;
  createdAt: string;
  trustScore: number;
  sales: number;
  customers: number;
  volumeUSD: number;
  lastSaleAt: string | null;
}

export interface ReceiptDetail {
  receiptId: string;
  amountUSD: number;
  local?: LocalAmount | null;
  repaidToPoolUSD: number;
  payer: string;
  invoiceRef: string;
  timestamp: string;
  txHash: string;
  blockNumber: string;
  tier: "settled" | "attested";
  method: "qusdc" | "qie" | "cash";
  merchant: { wallet: string; profileURI: string; qieName: string | null; passVerified: boolean };
}

export const fetchMerchants = () => getJson<{ merchants: DirectoryMerchant[] }>("/merchants").then((d) => d.merchants);
export const fetchReceipt = (id: string) => getJson<ReceiptDetail>(`/receipts/${encodeURIComponent(id)}`);

export interface LiveInsight {
  stats: {
    scoreDelta: number;
    currentScore: number;
    revenueThisWeek: number;
    revenueLastWeek: number;
    revenueChangePct: number | null;
    uniqueCustomersThisWeek: number;
    uniqueCustomersTrailingAvg: number;
    daysSinceTopCustomerLastPaid: number | null;
    newCustomerCount: number;
    repeatCustomerRate: number;
  };
  sentences: string[];
}
export const fetchLiveInsight = (id: string) => getJson<LiveInsight>(`/merchants/${encodeURIComponent(id)}/insights/live`);

export interface CreditBookEntry {
  merchant: string;
  profileURI: string | null;
  qieName: string | null;
  demo: boolean;
  principalUSD: number;
  feeUSD: number;
  outstandingUSD: number;
  repaidAutomaticallyUSD: number;
  repaidManuallyUSD: number;
  status: "open" | "closed" | "defaulted" | "closed_after_default";
  startedAt: string;
  dueAt: string;
  closedAt: string | null;
  txHash: string;
}
export const fetchCreditBook = () => getJson<{ advances: CreditBookEntry[] }>(`/credit/book`);

// Growth: daily summary, referrals, loyalty, shops of the week, debt book, alerts

export interface TodaySummary {
  today: { sales: number; volumeUSD: number; typed?: Record<string, { amount: number; usd: number }>; customers: number; newCustomers: number; bestHour: number | null };
  yesterday: { sales: number; volumeUSD: number };
  week: { date: string; sales: number; volumeUSD: number }[];
  owed: { count: number; amountUSD: number; typed?: Record<string, { amount: number; usd: number }> };
}
export const fetchToday = (id: string) =>
  getJson<TodaySummary>(`/growth/today/${encodeURIComponent(id)}?tz=${new Date().getTimezoneOffset()}`);

export interface ReferredShop {
  wallet: string;
  name: string;
  createdAt: string;
  sales: number;
}
export const fetchReferrals = (id: string) => getJson<{ shops: ReferredShop[] }>(`/growth/referrals/${encodeURIComponent(id)}`).then((d) => d.shops);

export interface ShopReward {
  everyN: number;
  text: string;
}
export const fetchReward = (id: string) => getJson<{ reward: ShopReward | null }>(`/growth/reward/${encodeURIComponent(id)}`).then((d) => d.reward);

/// What a shop gives for bringing a friend, and how many people it has to thank.
export const fetchFriendOffer = (id: string) => getJson<{ text: string | null; toThank: number }>(`/growth/friends/${encodeURIComponent(id)}`);

export interface VisitState {
  visits: number;
  reward: ShopReward | null;
  unlocked: boolean;
  toNext: number | null;
}
export const fetchVisits = (merchant: string, customer: string) =>
  getJson<VisitState>(`/growth/visits/${encodeURIComponent(merchant)}/${customer}`);

export interface Leader {
  rank: number;
  wallet: string;
  name: string;
  category: string | null;
  city: string | null;
  customers: number;
  sales: number;
}
export const fetchLeaderboard = () => getJson<{ leaders: Leader[] }>("/growth/leaderboard").then((d) => d.leaders);

export interface DebtRecord {
  id: string;
  merchant: string;
  /// "customer" owes the shop, or the shop owes a "supplier".
  direction: "customer" | "supplier";
  customerLabel?: string;
  customerWallet: string | null;
  amountUSD: number;
  local?: LocalAmount | null;
  note: string;
  createdAt: string;
  confirmedAt: string | null;
  settledAt: string | null;
  /// Total, paid and left, in the currency the debt was written in.
  currency: string;
  total: number;
  paid: number;
  balance: number;
  balanceUSD: number;
  /// Paid by the shop, but the supplier hasn't confirmed it yet.
  waiting: number;
  payments: { id: string; amount: number; at: string; confirmedAt: string | null; state: "confirmed" | "waiting" | "refused" }[];
  dueAt: string | null;
  /// Taken off if everything else is paid by the due date.
  rebate: { amount: number; state: "open" | "given" | "missed" } | null;
  /// What clears the debt today, with the discount if it is still on time.
  payNow: number;
  disputedAt: string | null;
  cancelAskedBy: "shop" | "customer" | null;
  cancelledAt: string | null;
}
export const fetchDebt = (id: string) => getJson<{ debt: DebtRecord; shop: string }>(`/growth/debts/${encodeURIComponent(id)}`);
export const fetchPushKey = () => getJson<{ enabled: boolean; publicKey: string | null }>("/growth/push/key");

/// Sales milestones shown as badges on a shop's public page.
export const MILESTONES = [10, 25, 50, 100, 250, 500, 1000];
export function milestonesReached(sales: number) {
  return MILESTONES.filter((m) => sales >= m);
}
