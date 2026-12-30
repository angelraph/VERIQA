// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import "./MerchantRegistry.sol";
import "./PaymentReceipts.sol";

/// @title SalesLedger
/// @notice Puts every cash and bank-transfer sale of a Veriga shop on QIE, with
/// no limit on the amount. It works beside PaymentReceipts, which keeps crypto
/// payments and earlier receipts.
///
///  - SEALED: a sale the shop saved by itself. The chain keeps a permanent,
///    dated fingerprint of the record the shop signed, and not the amount, so
///    nobody can add up what a shop earns. The owner can show the signed record
///    to a lender, who hashes it and compares it with the seal here.
///  - CONFIRMED: the customer signed the sale on their own phone. The amount is
///    public, and the customer's signature is checked here.
///
/// Veriga's relayer writes the entries and pays the gas. It can't invent a
/// customer's confirmation, change an entry or delete one. A sealed entry only
/// proves something together with the shop's own signature inside the record.
contract SalesLedger is AccessControl {
    bytes32 public constant RECORDER_ROLE = keccak256("RECORDER_ROLE");

    MerchantRegistry public immutable merchantRegistry;
    PaymentReceipts public immutable paymentReceipts;

    struct SealedSale {
        address merchant;
        bytes32 saleRef;
        bytes32 seal;
        uint64 soldAt;
    }

    /// @notice merchant => saleRef => seal of the signed record.
    mapping(address => mapping(bytes32 => bytes32)) public sealOf;
    /// @notice merchant => saleRef => seal of the signed removal.
    mapping(address => mapping(bytes32 => bytes32)) public removalOf;
    mapping(address => mapping(bytes32 => bool)) public confirmed;

    uint256 public totalSealed;
    uint256 public totalConfirmed;
    uint256 public totalConfirmedVolume;

    event SaleSealed(address indexed merchant, bytes32 indexed saleRef, bytes32 seal, uint64 soldAt);
    event SaleRemoved(address indexed merchant, bytes32 indexed saleRef, bytes32 seal);
    event SaleConfirmed(
        uint256 indexed saleId,
        address indexed merchant,
        address indexed customer,
        uint256 amount,
        bytes32 saleRef,
        uint64 timestamp,
        bytes32 seal
    );

    error MerchantNotRegistered();
    error MerchantInactive();
    error ZeroAmount();
    error SelfSale();
    error SaleRefUsed();
    error SignatureExpired();
    error InvalidCustomerSignature();

    constructor(address admin, address recorder, address merchantRegistryAddress, address payable paymentReceiptsAddress) {
        merchantRegistry = MerchantRegistry(merchantRegistryAddress);
        paymentReceipts = PaymentReceipts(paymentReceiptsAddress);
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(RECORDER_ROLE, recorder);
    }

    /// @notice Records many sales at once. An entry that is already here, or whose
    /// shop is unknown, is skipped, so one of them never holds up the others and
    /// sending a batch twice changes nothing.
    function sealSales(SealedSale[] calldata sales) external onlyRole(RECORDER_ROLE) returns (uint256 added) {
        for (uint256 i = 0; i < sales.length; i++) {
            SealedSale calldata s = sales[i];
            if (s.seal == bytes32(0) || sealOf[s.merchant][s.saleRef] != bytes32(0)) continue;
            if (!merchantRegistry.isMerchant(s.merchant)) continue;
            sealOf[s.merchant][s.saleRef] = s.seal;
            added++;
            emit SaleSealed(s.merchant, s.saleRef, s.seal, s.soldAt);
        }
        totalSealed += added;
    }

    /// @notice Marks a sealed sale as removed by the shop. The sale itself stays.
    function markRemoved(address merchant, bytes32 saleRef, bytes32 seal) external onlyRole(RECORDER_ROLE) {
        if (seal == bytes32(0) || sealOf[merchant][saleRef] == bytes32(0) || removalOf[merchant][saleRef] != bytes32(0)) return;
        removalOf[merchant][saleRef] = seal;
        emit SaleRemoved(merchant, saleRef, seal);
    }

    /// @notice Records a sale the customer confirmed, of any amount. The customer
    /// signs the same SaleConfirmation as for PaymentReceipts, so one QR works for
    /// both. `seal` is the fingerprint of the offer the shop signed for this QR.
    function recordConfirmedSale(
        address merchant,
        address customer,
        uint256 amount,
        bytes32 saleRef,
        uint256 deadline,
        bytes calldata customerSignature,
        bytes32 seal
    ) external onlyRole(RECORDER_ROLE) returns (uint256 saleId) {
        if (!merchantRegistry.isMerchant(merchant)) revert MerchantNotRegistered();
        if (!merchantRegistry.isActiveMerchant(merchant)) revert MerchantInactive();
        if (amount == 0) revert ZeroAmount();
        if (customer == merchant || customer == address(0)) revert SelfSale();
        if (block.timestamp > deadline) revert SignatureExpired();
        if (confirmed[merchant][saleRef] || paymentReceipts.saleRefUsed(merchant, saleRef)) revert SaleRefUsed();
        bytes32 digest = paymentReceipts.saleDigest(merchant, customer, amount, saleRef, deadline);
        if (!SignatureChecker.isValidSignatureNow(customer, digest, customerSignature)) revert InvalidCustomerSignature();

        confirmed[merchant][saleRef] = true;
        saleId = totalConfirmed++;
        totalConfirmedVolume += amount;
        emit SaleConfirmed(saleId, merchant, customer, amount, saleRef, uint64(block.timestamp), seal);
    }

    /// @notice True when `record` is exactly what the shop signed for this sale.
    function verifyRecord(address merchant, bytes32 saleRef, string calldata record) external view returns (bool) {
        bytes32 seal = sealOf[merchant][saleRef];
        return seal != bytes32(0) && keccak256(bytes(record)) == seal;
    }
}
