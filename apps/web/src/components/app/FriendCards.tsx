"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { PrivateKeyAccount } from "viem/accounts";
import { fetchFriendOffer } from "@/lib/api";
import { postAction, type ActionSigner } from "@/lib/appActions";
import { useCustomerNames } from "@/lib/customerNames";
import { getDeviceAccount } from "@/lib/deviceKey";
import { claimFriends, friendCode } from "@/lib/friends";
import { useLang } from "@/lib/i18n";
import { timeAgo } from "@/lib/money";
import { Button, Card, ErrorText } from "@/components/ui";

/// Settings: what the shop gives a customer who brings a friend.
export function FriendOfferCard({ shop, signer }: { shop: string; signer: ActionSigner }) {
  const current = useQuery({ queryKey: ["friend-offer", shop], queryFn: () => fetchFriendOffer(shop) });
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const now = current.data?.text ?? "";
  useEffect(() => setText(now), [now]);

  async function save(value: string) {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await postAction("/growth/friends", signer, "friend.set", { text: value });
      setText(value);
      await current.refetch();
      setSaved(true);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h2 className="font-semibold">Reward customers who bring a friend</h2>
      <p className="mt-1 text-sm text-ink-500">
        Your customers get a link to send. When a friend buys from you for the first time and confirms it on their phone, you see who to thank. You choose the reward and you
        give it yourself.
      </p>
      <label className="mt-4 block text-sm text-ink-600">
        The customer who brought them gets
        <input value={text} onChange={(e) => setText(e.target.value)} maxLength={80} placeholder="e.g. a free drink, or 5% off" className="input mt-1" />
      </label>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button loading={busy} disabled={text.trim().length < 2 || text.trim() === now} onClick={() => save(text.trim())}>
          {now ? "Update reward" : "Turn on reward"}
        </Button>
        {now && (
          <Button variant="ghost" disabled={busy} onClick={() => save("")}>
            Turn off
          </Button>
        )}
        {saved && <span className="text-sm text-mint-600">Saved</span>}
      </div>
      <ErrorText error={error} />
    </Card>
  );
}

type Invite = { id: string; inviter: string; friend: string; text: string; createdAt: string };

/// Customers page: who brought someone, and what the shop promised them.
export function FriendsToThank({ shop, signer }: { shop: string; signer: ActionSigner }) {
  const { nameOf } = useCustomerNames(shop);
  const offer = useQuery({ queryKey: ["friend-offer", shop], queryFn: () => fetchFriendOffer(shop) });
  const list = useQuery({
    queryKey: ["friends", shop],
    queryFn: () => postAction<{ invites: Invite[] }>("/growth/friends/list", signer, "friends.list", {}).then((d) => d.invites),
    enabled: (offer.data?.toThank ?? 0) > 0,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  async function answer(id: string, give: boolean) {
    setBusy(id);
    setError(null);
    try {
      await postAction("/growth/friends/answer", signer, "friend.answer", { id, give });
    } catch (e) {
      setError(e);
    } finally {
      await Promise.all([list.refetch(), offer.refetch()]);
      setBusy(null);
    }
  }

  if (!list.data?.length) return null;
  return (
    <Card className="bg-brand-soft">
      <h2 className="font-semibold">Customers to thank</h2>
      <p className="mt-1 text-sm text-ink-600">They brought someone new, who bought from you. Check that the code on their phone matches before you give it.</p>
      <ul className="mt-3 divide-y divide-ink-200/60">
        {list.data.map((x) => (
          <li key={x.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <div className="font-medium">
                {nameOf(x.inviter) ?? "Customer"} · code {friendCode(x.inviter)}
              </div>
              <div className="text-sm text-ink-600">
                You promised: {x.text}. Friend bought {timeAgo(x.createdAt)}
              </div>
            </div>
            <div className="flex gap-2">
              <Button loading={busy === x.id} disabled={busy !== null} onClick={() => answer(x.id, true)}>
                Reward given
              </Button>
              <Button variant="ghost" disabled={busy !== null} onClick={() => answer(x.id, false)}>
                Not this one
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <ErrorText error={error} />
    </Card>
  );
}

/// My receipts: friends this phone brought, and the code to show the shop.
export function FriendsIBrought() {
  const { t } = useLang();
  const [acct, setAcct] = useState<PrivateKeyAccount | null>(null);
  useEffect(() => {
    const a = getDeviceAccount();
    setAcct(a);
    // In case this phone went offline before saying who sent it.
    claimFriends(a);
  }, []);
  const list = useQuery({
    queryKey: ["invites", acct?.address],
    queryFn: () => postAction<{ invites: { id: string; shop: string; text: string; given: boolean }[] }>("/growth/friends/mine", acct!, "invites.list", {}).then((d) => d.invites),
    enabled: Boolean(acct),
  });
  if (!acct || !list.data?.length) return null;
  const say = (key: string, x: { shop: string; text: string }) => t(key).replace("{shop}", x.shop).replace("{reward}", x.text);
  return (
    <Card>
      <h2 className="font-semibold">{t("f.mine")}</h2>
      <ul className="mt-3 divide-y divide-ink-100 text-sm">
        {list.data.map((x) => (
          <li key={x.id} className="flex items-center justify-between gap-3 py-2.5">
            <span className={x.given ? "text-ink-500" : "font-medium"}>{say(x.given ? "f.given" : "f.ready", x)}</span>
            {!x.given && <span className="shrink-0 rounded-lg bg-violet-50 px-3 py-1.5 font-mono text-lg font-bold tracking-widest text-violet-800">{friendCode(acct.address)}</span>}
          </li>
        ))}
      </ul>
    </Card>
  );
}
