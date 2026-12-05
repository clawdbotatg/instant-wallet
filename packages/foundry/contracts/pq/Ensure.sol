// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// EXPERIMENTAL, UNAUDITED (docs/PQ.md). Deploys through the deterministic deployer only when the address is still
/// empty. A plain deploy to an address that already has code burns all the gas it was given, so anyone who deployed
/// a wallet's signer first made the relay's whole first send fail at full price (review 12-04, finding 4). The
/// address is the same as a direct deploy: the deployer still makes it, salt 0.
contract Ensure {
    address internal constant DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;

    function ensure(bytes calldata init) external {
        address a = address(
            uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), DEPLOYER, bytes32(0), keccak256(init)))))
        );
        if (a.code.length != 0) return;
        (bool ok,) = DEPLOYER.call(abi.encodePacked(bytes32(0), init));
        require(ok && a.code.length != 0, "deploy failed");
    }
}
