// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./SafeBase.sol";
import { BothSignerCode, IBothSigner } from "../../contracts/pq/BothSignerCode.sol";
import { LeanSphincsCode } from "../../contracts/pq/LeanSphincsCode.sol";
import { LeanSphincsCode1 } from "../../contracts/pq/LeanSphincsCode1.sol";
import { LeanSphincsCode2 } from "../../contracts/pq/LeanSphincsCode2.sol";
import { LeanKeyCode } from "../../contracts/pq/LeanKeyCode.sol";

interface ILeanKeyV {
    function verifier() external view returns (address);
}

interface ISafeVersion {
    function VERSION() external view returns (string memory);
    function getMessageHash(bytes memory message) external view returns (bytes32);
}

interface ISafeCheck {
    function checkNSignatures(bytes32 dataHash, bytes memory data, bytes memory signatures, uint256 requiredSignatures) external view;
}

/// EXPERIMENTAL: upgrading an Instant Wallet to a post-quantum signer (docs/PQ.md, web/lib/safe/pq/upgrade.ts). The
/// wallet is a plain one: its passkey's signer is its one owner. One transaction of its own swaps that owner for
/// BothSigner (the passkey AND a leanSPHINCS key) and, in the same batch, asks the wallet to check a signature by
/// the new owner: if the new owner can't sign, nothing changes. A wallet upgraded on the first build of the verifier
/// (LeanSphincsCode, 164608f) or the second (LeanSphincsCode1, 1758c48) moves to the newest (LeanSphincsCode2, 28e21de) the same way: one more owner swap, to
/// a BothSigner over the same two keys whose LeanKey names the new verifier. Keys and signatures come from the
/// site's own signer:
///   cd packages/foundry && BASE_RPC_URL=<an Alchemy URL> forge test --ffi --match-path test/safe/PQUpgrade.fork.t.sol -vv
contract PQUpgradeTest is SafeBase {
    address constant DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    address constant SENTINEL = address(1);
    bytes32 constant PRF = keccak256("pq-upgrade prf");

    Passkey k;
    address passkeySigner;
    address leanKey;
    address both;
    // the same two keys on the newest build of the verifier
    address verifier1;
    address leanKey1;
    address both1;
    bytes keyInit1;
    bytes bothInit1;
    // the same two keys on the build between (the second, 1758c48): where a wallet upgraded 12-10 to 12-12 is
    address verifierMid;
    address leanKeyMid;
    address bothMid;
    bytes keyInitMid;
    bytes bothInitMid;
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
        return _bothSigOf(both, prf, h);
    }

    function _bothSigOf(address b, bytes32 prf, bytes32 h) internal returns (Sig memory) {
        bytes32 tied = keccak256(abi.encode(keccak256("wedgie-pq BothSigner v1"), block.chainid, b, h));
        return Sig(b, abi.encode(_webauthn(k, h), _ffi("sign", abi.encodePacked(prf), abi.encodePacked(tied))), false);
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
        // the newest build: worked out here, put out only by the tests that move to it
        verifier1 = _at(LeanSphincsCode2.CODE);
        keyInit1 = abi.encodePacked(LeanKeyCode.CODE, abi.encode(seed, root, verifier1));
        leanKey1 = _at(keyInit1);
        bothInit1 = abi.encodePacked(BothSignerCode.CODE, abi.encode(passkeySigner, leanKey1));
        both1 = _at(bothInit1);
        verifierMid = _at(LeanSphincsCode1.CODE);
        keyInitMid = abi.encodePacked(LeanKeyCode.CODE, abi.encode(seed, root, verifierMid));
        leanKeyMid = _at(keyInitMid);
        bothInitMid = abi.encodePacked(BothSignerCode.CODE, abi.encode(passkeySigner, leanKeyMid));
        bothMid = _at(bothInitMid);
    }

    function _putNewest() internal {
        _put(LeanSphincsCode2.CODE);
        _put(keyInit1);
        _put(bothInit1);
    }

    function _putMid() internal {
        _put(LeanSphincsCode1.CODE);
        _put(keyInitMid);
        _put(bothInitMid);
    }

    /// The wallet's own upgrade transaction: swap the owner, then check the new owner's signature over the proof.
    function _upgrade(bytes memory proofSigs, bytes memory data) internal view returns (SafeTx memory) {
        return _swap(passkeySigner, both, proofSigs, data);
    }

    function _swap(address from, address to, bytes memory proofSigs, bytes memory data) internal view returns (SafeTx memory) {
        return _batch(
            abi.encodePacked(
                _call(address(safe), 0, abi.encodeCall(ISafe.swapOwner, (SENTINEL, from, to))),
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

    function _proofData() internal view returns (bytes memory) {
        return abi.encode("Instant Wallet: post-quantum upgrade", block.chainid, address(safe), safe.nonce());
    }

    /// The wallet as it is on the first build: upgraded, its owner the first BothSigner.
    function _upgraded() internal {
        bytes memory data = _proofData();
        SafeTx memory t = _upgrade(_encodeSigs(_one(_bothSig(PRF, keccak256(data)))), data);
        assertTrue(_exec(safe, t, _encodeSigs(_one(_passkeySig(k, _hash(safe, t))))));
        assertTrue(safe.isOwner(both));
    }

    /// The newest build is ethereum/lean-sphincs's at 28e21de, and the app works out the same code and addresses.
    /// The one before it is still what it was: wallets on it keep signing there.
    function test_the_newest_verifier_is_their_build_and_the_apps() public {
        // codes' hashes, not keys: what forge build gives in their repo at 28e21de and at 1758c48 (solc 0.8.39)
        assertEq(keccak256(LeanSphincsCode2.CODE), bytes32(abi.encodePacked(bytes16(0x44c752c467b1a84552799ee72be9ddc9), bytes16(0x6fe7863064362ee5c1e10bf84f070a25))), "their build");
        assertEq(verifier1, 0x6B7E6C45BB2236fA469658c2bFF980841BE4a5Ec, "the newest verifier's address");
        assertEq(keccak256(LeanSphincsCode1.CODE), bytes32(abi.encodePacked(bytes16(0x19110b7acd1169636dc2102903f46a1f), bytes16(0xc8f9d0664323e01649dd6d7aa29b5d90))), "their second build");
        assertEq(verifierMid, 0x141120F50842B1334d7237d300cc5Dd003eA28cD, "the second verifier's address");
        assertTrue(verifier1 != _at(LeanSphincsCode.CODE) && verifier1 != verifierMid);
        (bytes memory code, uint256 n) = abi.decode(_ffi("codes1", "", ""), (bytes, uint256));
        assertEq(keccak256(code), keccak256(LeanSphincsCode2.CODE), "the app's newest code");
        assertEq(n, 2, "the app's newest build is another one: add it here");
        string[] memory s = new string[](6);
        s[0] = "../../web/node_modules/.bin/tsx";
        s[1] = "../../web/tools/pq-lean.mts";
        s[2] = "addr1";
        s[3] = vm.toString(abi.encodePacked(k.x));
        s[4] = vm.toString(abi.encodePacked(k.y));
        s[5] = vm.toString(abi.encodePacked(PRF));
        (address v, address o, address b) = abi.decode(vm.ffi(s), (address, address, address));
        assertEq(v, verifier1, "verifier address");
        assertEq(o, leanKey1, "LeanKey address");
        assertEq(b, both1, "both address");
    }

    /// A new upgrade goes straight to the newest build.
    function test_a_new_upgrade_uses_the_newest_verifier() public {
        _putNewest();
        bytes memory data = _proofData();
        SafeTx memory t = _swap(passkeySigner, both1, _encodeSigs(_one(_bothSigOf(both1, PRF, keccak256(data)))), data);
        assertTrue(_exec(safe, t, _encodeSigs(_one(_passkeySig(k, _hash(safe, t))))));
        assertTrue(safe.isOwner(both1));
        assertEq(safe.getOwners().length, 1);
        assertEq(ILeanKeyV(leanKey1).verifier(), verifier1);
        SafeTx memory s = _send(1e6);
        bytes32 h = _hash(safe, s);
        _refused(s, _encodeSigs(_one(_passkeySig(k, h))));
        assertTrue(_exec(safe, s, _encodeSigs(_one(_bothSigOf(both1, PRF, h)))));
        assertEq(IERC20(USDC).balanceOf(bob), 1e6);
    }

    /// The update: a wallet on the first build moves to the newest. Same address, same money, same two keys; the
    /// old signer no longer signs for it.
    function test_the_update_moves_the_wallet_to_the_newest_verifier() public {
        _upgraded();
        uint256 g0 = gasleft();
        _putNewest();
        emit log_named_uint("the newest verifier, its LeanKey and BothSigner put out, gas", g0 - gasleft());
        bytes memory data = _proofData();
        SafeTx memory t = _swap(both, both1, _encodeSigs(_one(_bothSigOf(both1, PRF, keccak256(data)))), data);
        // the wallet's own signature is the owner's now: both keys, on the first build
        bytes memory sigs = _encodeSigs(_one(_bothSig(PRF, _hash(safe, t))));
        uint256 g = gasleft();
        assertTrue(_exec(safe, t, sigs));
        emit log_named_uint("the update, gas (the wallet's own transaction)", g - gasleft());
        assertEq(address(safe), _predict(passkeySigner), "the same address");
        assertEq(IERC20(USDC).balanceOf(address(safe)), 100e6, "the same money");
        assertEq(safe.getOwners().length, 1);
        assertTrue(safe.isOwner(both1));
        assertFalse(safe.isOwner(both));
        assertFalse(safe.isOwner(passkeySigner));
        assertEq(safe.getThreshold(), 1);
        assertEq(IBothSigner(both1).curve(), passkeySigner);
        assertEq(IBothSigner(both1).slh(), leanKey1);
        assertEq(ILeanKeyV(leanKey1).verifier(), verifier1);

        SafeTx memory s = _send(1e6);
        bytes32 h = _hash(safe, s);
        _refused(s, _encodeSigs(_one(_passkeySig(k, h))));
        _refused(s, _encodeSigs(_one(_bothSig(PRF, h)))); // the first build's signer
        assertTrue(_exec(safe, s, _encodeSigs(_one(_bothSigOf(both1, PRF, h)))));
        assertEq(IERC20(USDC).balanceOf(bob), 1e6);
    }

    /// The update from the build between (the second): what a wallet upgraded 12-10 to 12-12 does. Same address,
    /// same money, same two keys; the second build's signer no longer signs for it.
    function test_the_update_moves_a_wallet_on_the_second_build_to_the_newest() public {
        _putMid();
        bytes memory data = _proofData();
        SafeTx memory t = _swap(passkeySigner, bothMid, _encodeSigs(_one(_bothSigOf(bothMid, PRF, keccak256(data)))), data);
        assertTrue(_exec(safe, t, _encodeSigs(_one(_passkeySig(k, _hash(safe, t))))));
        assertTrue(safe.isOwner(bothMid));
        // it sends on the second build until it takes the update
        SafeTx memory s = _send(1e6);
        assertTrue(_exec(safe, s, _encodeSigs(_one(_bothSigOf(bothMid, PRF, _hash(safe, s))))));

        _putNewest();
        data = _proofData();
        t = _swap(bothMid, both1, _encodeSigs(_one(_bothSigOf(both1, PRF, keccak256(data)))), data);
        bytes memory sigs = _encodeSigs(_one(_bothSigOf(bothMid, PRF, _hash(safe, t))));
        uint256 g = gasleft();
        assertTrue(_exec(safe, t, sigs));
        emit log_named_uint("the update from the second build, gas (the wallet's own transaction)", g - gasleft());
        assertEq(address(safe), _predict(passkeySigner), "the same address");
        assertEq(IERC20(USDC).balanceOf(address(safe)), 99e6, "the same money");
        assertEq(safe.getOwners().length, 1);
        assertTrue(safe.isOwner(both1));
        assertFalse(safe.isOwner(bothMid));
        assertEq(safe.getThreshold(), 1);
        assertEq(IBothSigner(both1).curve(), passkeySigner);
        assertEq(ILeanKeyV(leanKey1).verifier(), verifier1);

        s = _send(1e6);
        bytes32 h = _hash(safe, s);
        _refused(s, _encodeSigs(_one(_passkeySig(k, h))));
        _refused(s, _encodeSigs(_one(_bothSigOf(bothMid, PRF, h)))); // the second build's signer
        assertTrue(_exec(safe, s, _encodeSigs(_one(_bothSigOf(both1, PRF, h)))));
        assertEq(IERC20(USDC).balanceOf(bob), 2e6);
    }

    /// The same signature is good on every build: the scheme didn't change, only how soon a bad one is refused.
    function test_one_signature_is_good_on_every_build() public {
        _putMid();
        _putNewest();
        bytes32 h = keccak256("one message");
        (bytes18 seed, bytes18 root) = abi.decode(_ffi("pub", abi.encodePacked(PRF), ""), (bytes18, bytes18));
        bytes memory sig = _ffi("sign", abi.encodePacked(PRF), abi.encodePacked(h));
        address[3] memory vs = [_at(LeanSphincsCode.CODE), verifierMid, verifier1];
        for (uint256 i = 0; i < 3; i++) {
            (bool ok, bytes memory r) = vs[i].staticcall(abi.encodeWithSelector(0xf2fd7e98, bytes32(seed), bytes32(root), h, bytes32(0), sig));
            assertTrue(ok && abi.decode(r, (bool)), "a good signature refused");
            sig[100] = bytes1(uint8(sig[100]) ^ 1);
            (ok, r) = vs[i].staticcall(abi.encodeWithSelector(0xf2fd7e98, bytes32(seed), bytes32(root), h, bytes32(0), sig));
            assertTrue(ok && !abi.decode(r, (bool)), "a changed signature taken");
            sig[100] = bytes1(uint8(sig[100]) ^ 1);
        }
    }

    /// No lock-out on an update either: a new owner that can't sign fails it, and the first build's signer stays.
    function test_an_update_whose_new_owner_cant_sign_changes_nothing() public {
        _upgraded();
        _putNewest();
        bytes memory data = _proofData();
        bytes32 h = keccak256(data);
        _updateFails(_swap(both, both1, _encodeSigs(_one(Sig(both1, abi.encode(_webauthn(k, h), new bytes(5646)), false))), data));
        _updateFails(_swap(both, both1, _encodeSigs(_one(_bothSigOf(both1, keccak256("another prf"), h))), data));
        // a proof by the owner now, not the new one
        _updateFails(_swap(both, both1, _encodeSigs(_one(_bothSig(PRF, h))), data));
        _updateFails(_swap(both, both1, _encodeSigs(_one(_bothSigOf(both1, PRF, keccak256("other bytes")))), data));
        SafeTx memory s = _send(1e6);
        assertTrue(_exec(safe, s, _encodeSigs(_one(_bothSig(PRF, _hash(safe, s))))));
        assertEq(IERC20(USDC).balanceOf(bob), 1e6);
    }

    function _updateFails(SafeTx memory t) internal {
        _refused(t, _encodeSigs(_one(_bothSig(PRF, _hash(safe, t)))));
        assertTrue(safe.isOwner(both), "the owner changed");
        assertFalse(safe.isOwner(both1));
    }

    /// Signed well by the owner, but the batch fails inside: Safe reverts (GS013), the owner is not swapped.
    function _failsInside(SafeTx memory t) internal {
        bytes memory sigs = _encodeSigs(_one(_passkeySig(k, _hash(safe, t))));
        _refused(t, sigs);
        assertTrue(safe.isOwner(passkeySigner), "the owner changed");
    }

    /// Recovery of an upgraded wallet: the DAO's 7-day recovery puts a new phone's plain passkey signer in, and the
    /// both-keys owner is out. The upgrade didn't touch the recovery module.
    function test_recovery_of_an_upgraded_wallet() public {
        bytes memory data = abi.encode("Instant Wallet: post-quantum upgrade", block.chainid, address(safe), safe.nonce());
        SafeTx memory t = _upgrade(_encodeSigs(_one(_bothSig(PRF, keccak256(data)))), data);
        assertTrue(_exec(safe, t, _encodeSigs(_one(_passkeySig(k, _hash(safe, t))))));
        assertTrue(safe.isOwner(both));
        assertTrue(safe.isModuleEnabled(RECOVERY_7D), "the recovery module is still on");
        assertTrue(ISocialRecovery(RECOVERY_7D).isGuardian(address(safe), DAO), "the DAO is still the guardian");

        Passkey memory phone = _passkey("pq-upgrade new phone");
        address[] memory owners = new address[](1);
        owners[0] = _deploySigner(phone);
        vm.prank(DAO);
        ISocialRecovery(RECOVERY_7D).confirmRecovery(address(safe), owners, 1, true);
        vm.warp(block.timestamp + 7 days - 1);
        vm.expectRevert();
        ISocialRecovery(RECOVERY_7D).finalizeRecovery(address(safe));
        vm.warp(block.timestamp + 1);
        ISocialRecovery(RECOVERY_7D).finalizeRecovery(address(safe));

        assertEq(safe.getOwners().length, 1);
        assertEq(safe.getOwners()[0], owners[0]);
        assertEq(safe.getThreshold(), 1);
        assertEq(IERC20(USDC).balanceOf(address(safe)), 100e6, "the same money");
        // the new phone sends with its passkey alone; the old two keys can't
        SafeTx memory s = _send(1e6);
        bytes32 h = _hash(safe, s);
        _refused(s, _encodeSigs(_one(_bothSig(PRF, h))));
        assertTrue(_exec(safe, s, _encodeSigs(_one(_passkeySig(phone, h)))));
        assertEq(IERC20(USDC).balanceOf(bob), 1e6);
    }

    /// The owner can stop a recovery after the upgrade too: cancelRecovery signed with both keys.
    function test_an_upgraded_wallet_cancels_a_recovery() public {
        bytes memory data = abi.encode("Instant Wallet: post-quantum upgrade", block.chainid, address(safe), safe.nonce());
        SafeTx memory t = _upgrade(_encodeSigs(_one(_bothSig(PRF, keccak256(data)))), data);
        assertTrue(_exec(safe, t, _encodeSigs(_one(_passkeySig(k, _hash(safe, t))))));
        address[] memory owners = new address[](1);
        owners[0] = makeAddr("a takeover");
        vm.prank(DAO);
        ISocialRecovery(RECOVERY_7D).confirmRecovery(address(safe), owners, 1, true);
        SafeTx memory c = SafeTx(RECOVERY_7D, 0, abi.encodeCall(ISocialRecovery.cancelRecovery, ()), Operation.Call);
        assertTrue(_exec(safe, c, _encodeSigs(_one(_bothSig(PRF, _hash(safe, c))))));
        vm.warp(block.timestamp + 8 days);
        vm.expectRevert();
        ISocialRecovery(RECOVERY_7D).finalizeRecovery(address(safe));
        assertTrue(safe.isOwner(both));
    }

    /// The wedgie-pq audit, round two, B-1: Safe 1.3.0 hands an owner a signed message as it is, not tied to the
    /// Safe. Two 1.3.0 Safes with the same both-keys owner: one signature is good on both.
    function test_safe_130_takes_another_safes_signed_message() public {
        address L2_130 = 0x3E5c63644E683549055b9Be8653de26E0B4CD36E;
        address FACTORY_130 = 0xa6B71E26C5e0845f74c812102Ca7114b6a896AB2;
        address HANDLER_130 = 0xf48f2B2d2a534e402487b3ee7C18c33Aec0Fe5e4;
        assertTrue(L2_130.code.length > 0 && FACTORY_130.code.length > 0 && HANDLER_130.code.length > 0, "Safe 1.3.0 is here");
        address[] memory owners = new address[](1);
        owners[0] = both;
        bytes memory init = abi.encodeCall(ISafe.setup, (owners, 1, address(0), "", HANDLER_130, address(0), 0, payable(0)));
        address s1 = ISafeProxyFactory(FACTORY_130).createProxyWithNonce(L2_130, init, 1);
        address s2 = ISafeProxyFactory(FACTORY_130).createProxyWithNonce(L2_130, init, 2);
        assertEq(ISafeVersion(s1).VERSION(), "1.3.0");
        bytes32 app = keccak256("an order");
        bytes memory sig = _encodeSigs(_one(_bothSig(PRF, keccak256(abi.encode(app)))));
        assertEq(IERC1271(s1).isValidSignature(app, sig), bytes4(0x1626ba7e));
        assertEq(IERC1271(s2).isValidSignature(app, sig), bytes4(0x1626ba7e), "the same bytes, another Safe");
    }

    /// The same on an Instant Wallet (Safe 1.5.0): a signed message is tied to its Safe.
    function test_an_instant_wallets_signed_message_is_its_own() public {
        Passkey memory k2 = _passkey("pq-upgrade second wallet");
        ISafe other = _deploySafe(_deploySigner(k2));
        assertEq(ISafeVersion(address(safe)).VERSION(), "1.5.0");
        // both wallets get the same both-keys owner
        address[2] memory ws = [address(safe), address(other)];
        for (uint256 i = 0; i < 2; i++) {
            address was = ISafe(ws[i]).getOwners()[0];
            vm.prank(ws[i]);
            ISafe(ws[i]).swapOwner(SENTINEL, was, both);
        }
        bytes32 app = keccak256("an order");
        bytes32 asked = ISafeVersion(address(safe)).getMessageHash(abi.encode(app));
        bytes memory sig = _encodeSigs(_one(_bothSig(PRF, asked)));
        assertEq(IERC1271(address(safe)).isValidSignature(app, sig), bytes4(0x1626ba7e));
        try IERC1271(address(other)).isValidSignature(app, sig) returns (bytes4 r) {
            assertTrue(r != bytes4(0x1626ba7e), "another Safe took it");
        } catch {}
    }
}
