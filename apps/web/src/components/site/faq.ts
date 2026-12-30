export interface FaqItem {
  q: string;
  a: string;
  group: "Getting started" | "Customers" | "Credit" | "Trust and data" | "Fees and support";
}

export const FAQ_ITEMS: FaqItem[] = [
  {
    group: "Getting started",
    q: "Do I need crypto or a wallet to use Veriga?",
    a: "No. You can open a shop with just your phone. Veriga creates a secure key on the device and pays the network fees for you. If you also want to receive QUSDC or QIE payments, or link a .qie name, you can connect QIE Wallet at any time.",
  },
  {
    group: "Customers",
    q: "What does my customer have to do?",
    a: "Scan the QR you show them and tap \"Yes, I paid\". There's nothing to install, no account to create and no fee. Their phone signs the receipt and Veriga records it on QIE. The whole thing takes about five seconds.",
  },
  {
    group: "Customers",
    q: "What if my customer has no smartphone, or doesn't want to scan?",
    a: "Tap \"Save without scanning\". It is a real sale: it goes into your sales record, counts in all your totals and is recorded on QIE, and your customer does nothing. On QIE it is sealed, like a closed envelope: anyone can see your shop recorded a sale that day, but only you can see the amount. You can open the seal for a lender whenever you want. Your trust score uses sales a customer confirmed.",
  },
  {
    group: "Getting started",
    q: "Can Veriga stop fake transfer alerts?",
    a: "It reminds you at the right moment. When you choose Transfer, Veriga asks you to look in your own bank app before you save the sale. Veriga can't see your bank account, so only your own bank app can tell you the money is really there.",
  },
  {
    group: "Getting started",
    q: "Can I check my shop's sales when I'm not there?",
    a: "Yes. In Settings, open Backup and safety, make a backup and open it on your own second phone or computer with your passcode. You'll see each day's sales there. You also see what each of your sales people sold.",
  },
  {
    group: "Getting started",
    q: "How do my sales people use my shop?",
    a: "They join it from their own phones, so nobody opens a second shop. In Settings, open \"People who sell for you\" and let them scan the code, or send them the link. They type their name and you tap Approve. They can only record sales and see their own. You see what each person sold, and you can remove anyone from anywhere. The code never expires, so you can print it.",
  },
  {
    group: "Getting started",
    q: "Do I record card payments from my POS too?",
    a: "You don't have to. Your POS already keeps those. Veriga is for what a POS doesn't show: cash, bank transfers, goods taken on credit, and who sold what. Use both side by side.",
  },
  {
    group: "Getting started",
    q: "How big can one sale be?",
    a: "Up to $100,000,000, with or without scanning, and every one goes on QIE. A scanned sale shows its amount there, so lenders can check it. A sale saved without scanning is sealed, so only you see the amount.",
  },
  {
    group: "Credit",
    q: "How is the working capital repaid?",
    a: "While an advance is open, the contract automatically sends a fixed share of every sale paid in crypto (10% by default) to the lending pool before the rest reaches you. You can also repay manually whenever you like. Nobody has to chase you, and you never miss a payment date by accident.",
  },
  {
    group: "Trust and data",
    q: "Can a merchant fake sales to borrow more?",
    a: "Not in a way that pays. Cash sales confirmed by customers raise your score, but they never raise how much you can borrow. Advance limits come only from sales paid in crypto, with a cap on what any single payer can add, a minimum number of distinct paying customers, and a credit ladder that starts small. Paying yourself is ignored entirely.",
  },
  {
    group: "Trust and data",
    q: "Who can see my sales?",
    a: "Scanned sales live on the public QIE blockchain with their amounts, which is what lets lenders verify them without trusting us. Sales you save without scanning are there too, but sealed, so strangers can't see the amounts. Customers appear only as anonymous addresses. Receipts never hold a customer's name or phone number. If a shop uses the debt book, the name it types is saved privately for that shop, never on the blockchain. You choose what goes in your shop profile.",
  },
  {
    group: "Getting started",
    q: "Which currencies can I use?",
    a: "You can type prices in your own currency, including naira, cedis, shillings, rand, rupees and more. Veriga converts at the day's rate and records the amount in US dollars on-chain, so your record means the same thing to any lender anywhere.",
  },
  {
    group: "Customers",
    q: "Can customers pay in crypto instead of cash?",
    a: "Yes. Customers with QIE Wallet can pay in QUSDC, or in QIE that is swapped to QUSDC through QIEDEX in the same transaction. The contract refuses any swap priced more than 3% worse than the QIE Oracle and refunds unused QIE.",
  },
  {
    group: "Credit",
    q: "How much can I borrow?",
    a: "Your first advance is capped at $100. After that it's the smallest of three numbers: 20% of your sales paid in crypto this month, your credit ladder limit, and what's available in the pool. Each advance you repay on time doubles your ladder limit, up to 32 times the starting amount.",
  },
  {
    group: "Credit",
    q: "What happens if I can't repay on time?",
    a: "Advances have a 60-day term. After that, anyone can mark the advance as past due, which shows on your public profile and resets your credit ladder. Automatic repayment from sales keeps going, so the balance still comes down as you sell. Talk to your lender early if you're struggling.",
  },
  {
    group: "Trust and data",
    q: "How is the trust score calculated?",
    a: "From sales paid in crypto, cash sales confirmed by customers, distinct customers, regulars, weekly consistency, time on Veriga, identity checks and repayment history, minus penalties for one payer dominating your volume or for defaults. The formula is open source, and every week its inputs are hashed into a contract so anyone can recompute it.",
  },
  {
    group: "Trust and data",
    q: "Is Veriga a bank?",
    a: "No. Veriga is software. Your sales records are yours, on a public blockchain. Advances come from a smart-contract pool with fixed, published rules that even the pool admin can't push past hard limits.",
  },
  {
    group: "Getting started",
    q: "What is a .qie name and why link one?",
    a: "A .qie name is a readable address from QIE ID, like mamatiti.qie. Linking one lets customers pay you by name and makes your public profile easier to share. Veriga only accepts a name when QIE ID confirms you really own it.",
  },
  {
    group: "Fees and support",
    q: "What does Veriga cost?",
    a: "Recording sales, receiving payments, your public profile and statements are free. Network fees for cash sales are paid by Veriga. Working-capital advances carry a flat fee, 3% today, which you see before you accept.",
  },
  {
    group: "Fees and support",
    q: "I lost my phone. How do I get my shop back?",
    a: "Open veriga.xyz/restore on your new phone or computer. If you saved your shop with Veriga, type its name and your passcode. You can also use your backup file, the link you sent yourself or your printed page. Your sales, debt book, sales people and customer names come back. So make a backup today: in Settings, open Backup and safety and choose a passcode. Without a backup, or another phone or computer that still has the shop, nobody can open it again, not even Veriga. If you used QIE Wallet, restore the wallet with its own recovery words instead.",
  },
  {
    group: "Trust and data",
    q: "Can I lose my sales history?",
    a: "Every sale is saved with Veriga as soon as your phone has network, and then goes on QIE, so losing your phone doesn't lose them. The one gap is a sale made with no network: it waits on that phone until the network is back. In Backup and safety you can also download your full history from the first day, as a file that opens in Excel, with the proof for each sale you saved without scanning.",
  },
  {
    group: "Trust and data",
    q: "What is QIE Pass?",
    a: "QIE Pass is QIE's reusable identity check. Verified merchants get a badge that lenders trust and a small score boost. It's optional: you can sell and build a record without it.",
  },
];
