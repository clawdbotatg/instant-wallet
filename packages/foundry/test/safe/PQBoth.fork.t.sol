// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./SafeBase.sol";
import { BothSignerCode, IBothSigner } from "../../contracts/pq/BothSignerCode.sol";
import { Ensure } from "../../contracts/pq/Ensure.sol";
import { SphincsC13Code } from "../../contracts/pq/SphincsC13Code.sol";
import { ISphincsOwnerAccount, ISphincsVerifier13, SphincsOwnerAccountCode } from "../../contracts/pq/SphincsOwnerAccountCode.sol";

/// EXPERIMENTAL post-quantum Instant Wallet (docs/PQ.md): a Safe whose one signer needs the passkey AND a
/// SPHINCS- C13 key, checked by nconsigny/SPHINCS-'s own verifier and owner account, byte for byte. The C13 keys,
/// signatures and addresses come from the web code through vm.ffi (the site's own WebAssembly signer), so this
/// proves the browser and the chain agree:
///   cd packages/foundry && BASE_RPC_URL=<an Alchemy URL> forge test --ffi --match-path test/safe/PQBoth.fork.t.sol -vv
contract PQBothTest is SafeBase {
    address constant DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    bytes32 constant PRF = keccak256("pq-burner prf");

    Passkey k;
    address passkeySigner;
    address verifier;
    address owner;
    address both;
    /// keccak256 of the code at 0xc6f4009D4a8220527b849670431Cbde5FeD8A5F2 on Sepolia: SPHINCS-'s own C13 verifier.
    bytes32 constant SEPOLIA_C13_CODEHASH = 0x0e1cdafd7b6ec34f8a04c02e325cc68a31cbc4a556eca0ce8959e25ffd56f85a;
    address constant SEPOLIA_C13 = 0xc6f4009D4a8220527b849670431Cbde5FeD8A5F2;
    ISafe safe;
    address bob = makeAddr("bob");

    function _ffi(string memory cmd, bytes memory a, bytes memory b, bytes memory c) internal returns (bytes memory) {
        uint256 n = c.length > 0 ? 3 : b.length > 0 ? 2 : a.length > 0 ? 1 : 0;
        string[] memory s = new string[](3 + n);
        s[0] = "../../web/node_modules/.bin/tsx";
        s[1] = "../../web/tools/pq-c13.mts";
        s[2] = cmd;
        if (n > 0) s[3] = vm.toString(a);
        if (n > 1) s[4] = vm.toString(b);
        if (n > 2) s[5] = vm.toString(c);
        return vm.ffi(s);
    }

    /// The C13 signature of exactly these 32 bytes.
    function _c13Raw(bytes32 prf, bytes32 h) internal returns (bytes memory) {
        return _ffi("sign", abi.encodePacked(prf), abi.encodePacked(h), "");
    }

    /// What BothSigner.slhHash gives, worked out here (the signer may not be deployed yet).
    function _tied(bytes32 h) internal view returns (bytes32) {
        return keccak256(abi.encode(keccak256("wedgie-pq BothSigner v1"), block.chainid, both, h));
    }

    /// As the app signs: the hash tied to the network and to the signer.
    function _c13Sig(bytes32 prf, bytes32 h) internal returns (bytes memory) {
        return _c13Raw(prf, _tied(h));
    }

    function _viaDeployer(bytes memory init) internal pure returns (IMulticall3.Call3 memory) {
        return IMulticall3.Call3(DEPLOYER, false, abi.encodePacked(bytes32(0), init));
    }

    function _at(bytes memory init) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), DEPLOYER, bytes32(0), keccak256(init))))));
    }

    function _pub() internal returns (bytes16 seed, bytes16 root) {
        (seed, root) = abi.decode(_ffi("pub", abi.encodePacked(PRF), "", ""), (bytes16, bytes16));
    }

    /// SphincsOwnerAccount(pkSeed, pkRoot, verifier, frameModule = 0): the key in the top half of each word.
    function _ownerInit() internal returns (bytes memory) {
        (bytes16 seed, bytes16 root) = _pub();
        return abi.encodePacked(SphincsOwnerAccountCode.CODE, abi.encode(bytes32(seed), bytes32(root), verifier, address(0)));
    }

    function _bothInit() internal view returns (bytes memory) {
        return abi.encodePacked(BothSignerCode.CODE, abi.encode(passkeySigner, owner));
    }

    function setUp() public {
        _forkBase();
        k = _passkey("pq-burner");
        passkeySigner = _signerAddress(k);
        verifier = _at(SphincsC13Code.CODE);
        owner = _at(_ownerInit());
        both = _at(_bothInit());
        safe = ISafe(_predict(both));
        _dealUSDC(address(safe), 100e6);
    }

    function _send(uint256 amount) internal view returns (SafeTx memory) {
        return SafeTx(USDC, 0, abi.encodeCall(IERC20.transfer, (bob, amount)), Operation.Call);
    }

    function _sig(bytes32 h) internal returns (bytes memory) {
        return _encodeSigs(_one(Sig(both, abi.encode(_webauthn(k, h), _c13Sig(PRF, h)), false)));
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

    /// The relay's first send: the verifier (once a network), the three signer contracts, the Safe, and the
    /// transaction, in one Multicall3.
    function _first(uint256 amount) internal returns (uint256 gasUsed) {
        SafeTx memory t = _send(amount);
        bytes memory sigs = _sig(_hashAt(address(safe), t, 0));
        // as the app sends it (lib/safe/pq/c13.ts pqDeployCalls): the helper first, then through it the verifier, the
        // key's owner account and BothSigner
        address ensure = _at(type(Ensure).creationCode);
        IMulticall3.Call3[] memory c = new IMulticall3.Call3[](7);
        c[0] = IMulticall3.Call3(PASSKEY_FACTORY, false, abi.encodeCall(IWebAuthnSignerFactory.createSigner, (k.x, k.y, k.verifiers)));
        c[1] = _viaDeployer(type(Ensure).creationCode);
        c[2] = IMulticall3.Call3(ensure, false, abi.encodeCall(Ensure.ensure, (SphincsC13Code.CODE)));
        c[3] = IMulticall3.Call3(ensure, false, abi.encodeCall(Ensure.ensure, (_ownerInit())));
        c[4] = IMulticall3.Call3(ensure, false, abi.encodeCall(Ensure.ensure, (_bothInit())));
        c[5] = IMulticall3.Call3(SAFE_FACTORY, false, abi.encodeCall(ISafeProxyFactory.createProxyWithNonce, (SAFE_L2, _initializer(both), SALT_NONCE)));
        c[6] = _execCall(t, sigs);
        vm.prank(relayer);
        uint256 g = gasleft();
        IMulticall3(MULTICALL3).aggregate3(c);
        gasUsed = g - gasleft();
    }

    function test_the_apps_codes_and_addresses_are_the_contracts() public {
        (bytes memory c13Code, bytes memory ownerCode, bytes memory bothCode, bytes memory ensureCode) =
            abi.decode(_ffi("codes", "", "", ""), (bytes, bytes, bytes, bytes));
        assertEq(keccak256(ensureCode), keccak256(type(Ensure).creationCode), "ENSURE_CODE");
        assertEq(keccak256(c13Code), keccak256(SphincsC13Code.CODE), "C13_CODE");
        assertEq(keccak256(SphincsC13Code.CODE), 0xce9f550e999a073ab98e06d9cf920070ed68dc8f5bc938f38ba8a090edfdbd34, "the C13 verifier's pin");
        assertEq(keccak256(ownerCode), keccak256(SphincsOwnerAccountCode.CODE), "OWNER_CODE");
        assertEq(keccak256(SphincsOwnerAccountCode.CODE), 0x3f421fd41c580e4425810ddf80654b00eaa3bcd7de47a183899683b290f8694c, "SphincsOwnerAccount's pin");
        assertEq(keccak256(bothCode), keccak256(BothSignerCode.CODE), "BOTH_CODE");
        assertEq(keccak256(BothSignerCode.CODE), 0xd187342168c9f4ff52bf227d31f95ad82e5d997c35cf7aec02841dac65169945, "wedgie-pq's pin (BothSigner)");
        (address v, address o, address b) =
            abi.decode(_ffi("addr", abi.encodePacked(k.x), abi.encodePacked(k.y), abi.encodePacked(PRF)), (address, address, address));
        assertEq(v, verifier, "verifier address");
        assertEq(o, owner, "owner account address");
        assertEq(b, both, "both address");
    }

    /// The verifier this wallet puts on a network is, byte for byte, SPHINCS-'s own on Sepolia.
    function test_the_verifier_is_byte_for_byte_theirs() public {
        _first(1e6);
        assertEq(verifier.codehash, SEPOLIA_C13_CODEHASH, "not the code that is on Sepolia");
        assertEq(verifier.code.length, 1191);
        // and Sepolia still says so, when asked: SEPOLIA_RPC_URL=<an Alchemy URL>
        string memory rpc = vm.envOr("SEPOLIA_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            emit log("SEPOLIA_RPC_URL not set: Sepolia itself was not asked");
            return;
        }
        vm.createSelectFork(rpc);
        assertEq(SEPOLIA_C13.codehash, SEPOLIA_C13_CODEHASH, "Sepolia's verifier is not the pinned code");
    }

    /// The owner account holds this key and that verifier, and can never send (no frame module). The verifier
    /// itself takes the site's signature for the key, and no other message.
    function test_the_owner_account_and_the_verifier_alone() public {
        _first(1e6);
        (bytes16 seed, bytes16 root) = _pub();
        ISphincsOwnerAccount o = ISphincsOwnerAccount(owner);
        assertEq(o.pkSeed(), bytes32(seed));
        assertEq(o.pkRoot(), bytes32(root));
        assertEq(o.verifier(), verifier);
        assertEq(o.frameModule(), address(0));
        bytes32 m = keccak256("a message");
        bytes memory sig = _c13Raw(PRF, m);
        assertEq(sig.length, 3688);
        assertTrue(ISphincsVerifier13(verifier).verify(bytes32(seed), bytes32(root), m, sig));
        assertEq(o.isValidSignature(m, sig), bytes4(0x1626ba7e));
        assertEq(o.isValidSignature(keccak256("another"), sig), bytes4(0xffffffff));
        sig[1000] ^= 0x01;
        assertEq(o.isValidSignature(m, sig), bytes4(0xffffffff));
        assertEq(o.isValidSignature(m, new bytes(100)), bytes4(0xffffffff)); // the verifier reverts on a wrong length: a no
    }

    function test_first_send_makes_the_wallet_then_it_sends_again() public {
        uint256 g1 = _first(1e6);
        assertEq(IERC20(USDC).balanceOf(bob), 1e6);
        assertTrue(safe.isOwner(both));
        assertEq(safe.getOwners().length, 1);
        assertEq(IBothSigner(both).curve(), passkeySigner);
        assertEq(IBothSigner(both).slh(), owner);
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
        emit log_named_uint("first send, gas (deploys the verifier, 3 signers + the Safe)", g1);
        emit log_named_uint("a send, gas (execution only)", g2);
        emit log_named_uint("a send's signature bytes", sigs.length);
    }

    /// Review 12-04, finding 4: someone deploys the wallet's signers a moment before the relay's first send. A plain
    /// deploy would burn the whole send; through the helper it goes on.
    function test_first_send_still_lands_when_the_signers_were_deployed_first() public {
        bytes memory a = _ownerInit();
        bytes memory b = _bothInit();
        (bool ok0,) = DEPLOYER.call(abi.encodePacked(bytes32(0), SphincsC13Code.CODE));
        (bool ok,) = DEPLOYER.call(abi.encodePacked(bytes32(0), a));
        (bool ok2,) = DEPLOYER.call(abi.encodePacked(bytes32(0), b));
        assertTrue(ok0 && ok && ok2);
        uint256 g = _first(1e6);
        assertEq(IERC20(USDC).balanceOf(bob), 1e6);
        emit log_named_uint("first send, verifier and signers already there, gas", g);
    }

    function test_the_passkey_alone_is_refused() public {
        _first(1e6);
        SafeTx memory t = _send(1e6);
        bytes32 h = _hash(safe, t);
        // as the plain passkey signer: not an owner
        _refused(t, _encodeSigs(_one(_passkeySig(k, h))));
        // as BothSigner, with a good passkey signature and junk for the C13 one
        _refused(t, _encodeSigs(_one(Sig(both, abi.encode(_webauthn(k, h), new bytes(3688)), false))));
    }

    function test_the_c13_key_alone_is_refused() public {
        _first(1e6);
        SafeTx memory t = _send(1e6);
        bytes32 h = _hash(safe, t);
        Passkey memory thief = _passkey("thief");
        _refused(t, _encodeSigs(_one(Sig(both, abi.encode(_webauthn(thief, h), _c13Sig(PRF, h)), false))));
    }

    function test_another_c13_key_is_refused() public {
        _first(1e6);
        SafeTx memory t = _send(1e6);
        bytes32 h = _hash(safe, t);
        _refused(t, _encodeSigs(_one(Sig(both, abi.encode(_webauthn(k, h), _c13Sig(keccak256("other prf"), h)), false))));
    }

    /// The C13 key signs the hash tied to this network and this signer. Over the plain hash (the first
    /// BothSigner took that), or tied to another network, it is refused.
    function test_a_c13_signature_not_tied_here_is_refused() public {
        _first(1e6);
        SafeTx memory t = _send(1e6);
        bytes32 h = _hash(safe, t);
        _refused(t, _encodeSigs(_one(Sig(both, abi.encode(_webauthn(k, h), _c13Raw(PRF, h)), false))));
        bytes32 elsewhere = keccak256(abi.encode(keccak256("wedgie-pq BothSigner v1"), uint256(1), both, h));
        _refused(t, _encodeSigs(_one(Sig(both, abi.encode(_webauthn(k, h), _c13Raw(PRF, elsewhere)), false))));
        assertTrue(_exec(safe, t, _sig(h)));
    }

    function test_a_signature_for_another_tx_is_refused() public {
        _first(1e6);
        SafeTx memory t = _send(1e6);
        bytes32 h = _hash(safe, t);
        bytes32 other = _hash(safe, _send(99e6));
        // each half over the wrong hash
        _refused(_send(99e6), _sig(h));
        _refused(_send(99e6), _encodeSigs(_one(Sig(both, abi.encode(_webauthn(k, other), _c13Sig(PRF, h)), false))));
        _refused(_send(99e6), _encodeSigs(_one(Sig(both, abi.encode(_webauthn(k, h), _c13Sig(PRF, other)), false))));
        assertEq(IERC20(USDC).balanceOf(bob), 1e6);
    }
}
