// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./SafeBase.sol";
import { BothSignerCode, IBothSigner } from "../../contracts/pq/BothSignerCode.sol";
import { LeanSphincsCode } from "../../contracts/pq/LeanSphincsCode.sol";
import { LeanKeyCode } from "../../contracts/pq/LeanKeyCode.sol";

interface ISafeCheck {
    function checkNSignatures(bytes32 dataHash, bytes memory data, bytes memory signatures, uint256 requiredSignatures) external view;
}

/// EXPERIMENTAL: upgrading an Instant Wallet to a post-quantum signer (docs/PQ.md, web/lib/safe/pq/upgrade.ts). The
/// wallet is a plain one: its passkey's signer is its one owner. One transaction of its own swaps that owner for
/// BothSigner (the passkey AND a leanSPHINCS key) and, in the same batch, asks the wallet to check a signature by
/// the new owner: if the new owner can't sign, nothing changes. Keys and signatures come from the site's own signer:
///   cd packages/foundry && BASE_RPC_URL=<an Alchemy URL> forge test --ffi --match-path test/safe/PQUpgrade.fork.t.sol -vv
contract PQUpgradeTest is SafeBase {
    address constant DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    address constant SENTINEL = address(1);
    bytes32 constant PRF = keccak256("pq-upgrade prf");

    Passkey k;
    address passkeySigner;
    address leanKey;
    address both;
    ISafe safe;
    address bob = makeAddr("bob");

    function _ffi(string memory cmd, bytes memory a, bytes memory b) internal returns (bytes memory) {
        uint256 n = b.length > 0 ? 2 : a.length > 0 ? 1 : 0;
        string[] memory s = new string[](3 + n);
        s[0] = "../../web/node_modules/.bin/tsx";
        s[1] = "../../web/tools/pq-lean.mts";
        s[2] = cmd;
        if (n > 0) s[3] = vm.toString(a);
        if (n > 1) s[4] = vm.toString(b);
        return vm.ffi(s);
    }

    function _at(bytes memory init) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), DEPLOYER, bytes32(0), keccak256(init))))));
    }

    function _put(bytes memory init) internal {
        if (_at(init).code.length != 0) return;
        (bool ok,) = DEPLOYER.call(abi.encodePacked(bytes32(0), init));
        assertTrue(ok);
    }

    /// The new owner's two signatures over `h`: the passkey's, and the leanSPHINCS key's over h tied to this
    /// network and to BothSigner.
    function _bothSig(bytes32 prf, bytes32 h) internal returns (Sig memory) {
        bytes32 tied = keccak256(abi.encode(keccak256("wedgie-pq BothSigner v1"), block.chainid, both, h));
        return Sig(both, abi.encode(_webauthn(k, h), _ffi("sign", abi.encodePacked(prf), abi.encodePacked(tied))), false);
    }

    function setUp() public {
        _forkBase();
        k = _passkey("pq-upgrade");
        passkeySigner = _deploySigner(k);
        (bytes18 seed, bytes18 root) = abi.decode(_ffi("pub", abi.encodePacked(PRF), ""), (bytes18, bytes18));
        address verifier = _at(LeanSphincsCode.CODE);
        bytes memory keyInit = abi.encodePacked(LeanKeyCode.CODE, abi.encode(seed, root, verifier));
        leanKey = _at(keyInit);
        bytes memory bothInit = abi.encodePacked(BothSignerCode.CODE, abi.encode(passkeySigner, leanKey));
        both = _at(bothInit);
        // a wallet as instantwallet.io makes it: the passkey's signer is its one owner
        safe = _deploySafe(passkeySigner);
        assertEq(address(safe), _predict(passkeySigner));
        _dealUSDC(address(safe), 100e6);
        // the relay puts the key's contracts out before the wallet's transaction
        _put(LeanSphincsCode.CODE);
        _put(keyInit);
        _put(bothInit);
    }

    /// The wallet's own upgrade transaction: swap the owner, then check the new owner's signature over the proof.
    function _upgrade(bytes memory proofSigs, bytes memory data) internal view returns (SafeTx memory) {
        return _batch(
            abi.encodePacked(
                _call(address(safe), 0, abi.encodeCall(ISafe.swapOwner, (SENTINEL, passkeySigner, both))),
                _call(address(safe), 0, abi.encodeCall(ISafeCheck.checkNSignatures, (keccak256(data), data, proofSigs, 1)))
            )
        );
    }

    function _send(uint256 amount) internal view returns (SafeTx memory) {
        return SafeTx(USDC, 0, abi.encodeCall(IERC20.transfer, (bob, amount)), Operation.Call);
    }

    function _refused(SafeTx memory t, bytes memory sigs) internal {
        uint256 n = safe.nonce();
        try safe.execTransaction(t.to, t.value, t.data, t.operation, 0, 0, 0, address(0), payable(0), sigs) returns (bool) {
            fail("the Safe took it");
        } catch {}
        assertEq(safe.nonce(), n);
    }

    function test_the_upgrade_swaps_the_owner_and_keeps_the_wallet() public {
        bytes memory data = abi.encode("Instant Wallet: post-quantum upgrade", block.chainid, address(safe), safe.nonce());
        SafeTx memory t = _upgrade(_encodeSigs(_one(_bothSig(PRF, keccak256(data)))), data);
        bytes memory sigs = _encodeSigs(_one(_passkeySig(k, _hash(safe, t))));
        uint256 g = gasleft();
        assertTrue(_exec(safe, t, sigs));
        emit log_named_uint("the upgrade, gas (the wallet's own transaction, the key's contracts already out)", g - gasleft());
        assertEq(address(safe), _predict(passkeySigner), "the same address");
        assertEq(IERC20(USDC).balanceOf(address(safe)), 100e6, "the same money");
        assertEq(safe.getOwners().length, 1);
        assertTrue(safe.isOwner(both));
        assertFalse(safe.isOwner(passkeySigner));
        assertEq(safe.getThreshold(), 1);
        assertEq(IBothSigner(both).curve(), passkeySigner);
        assertEq(IBothSigner(both).slh(), leanKey);

        // after: both keys send, the passkey alone can't
        SafeTx memory s = _send(1e6);
        bytes32 h = _hash(safe, s);
        _refused(s, _encodeSigs(_one(_passkeySig(k, h))));
        _refused(s, _encodeSigs(_one(Sig(both, abi.encode(_webauthn(k, h), new bytes(5646)), false))));
        assertTrue(_exec(safe, s, _encodeSigs(_one(_bothSig(PRF, h)))));
        assertEq(IERC20(USDC).balanceOf(bob), 1e6);
    }

    /// No lock-out: a new owner that can't sign fails the whole transaction, and the passkey's signer stays.
    function test_a_new_owner_that_cant_sign_changes_nothing() public {
        bytes memory data = abi.encode("Instant Wallet: post-quantum upgrade", block.chainid, address(safe), safe.nonce());
        bytes32 h = keccak256(data);
        // the leanSPHINCS half is junk
        SafeTx memory t = _upgrade(_encodeSigs(_one(Sig(both, abi.encode(_webauthn(k, h), new bytes(5646)), false))), data);
        _failsInside(t);
        // another key's signature (another passkey secret)
        t = _upgrade(_encodeSigs(_one(_bothSig(keccak256("another prf"), h))), data);
        _failsInside(t);
        // a proof by the old owner, not the new one
        t = _upgrade(_encodeSigs(_one(_passkeySig(k, h))), data);
        _failsInside(t);
        // a good signature, over other bytes than the ones checked
        t = _upgrade(_encodeSigs(_one(_bothSig(PRF, keccak256("other bytes")))), data);
        _failsInside(t);
        assertTrue(safe.isOwner(passkeySigner));
        assertFalse(safe.isOwner(both));
        // and the wallet still sends with its passkey
        SafeTx memory s = _send(1e6);
        assertTrue(_exec(safe, s, _encodeSigs(_one(_passkeySig(k, _hash(safe, s))))));
        assertEq(IERC20(USDC).balanceOf(bob), 1e6);
    }

    /// Signed well by the owner, but the batch fails inside: Safe reverts (GS013), the owner is not swapped.
    function _failsInside(SafeTx memory t) internal {
        bytes memory sigs = _encodeSigs(_one(_passkeySig(k, _hash(safe, t))));
        _refused(t, sigs);
        assertTrue(safe.isOwner(passkeySigner), "the owner changed");
    }
}
