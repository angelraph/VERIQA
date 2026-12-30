import type { Metadata } from "next";
import { PageHero } from "@/components/site/sections";

export const metadata: Metadata = { title: "Privacy" };

export default function PrivacyPage() {
  return (
    <>
      <PageHero eyebrow="Legal" title="Privacy" ribbon={false}>
        <p className="mt-4 text-ink-500">Last updated 30 December 2026. Short version: we collect as little as we can, and most of what exists is on a public blockchain by design.</p>
      </PageHero>
      <article className="container-page prose-veriga max-w-3xl pb-20">
        <h2>What&apos;s public</h2>
        <ul>
          <li>Your shop name, category, city and currency, if you entered them</li>
          <li>Your shop&apos;s address and linked .qie name</li>
          <li>Every sale a customer confirmed: amount, time, evidence type and the customer&apos;s anonymous address</li>
          <li>Your score, advances and repayment history</li>
        </ul>
        <p>This is public on purpose. It&apos;s what lets a lender trust your record without trusting us.</p>
        <h2>What we never collect</h2>
        <ul>
          <li>Phone numbers, emails or ID documents</li>
          <li>The name of a customer who confirms a sale</li>
          <li>Your passcode, or a phone key or wallet private key we could use. A key leaves your device only if you back it up, and then it is locked with your passcode</li>
          <li>Card or bank details</li>
        </ul>
        <h2>What our servers see</h2>
        <p>
          The indexer reads public blockchain data. The relayer sees the signed requests it submits for you, plus standard request logs (IP
          address and time) that we keep only to stop abuse and that we delete regularly. The sale details in a QR link travel in the URL
          fragment, which browsers don&apos;t send to servers.
        </p>
        <h2>The debt book</h2>
        <p>
          If a shop uses the debt book, our server keeps what the shop types: the name it gives a customer or supplier, the amount, what it was for, the due date and the
          payments. None of this goes on the blockchain. Only the shop can open its book. The person on the other side sees the shop&apos;s name, the amount, the note, the
          dates and the payments, but not the name the shop typed for them. Anyone who has the private link to a debt can open that one debt, so shops should send it only
          to the person it is about.
        </p>
        <h2>Sales saved without scanning</h2>
        <p>
          If a shop saves a sale without the customer, our server keeps the amount, the time and the seller&apos;s name if there is one. When someone joins a shop to sell for it, we keep the name they type and
          their phone&apos;s anonymous address, so the owner can approve or remove them. We also keep who rang up
          a confirmed sale. Only the shop can open this. The blockchain gets a seal of the sale: the shop&apos;s address, the time and a code made from the signed record. It shows that a
          sale was recorded, but not the amount, the seller or anything about the customer. A seal can&apos;t be deleted. The amount stays with us and with the shop, which can show it to someone it chooses.
        </p>
        <h2>Backups</h2>
        <p>
          If you choose &quot;Save it with Veriga&quot;, our server keeps your shop&apos;s key locked with your passcode, plus a code that lets us check the passcode without knowing it. We can&apos;t open it, and
          you can remove it at any time in Backup and safety. The names you give to customers are encrypted with your shop&apos;s key on your phone before a copy is saved with us, so they come back
          on a new phone and we can&apos;t read them.
        </p>
        <h2>Bring a friend</h2>
        <p>
          If a shop rewards customers who bring a friend, your invite link carries your anonymous address. After your friend&apos;s first purchase, our server keeps both
          anonymous addresses so the shop knows who to thank. It never learns either person&apos;s name.
        </p>
        <h2>Error reports and action history</h2>
        <p>
          When a page breaks, your browser sends us the error text and the page address. We remove links, emails, long numbers and quoted text before saving it, and
          delete it after 30 days. We also keep a history of actions such as &quot;sale recorded&quot; or &quot;debt confirmed&quot;, with the public wallet address, the time, and
          whether it worked. It never includes names, notes, amounts, keys or signatures.
        </p>
        <h2>Stored on your device</h2>
        <p>Veriga stores your phone key and display preferences, such as your currency, in your browser&apos;s local storage. Clearing your browser data removes them, so back up your key first.</p>
        <h2>QIE Pass</h2>
        <p>Identity checks for the QIE Pass badge are handled by QIE. Veriga only receives a yes or no and a credential hash, which goes on-chain. We don&apos;t see your documents.</p>
        <h2>Exchange rates</h2>
        <p>To show prices in your currency, our server fetches daily public exchange rates. No information about you is sent with that request.</p>
      </article>
    </>
  );
}
