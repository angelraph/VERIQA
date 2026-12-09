import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import { deploySystem } from "./fixture";
import { runHandover, runExecute, MIN_DELAY, ACCEPT_SALT } from "../scripts/timelock-handover";

const quiet = () => {};

async function expectRejects(p: Promise<unknown>, re: RegExp) {
  let err: unknown;
  try { await p; } catch (e) { err = e; }
  expect(err, "expected the call to fail").to.be.instanceOf(Error);
  expect((err as Error).message).to.match(re);
}

/// The live setup before the timelock: the deployer administers the registry
/// and the oracle and owns the LenderVault, and the vault is already the only
/// WorkingCapitalPool admin (scripts/vault-handover.ts).
async function liveSetup() {
  const sys = await deploySystem();
  const { admin, pool, qusdc } = sys;
  const vault = await (await ethers.getContractFactory("LenderVault")).deploy(
    await qusdc.getAddress(),
    await pool.getAddress(),
    admin.address
  );
  const ROLE = await pool.DEFAULT_ADMIN_ROLE();
  await pool.connect(admin).withdrawLiquidity(await qusdc.balanceOf(await pool.getAddress()));
  await pool.connect(admin).grantRole(ROLE, await vault.getAddress());
  await pool.connect(admin).renounceRole(ROLE, admin.address);

  const addresses = {
    MerchantRegistry: await sys.registry.getAddress(),
    TrustScoreOracle: await sys.oracle.getAddress(),
    LenderVault: await vault.getAddress(),
    WorkingCapitalPool: await pool.getAddress(),
  };
  return { ...sys, vault, addresses, ADMIN: ROLE };
}

async function handedOver() {
  const sys = await liveSetup();
  const res = await runHandover({ signer: sys.admin, addresses: sys.addresses, log: quiet });
  const timelock = await ethers.getContractAt("TimelockController", res.timelock!);
  return { ...sys, res, timelock };
}

describe("Timelock handover", () => {
  it("dry run sends nothing", async () => {
    const { admin, registry, oracle, vault, addresses, ADMIN } = await loadFixture(liveSetup);
    const before = await ethers.provider.getTransactionCount(admin.address);
    const lines: string[] = [];
    const res = await runHandover({ signer: admin, addresses, dryRun: true, log: (l) => lines.push(l) });
    expect(res.timelock).to.equal(undefined);
    expect(await ethers.provider.getTransactionCount(admin.address)).to.equal(before);
    expect(await registry.hasRole(ADMIN, admin.address)).to.equal(true);
    expect(await oracle.hasRole(ADMIN, admin.address)).to.equal(true);
    expect(await vault.owner()).to.equal(admin.address);
    expect(lines.join("\n")).to.include("DRY RUN");
    expect(lines.join("\n")).to.include("current role holders");
  });

  it("deploys a 48h timelock with open execution and no admin", async () => {
    const { admin, timelock } = await loadFixture(handedOver);
    expect(await timelock.getMinDelay()).to.equal(MIN_DELAY);
    expect(MIN_DELAY).to.equal(172_800n);
    expect(await timelock.hasRole(await timelock.PROPOSER_ROLE(), admin.address)).to.equal(true);
    expect(await timelock.hasRole(await timelock.CANCELLER_ROLE(), admin.address)).to.equal(true);
    expect(await timelock.hasRole(await timelock.EXECUTOR_ROLE(), ethers.ZeroAddress)).to.equal(true);
    expect(await timelock.hasRole(await timelock.DEFAULT_ADMIN_ROLE(), admin.address)).to.equal(false);
    expect(await timelock.hasRole(await timelock.DEFAULT_ADMIN_ROLE(), await timelock.getAddress())).to.equal(true);
  });

  it("the deployer loses admin and the timelock holds it", async () => {
    const { admin, other, registry, oracle, timelock, ADMIN } = await loadFixture(handedOver);
    const tl = await timelock.getAddress();
    for (const c of [registry, oracle]) {
      expect(await c.hasRole(ADMIN, admin.address)).to.equal(false);
      expect(await c.hasRole(ADMIN, tl)).to.equal(true);
    }
    // The old admin can no longer change roles directly.
    await expect(oracle.connect(admin).grantRole(await oracle.UPDATER_ROLE(), other.address))
      .to.be.revertedWithCustomError(oracle, "AccessControlUnauthorizedAccount");
    await expect(registry.connect(admin).grantRole(await registry.ATTESTER_ROLE(), other.address))
      .to.be.revertedWithCustomError(registry, "AccessControlUnauthorizedAccount");
  });

  it("the hot updater keeps publishing scores and attesting", async () => {
    const { admin, merchant, registry, oracle } = await loadFixture(handedOver);
    expect(await oracle.hasRole(await oracle.UPDATER_ROLE(), admin.address)).to.equal(true);
    expect(await registry.hasRole(await registry.ATTESTER_ROLE(), admin.address)).to.equal(true);
    await expect(oracle.connect(admin).publishScore(merchant.address, 720, 1, ethers.id("inputs")))
      .to.emit(oracle, "ScorePublished");
    expect(await oracle.getScore(merchant.address)).to.equal(720);
    await expect(registry.connect(admin).attestQiePassVerified(merchant.address, ethers.id("kyc")))
      .to.emit(registry, "MerchantPassVerified");
  });

  it("hands hot roles to a separate UPDATER_ADDRESS before renouncing", async () => {
    const sys = await loadFixture(liveSetup);
    const hot = sys.relayer;
    await runHandover({ signer: sys.admin, addresses: sys.addresses, updater: hot.address, log: quiet });
    expect(await sys.oracle.hasRole(await sys.oracle.UPDATER_ROLE(), hot.address)).to.equal(true);
    expect(await sys.registry.hasRole(await sys.registry.ATTESTER_ROLE(), hot.address)).to.equal(true);
    await sys.oracle.connect(hot).publishScore(sys.merchant.address, 500, 1, ethers.ZeroHash);
    await sys.registry.connect(hot).attestQiePassVerified(sys.merchant.address, ethers.ZeroHash);
  });

  it("a role change through the timelock reverts before 48h and succeeds after", async () => {
    const { admin, other, customer, oracle, timelock } = await loadFixture(handedOver);
    const UPDATER = await oracle.UPDATER_ROLE();
    const target = await oracle.getAddress();
    const data = oracle.interface.encodeFunctionData("grantRole", [UPDATER, other.address]);
    const salt = ethers.id("add-updater");

    // Shorter than 48h is refused, and only the proposer may schedule.
    await expect(timelock.connect(admin).schedule(target, 0, data, ethers.ZeroHash, salt, MIN_DELAY - 1n))
      .to.be.revertedWithCustomError(timelock, "TimelockInsufficientDelay");
    await expect(timelock.connect(customer).schedule(target, 0, data, ethers.ZeroHash, salt, MIN_DELAY))
      .to.be.revertedWithCustomError(timelock, "AccessControlUnauthorizedAccount");

    await timelock.connect(admin).schedule(target, 0, data, ethers.ZeroHash, salt, MIN_DELAY);
    await expect(timelock.connect(customer).execute(target, 0, data, ethers.ZeroHash, salt))
      .to.be.revertedWithCustomError(timelock, "TimelockUnexpectedOperationState");

    await time.increase(MIN_DELAY - 10n);
    await expect(timelock.connect(customer).execute(target, 0, data, ethers.ZeroHash, salt))
      .to.be.revertedWithCustomError(timelock, "TimelockUnexpectedOperationState");
    expect(await oracle.hasRole(UPDATER, other.address)).to.equal(false);

    await time.increase(10n);
    // Execution is open to anyone once the delay has passed.
    await timelock.connect(customer).execute(target, 0, data, ethers.ZeroHash, salt);
    expect(await oracle.hasRole(UPDATER, other.address)).to.equal(true);
  });

  it("the proposer can cancel a scheduled change", async () => {
    const { admin, other, oracle, timelock } = await loadFixture(handedOver);
    const target = await oracle.getAddress();
    const data = oracle.interface.encodeFunctionData("grantRole", [await oracle.UPDATER_ROLE(), other.address]);
    const salt = ethers.id("cancel-me");
    await timelock.connect(admin).schedule(target, 0, data, ethers.ZeroHash, salt, MIN_DELAY);
    const id = await timelock.hashOperation(target, 0, data, ethers.ZeroHash, salt);
    await timelock.connect(admin).cancel(id);
    await time.increase(MIN_DELAY);
    await expect(timelock.execute(target, 0, data, ethers.ZeroHash, salt))
      .to.be.revertedWithCustomError(timelock, "TimelockUnexpectedOperationState");
  });

  it("vault ownership is accepted through the timelock after 48h", async () => {
    const { admin, customer, vault, timelock, res } = await loadFixture(handedOver);
    const tl = await timelock.getAddress();
    expect(await vault.owner()).to.equal(admin.address);
    expect(await vault.pendingOwner()).to.equal(tl);
    expect(res.acceptScheduled).to.equal(true);
    expect(res.acceptOp.salt).to.equal(ACCEPT_SALT);
    expect(await timelock.isOperationPending(res.acceptOp.id)).to.equal(true);

    const { target, value, data, predecessor, salt } = res.acceptOp;
    await expect(timelock.connect(customer).execute(target, value, data, predecessor, salt))
      .to.be.revertedWithCustomError(timelock, "TimelockUnexpectedOperationState");
    await expectRejects(runExecute({ signer: customer, timelock: tl, vault: await vault.getAddress(), log: quiet }), /not ready yet/);

    await time.increase(MIN_DELAY);
    await runExecute({ signer: customer, timelock: tl, vault: await vault.getAddress(), log: quiet });
    expect(await vault.owner()).to.equal(tl);
    expect(await vault.pendingOwner()).to.equal(ethers.ZeroAddress);
    await expect(vault.connect(admin).pauseLending()).to.be.revertedWithCustomError(vault, "OwnableUnauthorizedAccount");
  });

  it("with a separate TIMELOCK_PROPOSER, prints the op and that proposer schedules it", async () => {
    const sys = await loadFixture(liveSetup);
    const proposer = sys.other;
    const lines: string[] = [];
    const res = await runHandover({ signer: sys.admin, addresses: sys.addresses, proposer: proposer.address, log: (l) => lines.push(l) });
    const timelock = await ethers.getContractAt("TimelockController", res.timelock!);
    expect(res.acceptScheduled).to.equal(false);
    expect(await timelock.hasRole(await timelock.PROPOSER_ROLE(), sys.admin.address)).to.equal(false);
    expect(lines.join("\n")).to.include(res.acceptOp.id);

    const { target, value, data, predecessor, salt, delay } = res.acceptOp;
    await timelock.connect(proposer).schedule(target, value, data, predecessor, salt, delay);
    await time.increase(MIN_DELAY);
    await timelock.connect(sys.customer).execute(target, value, data, predecessor, salt);
    expect(await sys.vault.owner()).to.equal(res.timelock);
  });

  it("leaves WorkingCapitalPool alone: the vault stays its only admin", async () => {
    const { admin, pool, vault, timelock, ADMIN } = await loadFixture(handedOver);
    expect(await pool.hasRole(ADMIN, await vault.getAddress())).to.equal(true);
    expect(await pool.hasRole(ADMIN, admin.address)).to.equal(false);
    expect(await pool.hasRole(ADMIN, await timelock.getAddress())).to.equal(false);
  });

  it("re-running with the saved timelock changes nothing", async () => {
    const { admin, addresses, timelock, registry, ADMIN, res } = await loadFixture(handedOver);
    const tl = await timelock.getAddress();
    const again = await runHandover({ signer: admin, addresses: { ...addresses, TimelockController: tl }, log: quiet });
    expect(again.timelock).to.equal(tl);
    expect(again.acceptOp.id).to.equal(res.acceptOp.id);
    expect(await registry.hasRole(ADMIN, tl)).to.equal(true);
    expect(await registry.hasRole(ADMIN, admin.address)).to.equal(false);
  });

  it("refuses to run from an account that is not the admin", async () => {
    const { customer, addresses } = await loadFixture(liveSetup);
    await expectRejects(runHandover({ signer: customer, addresses, dryRun: true, log: quiet }), /not DEFAULT_ADMIN_ROLE/);
  });
});
