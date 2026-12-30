import { ethers, network, run } from "hardhat";
import fs from "node:fs";
import path from "node:path";

/// Launches SalesLedger, the contract that takes every cash sale of any size.
/// It touches nothing that is already live. Run it once, with the deployer key
/// in contracts/.env:
///
///   npm run deploy:ledger
///
/// RELAYER_ADDRESS is the wallet that writes sales. When it isn't set, the live
/// site is asked which one it uses.
async function main() {
  const live = network.name === "qieMainnet";
  if (!live && network.name !== "localFork") throw new Error("Use --network qieMainnet (or localFork for a rehearsal).");
  const file = path.join(__dirname, "../deployments/qieMainnet.json");
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error("No key found. Put DEPLOYER_PRIVATE_KEY in contracts/.env first.");
  if (live && saved.contracts.SalesLedger) {
    console.log(`Already launched: ${saved.contracts.SalesLedger}`);
    return;
  }
  const balance = await ethers.provider.getBalance(deployer.address);
  console.log(`Network:  ${network.name}`);
  console.log(`Your wallet: ${deployer.address} (${ethers.formatEther(balance)} QIE)`);
  if (live && deployer.address.toLowerCase() !== saved.deployer.toLowerCase()) {
    throw new Error(`This key is not Veriga's deployer wallet (${saved.deployer}). Nothing was sent.`);
  }

  const relayer = process.env.RELAYER_ADDRESS || (await (await fetch("https://veriga.xyz/api/relay/status")).json()).relayer;
  if (!ethers.isAddress(relayer)) throw new Error("Couldn't find the relayer's address. Nothing was sent.");
  const args = [process.env.ADMIN_ADDRESS || deployer.address, relayer, saved.contracts.MerchantRegistry, saved.contracts.PaymentReceipts];
  // A wrong address here could never be changed later.
  for (const a of [args[2], args[3]]) if ((await ethers.provider.getCode(a)) === "0x") throw new Error(`No contract at ${a}. Nothing was sent.`);

  const factory = await ethers.getContractFactory("SalesLedger");
  const ledger = await factory.deploy(...(args as [string, string, string, string]));
  await ledger.waitForDeployment();
  const address = await ledger.getAddress();
  const receipt = await ledger.deploymentTransaction()!.wait();
  if (!(await ledger.hasRole(await ledger.RECORDER_ROLE(), relayer))) throw new Error("The relayer can't write to it. Tell Claude before going on.");
  console.log(`\nSalesLedger is live: ${address}`);
  console.log(`Cost: ${ethers.formatEther(receipt!.gasUsed * receipt!.gasPrice)} QIE`);

  if (!live) return;
  saved.contracts.SalesLedger = address;
  saved.constructorArgs.SalesLedger = args;
  fs.writeFileSync(file, `${JSON.stringify(saved, null, 2)}\n`);
  console.log("Saved in deployments/qieMainnet.json. Now tell Claude it is done.");
  await run("verify:verify", { address, constructorArguments: args }).catch(() => console.log("(Publishing the source code can be done later. The contract itself is fine.)"));
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
