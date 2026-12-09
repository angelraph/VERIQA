// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

// Pulls OpenZeppelin 5.0.2's TimelockController into the build so Hardhat emits
// its artifact. scripts/timelock-handover.ts deploys it unmodified; Veriga adds
// no timelock code of its own.
import "@openzeppelin/contracts/governance/TimelockController.sol";
