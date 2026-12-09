import { ethers, network } from "hardhat";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import fs from "node:fs";
import path from "node:path";

/// Puts Veriga's admin keys behind a 48-hour OpenZeppelin TimelockController.
///
/// After this runs, no single key can change who administers MerchantRegistry,
/// TrustScoreOracle or LenderVault without announcing it on-chain 48 hours
/// ahead. Shops and lenders get two days to see a change coming and leave.
///
///   PHASE=handover (default)
///     1. deploy TimelockController (OZ 5.0.2), min delay 48h.
///        proposer + canceller: TIMELOCK_PROPOSER (default: the deployer)
///        executor: address(0), so anyone can execute a ready operation
///        admin: none, the timelock administers itself
///     2. MerchantRegistry + TrustScoreOracle: make sure the hot updater
///        (UPDATER_ADDRESS, default: the deployer) holds ATTESTER_ROLE /
///        UPDATER_ROLE, grant DEFAULT_ADMIN_ROLE to the timelock, then the
///        deployer renounces DEFAULT_ADMIN_ROLE (irreversible)
///     3. LenderVault.transferOwnership(timelock) (Ownable2Step), then schedule
///        the timelock operation that calls acceptOwnership(), or print it for
///        TIMELOCK_PROPOSER to schedule when that is a different address
///   PHASE=execute
///     after 48h, execute the acceptOwnership operation (any account may send it)
///
///   DRY_RUN=1 (or --dry-run when run with ts-node directly) prints the plan and
///   current role holders and sends nothing.
///   CONFIRM=1 is required for a real (non-dry) handover on QIE mainnet.
///   DEP_FILE=<path> uses another deployments file (e.g. a scratch copy on a fork).
///   IMPERSONATE=<address> rehearses as that address on a local fork, no key needed.
///
/// WorkingCapitalPool is deliberately untouched: its only admin is already the
/// LenderVault (scripts/vault-handover.ts), so it moves under the timelock
/// together with the vault. The script checks and reports this.

export const MIN_DELAY = 48n * 60n * 60n;
export const ACCEPT_SALT = ethers.id("veriga.timelock.LenderVault.acceptOwnership.v1");
const ZERO_HASH = ethers.ZeroHash;
const GAS = { gasLimit: 300_000 };
const DEPLOY_GAS = { gasLimit: 4_000_000 };

export interface HandoverAddresses {
  MerchantRegistry: string;
  TrustScoreOracle: string;
  LenderVault: string;
  WorkingCapitalPool?: string;
  /// An already-deployed timelock to reuse (a re-run after a partial handover).
  TimelockController?: string;
}

export interface HandoverOptions {
  signer: HardhatEthersSigner;
  addresses: HandoverAddresses;
  proposer?: string;
  updater?: string;
  dryRun?: boolean;
  log?: (line: string) => void;
  /// Called as soon as the timelock exists, so the caller can save its address
  /// before any later step can fail.
  onTimelockDeployed?: (address: string) => void;
}

export interface AcceptOp {
  target: string;
  value: bigint;
  data: string;
  predecessor: string;
  salt: string;
  delay: bigint;
  id: string;
}

export interface HandoverResult {
  timelock?: string;
  proposer: string;
  updater: string;
  acceptOp: AcceptOp;
  acceptScheduled: boolean;
}

const yes = (b: boolean) => (b ? "yes" : "no ");

async function acceptOpFor(vaultAddr: string): Promise<Omit<AcceptOp, "id">> {
  const vault = await ethers.getContractAt("LenderVault", vaultAddr);
  return {
    target: vaultAddr,
    value: 0n,
    data: vault.interface.encodeFunctionData("acceptOwnership"),
    predecessor: ZERO_HASH,
    salt: ACCEPT_SALT,
    delay: MIN_DELAY,
  };
}

export async function runHandover(opts: HandoverOptions): Promise<HandoverResult> {
  const log = opts.log ?? console.log;
  const signer = opts.signer;
  const deployer = signer.address;
  const proposer = ethers.getAddress(opts.proposer || deployer);
  const updater = ethers.getAddress(opts.updater || deployer);
  const a = opts.addresses;

  const registry = await ethers.getContractAt("MerchantRegistry", a.MerchantRegistry, signer);
  const oracle = await ethers.getContractAt("TrustScoreOracle", a.TrustScoreOracle, signer);
  const vault = await ethers.getContractAt("LenderVault", a.LenderVault, signer);
  const ADMIN = await registry.DEFAULT_ADMIN_ROLE();
  const ATTESTER = await registry.ATTESTER_ROLE();
  const UPDATER = await oracle.UPDATER_ROLE();

  let tlAddr = a.TimelockController ? ethers.getAddress(a.TimelockController) : undefined;

  // ---- current state ---------------------------------------------------
  // Role changes go through the plain AccessControl interface both contracts share.
  const ac = (addr: string) => ethers.getContractAt("AccessControl", addr, signer);
  const acs = [
    { name: "MerchantRegistry", c: await ac(a.MerchantRegistry), hot: ATTESTER, hotName: "ATTESTER_ROLE" },
    { name: "TrustScoreOracle", c: await ac(a.TrustScoreOracle), hot: UPDATER, hotName: "UPDATER_ROLE" },
  ];

  log(`signer (current admin)  ${deployer}`);
  log(`timelock proposer       ${proposer}${proposer === deployer ? " (deployer)" : ""}`);
  log(`hot updater             ${updater}${updater === deployer ? " (deployer)" : ""}`);
  log(`timelock                ${tlAddr ?? "(not deployed yet)"}`);
  log("");
  log("current role holders:");
  for (const { name, c, hot, hotName } of acs) {
    log(`  ${name} ${await c.getAddress()}`);
    log(`    DEFAULT_ADMIN_ROLE  deployer ${yes(await c.hasRole(ADMIN, deployer))}` +
      (tlAddr ? `  timelock ${yes(await c.hasRole(ADMIN, tlAddr))}` : ""));
    log(`    ${hotName.padEnd(18)}  deployer ${yes(await c.hasRole(hot, deployer))}` +
      (updater !== deployer ? `  updater ${yes(await c.hasRole(hot, updater))}` : ""));
  }
  const vaultOwner = await vault.owner();
  const vaultPending = await vault.pendingOwner();
  log(`  LenderVault ${a.LenderVault}`);
  log(`    owner ${vaultOwner}, pendingOwner ${vaultPending}`);

  if (a.WorkingCapitalPool) {
    const pool = await ethers.getContractAt("WorkingCapitalPool", a.WorkingCapitalPool, signer);
    const vaultIsAdmin = await pool.hasRole(ADMIN, a.LenderVault);
    const deployerIsAdmin = await pool.hasRole(ADMIN, deployer);
    log(`  WorkingCapitalPool ${a.WorkingCapitalPool} (not touched)`);
    log(`    DEFAULT_ADMIN_ROLE  LenderVault ${yes(vaultIsAdmin)}  deployer ${yes(deployerIsAdmin)}`);
    if (!vaultIsAdmin || deployerIsAdmin) {
      log("    WARNING: the pool is not administered by the vault alone. Run scripts/vault-handover.ts first,");
      log("    otherwise the pool keeps an admin outside the timelock.");
    }
  }
  log("");

  // ---- preflight: refuse anything that would strand a contract ----------
  const acPlan: ((typeof acs)[number] & { act: boolean })[] = [];
  for (const { name, c, hot, hotName } of acs) {
    const deployerAdmin = await c.hasRole(ADMIN, deployer);
    const timelockAdmin = tlAddr ? await c.hasRole(ADMIN, tlAddr) : false;
    if (!deployerAdmin && !timelockAdmin) throw new Error(`${name}: the signer is not DEFAULT_ADMIN_ROLE and neither is the timelock.`);
    acPlan.push({ name, c, hot, hotName, act: deployerAdmin });
  }
  const vaultDone = tlAddr !== undefined && (vaultOwner === tlAddr || vaultPending === tlAddr);
  if (!vaultDone && vaultOwner !== deployer) throw new Error(`LenderVault: owner is ${vaultOwner}, not the signer.`);

  const opBase = await acceptOpFor(a.LenderVault);

  // ---- plan --------------------------------------------------------------
  log("plan:");
  log(tlAddr
    ? `  1. reuse TimelockController ${tlAddr}`
    : `  1. deploy TimelockController(minDelay ${MIN_DELAY}s = 48h, proposers [${proposer}], executors [0x0 = anyone], admin 0x0)`);
  for (const p of acPlan) {
    if (!p.act) { log(`  -  ${p.name}: already handed over, skip`); continue; }
    log(`  2. ${p.name}: keep ${p.hotName} on ${updater}, grantRole(DEFAULT_ADMIN_ROLE, timelock), deployer renounceRole(DEFAULT_ADMIN_ROLE)  [irreversible]`);
  }
  log(vaultDone
    ? "  -  LenderVault: ownership already moving to the timelock, skip transferOwnership"
    : "  3. LenderVault.transferOwnership(timelock)");
  log(`  4. timelock op LenderVault.acceptOwnership(): target ${opBase.target}, data ${opBase.data}, salt ${opBase.salt}, delay ${opBase.delay}s`);
  log(proposer === deployer
    ? "     scheduled now by the deployer (it is the proposer); executable by anyone after 48h"
    : `     must be scheduled by ${proposer} (the proposer); calldata printed below`);
  log("");

  if (opts.dryRun) {
    log("DRY RUN: nothing sent.");
    return { timelock: tlAddr, proposer, updater, acceptOp: { ...opBase, id: "(timelock not deployed)" }, acceptScheduled: false };
  }

  // ---- 1. timelock -------------------------------------------------------
  let timelock;
  if (tlAddr) {
    timelock = await ethers.getContractAt("TimelockController", tlAddr, signer);
  } else {
    const factory = await ethers.getContractFactory("TimelockController", signer);
    timelock = await factory.deploy(MIN_DELAY, [proposer], [ethers.ZeroAddress], ethers.ZeroAddress, DEPLOY_GAS);
    await timelock.waitForDeployment();
    tlAddr = await timelock.getAddress();
    log(`deployed TimelockController ${tlAddr}, tx ${timelock.deploymentTransaction()?.hash}`);
    opts.onTimelockDeployed?.(tlAddr);
  }
  // Check the timelock is what we think before giving it anything.
  if ((await timelock.getMinDelay()) !== MIN_DELAY) throw new Error(`timelock min delay is ${await timelock.getMinDelay()}, expected ${MIN_DELAY}`);
  if (!(await timelock.hasRole(await timelock.PROPOSER_ROLE(), proposer))) throw new Error("timelock: proposer lacks PROPOSER_ROLE");
  if (!(await timelock.hasRole(await timelock.CANCELLER_ROLE(), proposer))) throw new Error("timelock: proposer lacks CANCELLER_ROLE");
  if (!(await timelock.hasRole(await timelock.EXECUTOR_ROLE(), ethers.ZeroAddress))) throw new Error("timelock: execution is not open to anyone");
  if (await timelock.hasRole(await timelock.DEFAULT_ADMIN_ROLE(), deployer)) throw new Error("timelock: the deployer is its admin, expected none");

  // ---- 2. access-controlled contracts -------------------------------------
  for (const p of acPlan) {
    if (!p.act) continue;
    if (!(await p.c.hasRole(p.hot, updater))) {
      const tx = await p.c.grantRole(p.hot, updater, GAS);
      await tx.wait();
      log(`${p.name}: granted ${p.hotName} to updater ${updater}, tx ${tx.hash}`);
    }
    if (!(await p.c.hasRole(ADMIN, tlAddr))) {
      const tx = await p.c.grantRole(ADMIN, tlAddr, GAS);
      await tx.wait();
      log(`${p.name}: granted DEFAULT_ADMIN_ROLE to timelock, tx ${tx.hash}`);
    }
    if (!(await p.c.hasRole(ADMIN, tlAddr))) throw new Error(`${p.name}: timelock does not hold admin, not renouncing`);
    const tx = await p.c.renounceRole(ADMIN, deployer, GAS);
    await tx.wait();
    log(`${p.name}: deployer renounced DEFAULT_ADMIN_ROLE, tx ${tx.hash}`);
  }

  // ---- 3. vault ownership ------------------------------------------------
  if ((await vault.owner()) === deployer && (await vault.pendingOwner()) !== tlAddr) {
    const tx = await vault.transferOwnership(tlAddr, GAS);
    await tx.wait();
    log(`LenderVault: transferOwnership(timelock) started, tx ${tx.hash}`);
  }

  // ---- 4. schedule acceptOwnership ---------------------------------------
  const id = await timelock.hashOperation(opBase.target, opBase.value, opBase.data, opBase.predecessor, opBase.salt);
  const acceptOp: AcceptOp = { ...opBase, id };
  let acceptScheduled = await timelock.isOperation(id);
  if ((await vault.owner()) === tlAddr) {
    log("LenderVault: the timelock already owns it");
  } else if (acceptScheduled) {
    log(`acceptOwnership op ${id} already scheduled, ready at ${await timelock.getTimestamp(id)}`);
  } else if (proposer === deployer) {
    const tx = await timelock.schedule(opBase.target, opBase.value, opBase.data, opBase.predecessor, opBase.salt, opBase.delay, GAS);
    await tx.wait();
    acceptScheduled = true;
    log(`scheduled acceptOwnership op ${id}, ready at unix ${await timelock.getTimestamp(id)}, tx ${tx.hash}`);
  } else {
    const data = timelock.interface.encodeFunctionData("schedule", [opBase.target, opBase.value, opBase.data, opBase.predecessor, opBase.salt, opBase.delay]);
    log(`${proposer} must send this to the timelock ${tlAddr} to schedule acceptOwnership:`);
    log(`  to   ${tlAddr}`);
    log(`  data ${data}`);
    log(`  op id ${id}`);
  }

  log("");
  log("final state:");
  for (const p of acPlan) {
    log(`  ${p.name}: timelock admin ${yes(await p.c.hasRole(ADMIN, tlAddr))}  deployer admin ${yes(await p.c.hasRole(ADMIN, deployer))}  updater ${p.hotName} ${yes(await p.c.hasRole(p.hot, updater))}`);
  }
  log(`  LenderVault: owner ${await vault.owner()}, pendingOwner ${await vault.pendingOwner()}`);
  return { timelock: tlAddr, proposer, updater, acceptOp, acceptScheduled };
}

/// Executes the scheduled acceptOwnership once its 48h delay has passed.
export async function runExecute(opts: { signer: HardhatEthersSigner; timelock: string; vault: string; dryRun?: boolean; log?: (l: string) => void }) {
  const log = opts.log ?? console.log;
  const timelock = await ethers.getContractAt("TimelockController", opts.timelock, opts.signer);
  const vault = await ethers.getContractAt("LenderVault", opts.vault, opts.signer);
  const op = await acceptOpFor(opts.vault);
  const id = await timelock.hashOperation(op.target, op.value, op.data, op.predecessor, op.salt);
  if ((await vault.owner()) === ethers.getAddress(opts.timelock)) {
    log("LenderVault: the timelock already owns it");
    return;
  }
  if (!(await timelock.isOperation(id))) throw new Error(`acceptOwnership op ${id} is not scheduled`);
  if (!(await timelock.isOperationReady(id))) {
    const eta = await timelock.getTimestamp(id);
    const now = BigInt((await ethers.provider.getBlock("latest"))!.timestamp);
    throw new Error(`acceptOwnership op ${id} is not ready yet: ready at unix ${eta}, ${eta - now}s from now`);
  }
  if (opts.dryRun) { log(`DRY RUN: op ${id} is ready; would execute it`); return; }
  const tx = await timelock.execute(op.target, op.value, op.data, op.predecessor, op.salt, GAS);
  await tx.wait();
  log(`executed acceptOwnership, tx ${tx.hash}; LenderVault owner is now ${await vault.owner()}`);
}

async function main() {
  const phase = process.env.PHASE ?? "handover";
  const dryRun = process.env.DRY_RUN === "1" || process.argv.includes("--dry-run");
  const file = process.env.DEP_FILE ?? path.resolve(__dirname, `../deployments/${network.name}.json`);
  const dep = JSON.parse(fs.readFileSync(file, "utf8"));
  const chainId = (await ethers.provider.getNetwork()).chainId;
  if (BigInt(dep.chainId) !== chainId) throw new Error(`${file} is for chain ${dep.chainId}, connected to ${chainId}`);

  let signer = process.env.IMPERSONATE
    ? await ethers.getImpersonatedSigner(process.env.IMPERSONATE)
    : (await ethers.getSigners())[0];
  // A dry run only reads, so it works without a key: it reads as the recorded deployer.
  if (!signer && dryRun) signer = new ethers.VoidSigner(dep.deployer, ethers.provider) as unknown as HardhatEthersSigner;
  if (!signer) throw new Error("No signer. Set DEPLOYER_PRIVATE_KEY in contracts/.env (it is never printed).");
  console.log(`network ${network.name} (chain ${chainId}), deployments ${file}${dryRun ? ", DRY RUN" : ""}\n`);

  const save = () => fs.writeFileSync(file, JSON.stringify(dep, null, 2) + "\n");

  if (phase === "execute") {
    if (!dep.contracts.TimelockController) throw new Error("No TimelockController in the deployments file. Run the handover first.");
    await runExecute({ signer, timelock: dep.contracts.TimelockController, vault: dep.contracts.LenderVault, dryRun });
    return;
  }
  if (phase !== "handover") throw new Error(`Unknown PHASE ${phase}`);

  if (!dryRun && chainId === 1990n && process.env.CONFIRM !== "1") {
    throw new Error("This renounces the deployer's admin roles on QIE mainnet for good. Run with DRY_RUN=1 first, then CONFIRM=1.");
  }

  const proposer = process.env.TIMELOCK_PROPOSER || signer.address;
  const res = await runHandover({
    signer,
    addresses: dep.contracts,
    proposer,
    updater: process.env.UPDATER_ADDRESS,
    dryRun,
    onTimelockDeployed: (addr) => {
      dep.contracts.TimelockController = addr;
      dep.constructorArgs = dep.constructorArgs ?? {};
      dep.constructorArgs.TimelockController = [Number(MIN_DELAY), [ethers.getAddress(proposer)], [ethers.ZeroAddress], ethers.ZeroAddress];
      save();
      console.log(`saved timelock address to ${file}`);
    },
  });
  if (dryRun) return;

  dep.timelock = {
    minDelay: Number(MIN_DELAY),
    proposer: res.proposer,
    canceller: res.proposer,
    executor: ethers.ZeroAddress,
    hotUpdater: res.updater,
    handedOverAt: new Date().toISOString(),
    ops: {
      LenderVaultAcceptOwnership: {
        id: res.acceptOp.id,
        target: res.acceptOp.target,
        data: res.acceptOp.data,
        predecessor: res.acceptOp.predecessor,
        salt: res.acceptOp.salt,
        scheduled: res.acceptScheduled,
      },
    },
  };
  save();
  console.log(`\nsaved timelock details to ${file}`);
  console.log("after 48h, anyone can finish the vault handover with:");
  console.log(`  PHASE=execute npx hardhat run scripts/timelock-handover.ts --network ${network.name}`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
