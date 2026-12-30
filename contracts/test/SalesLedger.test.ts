import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture } from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { deploySystem, signSale, QUSDC } from "./fixture";

const seal = (record: string) => ethers.keccak256(ethers.toUtf8Bytes(record));
const ref = (s: string) => ethers.id(s);
const ZERO = ethers.ZeroHash;

async function setup() {
  const sys = await deploySystem();
  const ledger = await (await ethers.getContractFactory("SalesLedger")).deploy(
    sys.admin.address,
    sys.relayer.address,
    await sys.registry.getAddress(),
    await sys.receipts.getAddress()
  );
  const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
  const confirm = async (amount: bigint, saleRef: string, opts: { customer?: any; by?: any; claimed?: bigint; deadline?: bigint } = {}) => {
    const customer = opts.customer ?? sys.customer;
    const deadline = opts.deadline ?? now + 86_400n;
    const sig = await signSale(sys, customer, sys.merchant.address, amount, saleRef, deadline);
    return ledger.connect(opts.by ?? sys.relayer).recordConfirmedSale(sys.merchant.address, customer.address, opts.claimed ?? amount, saleRef, deadline, sig, seal("offer"));
  };
  return { ...sys, sys, ledger, now, confirm };
}

describe("SalesLedger", () => {
  describe("sales the shop saved by itself", () => {
    it("keeps a dated seal, and not the amount", async () => {
      const { ledger, relayer, merchant, now } = await loadFixture(setup);
      const record = '{"amount":"8000000000","signature":"0xabc"}';
      const tx = ledger.connect(relayer).sealSales([{ merchant: merchant.address, saleRef: ref("a"), seal: seal(record), soldAt: now }]);
      await expect(tx).to.emit(ledger, "SaleSealed").withArgs(merchant.address, ref("a"), seal(record), now);
      expect(await ledger.totalSealed()).to.equal(1n);
      expect(await ledger.verifyRecord(merchant.address, ref("a"), record)).to.equal(true);
      expect(await ledger.verifyRecord(merchant.address, ref("a"), record.replace("8", "9"))).to.equal(false);
      expect(await ledger.verifyRecord(merchant.address, ref("other"), record)).to.equal(false);
    });

    it("skips repeats, unknown shops and empty seals without stopping the rest", async () => {
      const { ledger, relayer, merchant, other, now } = await loadFixture(setup);
      const s = (m: string, r: string, x: string) => ({ merchant: m, saleRef: ref(r), seal: x, soldAt: now });
      await ledger.connect(relayer).sealSales([s(merchant.address, "a", seal("1"))]);
      await ledger.connect(relayer).sealSales([
        s(merchant.address, "a", seal("changed")),
        s(other.address, "b", seal("2")),
        s(merchant.address, "c", ZERO),
        s(merchant.address, "d", seal("3")),
        s(merchant.address, "d", seal("4")),
      ]);
      expect(await ledger.totalSealed()).to.equal(2n);
      expect(await ledger.sealOf(merchant.address, ref("a"))).to.equal(seal("1"));
      expect(await ledger.sealOf(other.address, ref("b"))).to.equal(ZERO);
      expect(await ledger.sealOf(merchant.address, ref("d"))).to.equal(seal("3"));
    });

    it("records a full batch within the gas the relayer sends", async () => {
      const { ledger, relayer, merchant, now } = await loadFixture(setup);
      const batch = Array.from({ length: 50 }, (_, i) => ({ merchant: merchant.address, saleRef: ref(`s${i}`), seal: seal(`r${i}`), soldAt: now }));
      const r = await (await ledger.connect(relayer).sealSales(batch, { gasLimit: 200_000 + 50 * 60_000 })).wait();
      expect(await ledger.totalSealed()).to.equal(50n);
      console.log(`      gas for each sale: ${Number(r!.gasUsed) / 50}`);
    });

    it("marks a removal once, only for a sale that is there, and keeps the sale", async () => {
      const { ledger, relayer, merchant, now } = await loadFixture(setup);
      const L = ledger.connect(relayer);
      await L.markRemoved(merchant.address, ref("a"), seal("x"));
      expect(await ledger.removalOf(merchant.address, ref("a"))).to.equal(ZERO);
      await L.sealSales([{ merchant: merchant.address, saleRef: ref("a"), seal: seal("1"), soldAt: now }]);
      await expect(L.markRemoved(merchant.address, ref("a"), seal("x"))).to.emit(ledger, "SaleRemoved").withArgs(merchant.address, ref("a"), seal("x"));
      await expect(L.markRemoved(merchant.address, ref("a"), seal("y"))).not.to.emit(ledger, "SaleRemoved");
      expect(await ledger.sealOf(merchant.address, ref("a"))).to.equal(seal("1"));
    });
  });

  describe("sales the customer confirmed", () => {
    it("takes an amount of any size, with the customer's signature", async () => {
      const { ledger, merchant, customer, confirm } = await loadFixture(setup);
      const amount = QUSDC(250_000_000);
      await expect(confirm(amount, ref("big"))).to.emit(ledger, "SaleConfirmed");
      expect(await ledger.confirmed(merchant.address, ref("big"))).to.equal(true);
      expect(await ledger.totalConfirmedVolume()).to.equal(amount);
      const [e] = await ledger.queryFilter(ledger.filters.SaleConfirmed());
      expect(e.args.customer).to.equal(customer.address);
      expect(e.args.amount).to.equal(amount);
      expect(e.args.seal).to.equal(seal("offer"));
    });

    it("refuses a changed amount, another customer's signature, a late one and a repeat", async () => {
      const s = await loadFixture(setup);
      const { ledger, relayer, merchant, customer, other, now, confirm, sys } = s;
      await expect(confirm(QUSDC(10_000), ref("a"), { claimed: QUSDC(90_000) })).to.be.revertedWithCustomError(ledger, "InvalidCustomerSignature");
      const sig = await signSale(sys, other, merchant.address, 5n, ref("a"), now + 999n);
      await expect(ledger.connect(relayer).recordConfirmedSale(merchant.address, customer.address, 5n, ref("a"), now + 999n, sig, ZERO)).to.be.revertedWithCustomError(ledger, "InvalidCustomerSignature");
      await expect(confirm(5n, ref("a"), { deadline: now - 1n })).to.be.revertedWithCustomError(ledger, "SignatureExpired");
      await expect(confirm(0n, ref("a"))).to.be.revertedWithCustomError(ledger, "ZeroAmount");
      await expect(confirm(5n, ref("a"), { customer: merchant })).to.be.revertedWithCustomError(ledger, "SelfSale");
      await confirm(5n, ref("a"));
      await expect(confirm(5n, ref("a"))).to.be.revertedWithCustomError(ledger, "SaleRefUsed");
    });

    it("refuses a sale that already has a receipt", async () => {
      const { ledger, receipts, merchant, customer, now, confirm, sys } = await loadFixture(setup);
      const sig = await signSale(sys, customer, merchant.address, QUSDC(100), ref("old"), now + 86_400n);
      await receipts.connect(merchant).recordAttestedSale(customer.address, QUSDC(100), ref("old"), now + 86_400n, sig);
      await expect(confirm(QUSDC(100), ref("old"))).to.be.revertedWithCustomError(ledger, "SaleRefUsed");
    });

    it("takes a sale the shop sealed first, when the customer scans after all", async () => {
      const { ledger, relayer, merchant, now, confirm } = await loadFixture(setup);
      await ledger.connect(relayer).sealSales([{ merchant: merchant.address, saleRef: ref("a"), seal: seal("1"), soldAt: now }]);
      await expect(confirm(QUSDC(7), ref("a"))).to.emit(ledger, "SaleConfirmed");
    });

    it("refuses a shop that is unknown or closed", async () => {
      const { ledger, relayer, registry, merchant, other, customer, now, confirm, sys } = await loadFixture(setup);
      const sig = await signSale(sys, customer, other.address, 5n, ref("a"), now + 999n);
      await expect(ledger.connect(relayer).recordConfirmedSale(other.address, customer.address, 5n, ref("a"), now + 999n, sig, ZERO)).to.be.revertedWithCustomError(ledger, "MerchantNotRegistered");
      await registry.connect(merchant).deactivate();
      await expect(confirm(5n, ref("a"))).to.be.revertedWithCustomError(ledger, "MerchantInactive");
    });
  });

  it("lets only the recorder write, and the admin replace it", async () => {
    const { ledger, admin, relayer, merchant, other, now, confirm } = await loadFixture(setup);
    const one = [{ merchant: merchant.address, saleRef: ref("a"), seal: seal("1"), soldAt: now }];
    for (const who of [admin, merchant, other]) {
      await expect(ledger.connect(who).sealSales(one)).to.be.revertedWithCustomError(ledger, "AccessControlUnauthorizedAccount");
      await expect(ledger.connect(who).markRemoved(merchant.address, ref("a"), seal("1"))).to.be.revertedWithCustomError(ledger, "AccessControlUnauthorizedAccount");
      await expect(confirm(5n, ref("a"), { by: who })).to.be.revertedWithCustomError(ledger, "AccessControlUnauthorizedAccount");
    }
    const role = await ledger.RECORDER_ROLE();
    await ledger.connect(admin).revokeRole(role, relayer.address);
    await ledger.connect(admin).grantRole(role, other.address);
    await expect(ledger.connect(relayer).sealSales(one)).to.be.revertedWithCustomError(ledger, "AccessControlUnauthorizedAccount");
    await expect(ledger.connect(other).sealSales(one)).to.emit(ledger, "SaleSealed");
  });
});
