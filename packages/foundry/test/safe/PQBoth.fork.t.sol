// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./SafeBase.sol";
import { BothSignerCode, IBothSigner } from "../../contracts/pq/BothSignerCode.sol";
import { Ensure } from "../../contracts/pq/Ensure.sol";
import { SlhSignerCode } from "../../contracts/pq/SlhSignerCode.sol";

/// EXPERIMENTAL post-quantum Instant Wallet (docs/PQ.md): a Safe whose one signer needs the passkey AND an
/// SLH-DSA key. The SLH-DSA keys, signatures and addresses come from the web code through vm.ffi, so this proves
/// the browser and the chain agree:
///   cd packages/foundry && BASE_RPC_URL=<an Alchemy URL> forge test --ffi --match-path test/safe/PQBoth.fork.t.sol -vv
contract PQBothTest is SafeBase {
    address constant DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    bytes32 constant PRF = keccak256("pq-burner prf");

    Passkey k;
    address passkeySigner;
    address slh;
    address both;
    ISafe safe;
    address bob = makeAddr("bob");

    function _ffi(string memory cmd, bytes memory a, bytes memory b, bytes memory c) internal returns (bytes memory) {
        uint256 n = c.length > 0 ? 3 : b.length > 0 ? 2 : a.length > 0 ? 1 : 0;
        string[] memory s = new string[](3 + n);
        s[0] = "../../web/node_modules/.bin/tsx";
        s[1] = "../../web/tools/pq-slh.mts";
        s[2] = cmd;
        if (n > 0) s[3] = vm.toString(a);
        if (n > 1) s[4] = vm.toString(b);
        if (n > 2) s[5] = vm.toString(c);
        return vm.ffi(s);
    }

    /// The SLH-DSA signature of exactly these 32 bytes.
    function _slhRaw(bytes32 prf, bytes32 h) internal returns (bytes memory) {
        return _ffi("sign", abi.encodePacked(prf), abi.encodePacked(h), "");
    }

    /// What BothSigner.slhHash gives, worked out here (the signer may not be deployed yet).
    function _tied(bytes32 h) internal view returns (bytes32) {
        return keccak256(abi.encode(keccak256("wedgie-pq BothSigner v1"), block.chainid, both, h));
    }

    /// As the app signs: the hash tied to the network and to the signer.
    function _slhSig(bytes32 prf, bytes32 h) internal returns (bytes memory) {
        return _slhRaw(prf, _tied(h));
    }

    function _viaDeployer(bytes memory init) internal pure returns (IMulticall3.Call3 memory) {
        return IMulticall3.Call3(DEPLOYER, false, abi.encodePacked(bytes32(0), init));
    }

    function _at(bytes memory init) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), DEPLOYER, bytes32(0), keccak256(init))))));
    }

    function _slhInit() internal returns (bytes memory) {
        (bytes16 seed, bytes16 root) = abi.decode(_ffi("pub", abi.encodePacked(PRF), "", ""), (bytes16, bytes16));
        return abi.encodePacked(SlhSignerCode.CODE, abi.encode(seed, root, false));
    }

    function _bothInit() internal view returns (bytes memory) {
        return abi.encodePacked(BothSignerCode.CODE, abi.encode(passkeySigner, slh));
    }

    function setUp() public {
        _forkBase();
        k = _passkey("pq-burner");
        passkeySigner = _signerAddress(k);
        slh = _at(_slhInit());
        both = _at(_bothInit());
        safe = ISafe(_predict(both));
        _dealUSDC(address(safe), 100e6);
    }

    function _send(uint256 amount) internal view returns (SafeTx memory) {
        return SafeTx(USDC, 0, abi.encodeCall(IERC20.transfer, (bob, amount)), Operation.Call);
    }

    function _sig(bytes32 h) internal returns (bytes memory) {
        return _encodeSigs(_one(Sig(both, abi.encode(_webauthn(k, h), _slhSig(PRF, h)), false)));
    }

    /// The Safe must refuse these signatures. (Not vm.expectRevert: building a signature calls the SHA-256
    /// precompile, and that would be the call it watches.)
    function _refused(SafeTx memory t, bytes memory sigs) internal {
        uint256 before = IERC20(USDC).balanceOf(bob);
        uint256 n = safe.nonce();
        try safe.execTransaction(t.to, t.value, t.data, t.operation, 0, 0, 0, address(0), payable(0), sigs) returns (bool) {
            fail("the Safe took a bad signature");
        } catch {}
        assertEq(IERC20(USDC).balanceOf(bob), before);
        assertEq(safe.nonce(), n);
    }

    function _execCall(SafeTx memory t, bytes memory sigs) internal view returns (IMulticall3.Call3 memory) {
        return IMulticall3.Call3(
            address(safe),
            false,
            abi.encodeCall(ISafe.execTransaction, (t.to, t.value, t.data, t.operation, 0, 0, 0, address(0), payable(0), sigs))
        );
    }

    /// The relay's first send: the three signer contracts, the Safe, and the transaction, in one Multicall3.
    function _first(uint256 amount) internal returns (uint256 gasUsed) {
        SafeTx memory t = _send(amount);
        bytes memory sigs = _sig(_hashAt(address(safe), t, 0));
        // as the app sends it (lib/safe/pq/slh.ts pqDeployCalls): the helper first, then the two signers through it
        address ensure = _at(type(Ensure).creationCode);
        IMulticall3.Call3[] memory c = new IMulticall3.Call3[](6);
        c[0] = IMulticall3.Call3(PASSKEY_FACTORY, false, abi.encodeCall(IWebAuthnSignerFactory.createSigner, (k.x, k.y, k.verifiers)));
        c[1] = _viaDeployer(type(Ensure).creationCode);
        c[2] = IMulticall3.Call3(ensure, false, abi.encodeCall(Ensure.ensure, (_slhInit())));
        c[3] = IMulticall3.Call3(ensure, false, abi.encodeCall(Ensure.ensure, (_bothInit())));
        c[4] = IMulticall3.Call3(SAFE_FACTORY, false, abi.encodeCall(ISafeProxyFactory.createProxyWithNonce, (SAFE_L2, _initializer(both), SALT_NONCE)));
        c[5] = _execCall(t, sigs);
        vm.prank(relayer);
        uint256 g = gasleft();
        IMulticall3(MULTICALL3).aggregate3(c);
        gasUsed = g - gasleft();
    }

    function test_the_apps_codes_and_addresses_are_the_contracts() public {
        (bytes memory slhCode, bytes memory bothCode, bytes memory ensureCode) = abi.decode(_ffi("codes", "", "", ""), (bytes, bytes, bytes));
        assertEq(keccak256(ensureCode), keccak256(type(Ensure).creationCode), "ENSURE_CODE");
        assertEq(keccak256(slhCode), keccak256(SlhSignerCode.CODE), "SLH_CODE");
        assertEq(keccak256(SlhSignerCode.CODE), 0xb13bab45840cd1f449a7c2fdd84692307de47b7fc05c44cd1554bc95e12552c2, "wedgie-pq's pin");
        assertEq(keccak256(bothCode), keccak256(BothSignerCode.CODE), "BOTH_CODE");
        assertEq(keccak256(BothSignerCode.CODE), 0xd187342168c9f4ff52bf227d31f95ad82e5d997c35cf7aec02841dac65169945, "wedgie-pq's pin (BothSigner)");
        (address s, address b) = abi.decode(_ffi("addr", abi.encodePacked(k.x), abi.encodePacked(k.y), abi.encodePacked(PRF)), (address, address));
        assertEq(s, slh, "slh address");
        assertEq(b, both, "both address");
    }

    function test_first_send_makes_the_wallet_then_it_sends_again() public {
        uint256 g1 = _first(1e6);
        assertEq(IERC20(USDC).balanceOf(bob), 1e6);
        assertTrue(safe.isOwner(both));
        assertEq(safe.getOwners().length, 1);
        assertEq(IBothSigner(both).curve(), passkeySigner);
        assertEq(IBothSigner(both).slh(), slh);
        // the app's tied hash is the contract's
        bytes32 any = keccak256("any hash");
        assertEq(IBothSigner(both).slhHash(any), _tied(any));
        assertEq(bytes32(_ffi("tied", abi.encode(block.chainid), abi.encodePacked(both), abi.encodePacked(any))), _tied(any), "the app's slhHash");

        SafeTx memory t = _send(2e6);
        bytes memory sigs = _sig(_hash(safe, t));
        vm.prank(relayer);
        uint256 g = gasleft();
        assertTrue(_exec(safe, t, sigs));
        uint256 g2 = g - gasleft();
        assertEq(IERC20(USDC).balanceOf(bob), 3e6);
        emit log_named_uint("first send, gas (deploys 3 signers + the Safe)", g1);
        emit log_named_uint("a send, gas (execution only)", g2);
        emit log_named_uint("a send's signature bytes", sigs.length);
    }

    /// Review 12-04, finding 4: someone deploys the wallet's signers a moment before the relay's first send. A plain
    /// deploy would burn the whole send; through the helper it goes on.
    function test_first_send_still_lands_when_the_signers_were_deployed_first() public {
        bytes memory a = _slhInit();
        bytes memory b = _bothInit();
        (bool ok,) = DEPLOYER.call(abi.encodePacked(bytes32(0), a));
        (bool ok2,) = DEPLOYER.call(abi.encodePacked(bytes32(0), b));
        assertTrue(ok && ok2);
        uint256 g = _first(1e6);
        assertEq(IERC20(USDC).balanceOf(bob), 1e6);
        emit log_named_uint("first send, signers already there, gas", g);
    }

    function test_the_passkey_alone_is_refused() public {
        _first(1e6);
        SafeTx memory t = _send(1e6);
        bytes32 h = _hash(safe, t);
        // as the plain passkey signer: not an owner
        _refused(t, _encodeSigs(_one(_passkeySig(k, h))));
        // as BothSigner, with a good passkey signature and junk for the SLH-DSA one
        _refused(t, _encodeSigs(_one(Sig(both, abi.encode(_webauthn(k, h), new bytes(7856)), false))));
    }

    function test_the_slh_key_alone_is_refused() public {
        _first(1e6);
        SafeTx memory t = _send(1e6);
        bytes32 h = _hash(safe, t);
        Passkey memory thief = _passkey("thief");
        _refused(t, _encodeSigs(_one(Sig(both, abi.encode(_webauthn(thief, h), _slhSig(PRF, h)), false))));
    }

    function test_another_slh_key_is_refused() public {
        _first(1e6);
        SafeTx memory t = _send(1e6);
        bytes32 h = _hash(safe, t);
        _refused(t, _encodeSigs(_one(Sig(both, abi.encode(_webauthn(k, h), _slhSig(keccak256("other prf"), h)), false))));
    }

    /// The SLH-DSA key signs the hash tied to this network and this signer. Over the plain hash (the first
    /// BothSigner took that), or tied to another network, it is refused.
    function test_an_slh_signature_not_tied_here_is_refused() public {
        _first(1e6);
        SafeTx memory t = _send(1e6);
        bytes32 h = _hash(safe, t);
        _refused(t, _encodeSigs(_one(Sig(both, abi.encode(_webauthn(k, h), _slhRaw(PRF, h)), false))));
        bytes32 elsewhere = keccak256(abi.encode(keccak256("wedgie-pq BothSigner v1"), uint256(1), both, h));
        _refused(t, _encodeSigs(_one(Sig(both, abi.encode(_webauthn(k, h), _slhRaw(PRF, elsewhere)), false))));
        assertTrue(_exec(safe, t, _sig(h)));
    }

    function test_a_signature_for_another_tx_is_refused() public {
        _first(1e6);
        SafeTx memory t = _send(1e6);
        bytes32 h = _hash(safe, t);
        bytes32 other = _hash(safe, _send(99e6));
        // each half over the wrong hash
        _refused(_send(99e6), _sig(h));
        _refused(_send(99e6), _encodeSigs(_one(Sig(both, abi.encode(_webauthn(k, other), _slhSig(PRF, h)), false))));
        _refused(_send(99e6), _encodeSigs(_one(Sig(both, abi.encode(_webauthn(k, h), _slhSig(PRF, other)), false))));
        assertEq(IERC20(USDC).balanceOf(bob), 1e6);
    }
}
