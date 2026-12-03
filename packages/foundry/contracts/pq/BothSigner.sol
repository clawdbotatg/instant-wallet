// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IBoth1271 {
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4);
}

/// EXPERIMENTAL, UNAUDITED (docs/PQ.md). A Safe owner that is two signers at once: a signature is good only
/// when BOTH say so, over the same hash.
///   passkey: Safe's audited passkey signer (P-256). Its key never leaves the phone's chip.
///   slh:     SlhSigner (wedgie-pq, SLH-DSA, FIPS 205: hashes only). Its key comes from the passkey's PRF secret.
/// Someone who breaks P-256 still needs the hash key. A page that steals the hash key still needs a Face ID
/// for every transaction. The signature is abi.encode(bytes passkeySignature, bytes slhSignature).
/// No storage, no owner, nothing to upgrade.
contract BothSigner {
    bytes4 internal constant MAGIC = 0x1626ba7e;

    IBoth1271 public immutable passkey;
    IBoth1271 public immutable slh;

    constructor(IBoth1271 passkey_, IBoth1271 slh_) {
        passkey = passkey_;
        slh = slh_;
    }

    /// EIP-1271 (Safe 1.5 and Zodiac's signed calls ask this form). A signer with no code makes it revert.
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        (bytes memory a, bytes memory b) = abi.decode(signature, (bytes, bytes));
        if (passkey.isValidSignature(hash, a) != MAGIC) return 0xffffffff;
        if (slh.isValidSignature(hash, b) != MAGIC) return 0xffffffff;
        return MAGIC;
    }
}
