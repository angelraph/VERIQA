import { Router, type Response } from "express";
import { getAddress, isAddress } from "viem";
import { db } from "../db";
import { verifyAction } from "../growth/auth";
import { decodeProfileURI } from "../growth/profile";
import { notifyMerchant } from "../growth/push";
import { resolveMerchantParam } from "./merchants";

/// Bring a friend. The shop decides what it gives and hands it over itself:
/// Veriga only keeps track of who sent whom, and never holds money or points.
export const friendsRouter = Router();

const bad = (res: Response, status: number, error: string) => res.status(status).json({ error });
const either = (wallet: string) => ({ in: [wallet, wallet.toLowerCase()] });

friendsRouter.get("/:merchant", async (req, res) => {
  const wallet = await resolveMerchantParam(req.params.merchant);
  if (!wallet) return bad(res, 404, "shop not found");
  const [offer, toThank] = await Promise.all([
    db.friendReward.findUnique({ where: { merchantWallet: wallet } }),
    db.friendInvite.count({ where: { merchantWallet: wallet, rewardedAt: null, declinedAt: null } }),
  ]);
  res.json({ text: offer?.text ?? null, toThank });
});

/// The shop sets what it gives. Empty text turns it off.
friendsRouter.post("/", async (req, res) => {
  const v = await verifyAction(req.body, "friend.set");
  if (!v.ok) return bad(res, 401, v.reason);
  if (!(await db.merchant.findUnique({ where: { wallet: v.signer }, select: { wallet: true } }))) return bad(res, 403, "only a registered shop can set a reward");
  const raw = (v.payload as { text?: unknown }).text;
  const text = typeof raw === "string" ? raw.trim().slice(0, 80) : "";
  if (!text) await db.friendReward.deleteMany({ where: { merchantWallet: v.signer } });
  else if (text.length < 2) return bad(res, 400, "describe the reward");
  else await db.friendReward.upsert({ where: { merchantWallet: v.signer }, update: { text }, create: { merchantWallet: v.signer, text } });
  res.json({ text: text || null });
});

/// The friend's phone says who sent it, after its first purchase is on record.
friendsRouter.post("/claim", async (req, res) => {
  const v = await verifyAction(req.body, "friend.claim");
  if (!v.ok) return bad(res, 401, v.reason);
  const p = v.payload as { merchant?: unknown; from?: unknown; saleRef?: unknown };
  if (typeof p.merchant !== "string" || !isAddress(p.merchant) || typeof p.from !== "string" || !isAddress(p.from) || typeof p.saleRef !== "string") return bad(res, 400, "bad invite");
  const merchant = getAddress(p.merchant);
  const inviter = getAddress(p.from);
  const friend = v.signer;
  if (new Set([merchant, inviter, friend]).size < 3) return bad(res, 400, "you can't invite yourself");

  const id = `${merchant}:${friend}`.toLowerCase();
  const already = await db.friendInvite.findUnique({ where: { id } });
  if (already) return already.inviter === inviter ? res.json({ ok: true }) : bad(res, 409, "someone else already brought this friend");
  const offer = await db.friendReward.findUnique({ where: { merchantWallet: merchant } });
  if (!offer) return bad(res, 409, "this shop isn't giving a friend reward right now");

  const ref = p.saleRef.toLowerCase();
  const bought = await db.payment.findMany({ where: { merchantWallet: merchant, payer: either(friend) }, select: { invoiceRef: true, timestamp: true } });
  const sale = bought.find((x) => x.invoiceRef.toLowerCase() === ref);
  if (!sale) return bad(res, 404, "that purchase isn't on record yet");
  if (bought.some((x) => x.timestamp < sale.timestamp)) return bad(res, 409, "this person already buys here");
  // The sender must have been a customer first, so two phones can't invite each other.
  const sender = await db.payment.count({ where: { merchantWallet: merchant, payer: either(inviter), timestamp: { lt: sale.timestamp } } });
  if (!sender) return bad(res, 409, "only a customer of this shop can bring a friend");

  try {
    await db.friendInvite.create({ data: { id, merchantWallet: merchant, inviter, friend, text: offer.text } });
  } catch (e) {
    if ((e as { code?: string }).code !== "P2002") throw e;
    return res.json({ ok: true }); // sent twice at once
  }
  await notifyMerchant(merchant, { title: "A customer brought you a friend", body: `You promised: ${offer.text}. Open Customers to see who to thank.`, url: "/dashboard/customers", tag: "friend" });
  res.json({ ok: true });
});

/// The shop's list of people to thank.
friendsRouter.post("/list", async (req, res) => {
  const v = await verifyAction(req.body, "friends.list");
  if (!v.ok) return bad(res, 401, v.reason);
  const rows = await db.friendInvite.findMany({ where: { merchantWallet: v.signer, rewardedAt: null, declinedAt: null }, orderBy: { createdAt: "asc" }, take: 200 });
  res.json({ invites: rows.map((r) => ({ id: r.id, inviter: r.inviter, friend: r.friend, text: r.text, createdAt: r.createdAt })) });
});

/// "Reward given", or "Not this one". The shop answers once.
friendsRouter.post("/answer", async (req, res) => {
  const v = await verifyAction(req.body, "friend.answer");
  if (!v.ok) return bad(res, 401, v.reason);
  const p = v.payload as { id?: unknown; give?: unknown };
  if (typeof p.id !== "string" || typeof p.give !== "boolean") return bad(res, 400, "bad answer");
  const now = new Date();
  const done = await db.friendInvite.updateMany({
    where: { id: p.id, merchantWallet: v.signer, rewardedAt: null, declinedAt: null },
    data: p.give ? { rewardedAt: now } : { declinedAt: now },
  });
  if (!done.count) {
    const row = await db.friendInvite.findFirst({ where: { id: p.id, merchantWallet: v.signer } });
    if (!row) return bad(res, 404, "not found");
    if (Boolean(row.rewardedAt) !== p.give) return bad(res, 409, "you already answered this one");
  }
  res.json({ ok: true });
});

/// Friends this phone brought, at any shop.
friendsRouter.post("/mine", async (req, res) => {
  const v = await verifyAction(req.body, "invites.list");
  if (!v.ok) return bad(res, 401, v.reason);
  const rows = await db.friendInvite.findMany({ where: { inviter: v.signer, declinedAt: null }, orderBy: { createdAt: "desc" }, take: 100 });
  const shops = await db.merchant.findMany({ where: { wallet: { in: [...new Set(rows.map((r) => r.merchantWallet))] } }, select: { wallet: true, profileURI: true, qieName: true } });
  const names = new Map(shops.map((m) => [m.wallet, m.qieName ?? decodeProfileURI(m.profileURI).name]));
  res.json({ invites: rows.map((r) => ({ id: r.id, shop: names.get(r.merchantWallet) ?? "Shop", text: r.text, given: Boolean(r.rewardedAt) })) });
});
