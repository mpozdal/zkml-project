// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";

/// @dev Verifier for circuit v3: public signals [y, applicant].
interface IVerifierV3P {
    function verifyProof(
        uint[2] calldata proofA,
        uint[2][2] calldata proofB,
        uint[2] calldata proofC,
        uint[2] calldata publicSignals
    ) external view returns (bool);
}

/**
 * @dev GAS BENCHMARK VARIANT (item 8): a copy of CreditRegistryV3 that differs only in
 *      the layout of the CreditApplication struct. It measures (rather than
 *      estimates) the effect of packing the record into storage slots.
 */
contract CreditRegistryV3Packed is Ownable, Pausable {
    IVerifierV3P public immutable verifier;

    // Packing: isApproved, exists and timestamp (uint64) share one slot
    // (1 + 1 + 8 bytes), proofHash takes the second. The unpacked version
    // uses 4 slots.
    struct CreditApplication {
        bool isApproved;
        bool exists;
        uint64 timestamp;
        bytes32 proofHash;
    }

    mapping(address => mapping(uint256 => CreditApplication))
        public userApplications;

    mapping(bytes32 => bool) public usedProofHashes;

    event CreditAnchored(
        address indexed user,
        uint256 indexed applicationId,
        bytes32 indexed proofHash,
        bool isApproved
    );

    constructor(address _verifier) Ownable(msg.sender) {
        verifier = IVerifierV3P(_verifier);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    function anchorCreditDecision(
        uint256 applicationId, uint[2] calldata proofA,
        uint[2][2] calldata proofB, uint[2] calldata proofC,
        uint[2] calldata publicSignals // [y, applicant]
    ) external whenNotPaused {
        require(publicSignals[1] == uint256(uint160(msg.sender)),
            "Proof not bound to sender.");
        require(!userApplications[msg.sender][applicationId].exists,
            "Application ID already used.");
        require(verifier.verifyProof(proofA, proofB, proofC, publicSignals),
            "Invalid ZK proof.");
        bytes32 proofHash = keccak256(
            abi.encode(proofA, proofB, proofC, publicSignals));
        require(!usedProofHashes[proofHash], "Proof already anchored.");
        bool isApproved = publicSignals[0] == 1;
        userApplications[msg.sender][applicationId] = CreditApplication(
            isApproved, true, uint64(block.timestamp), proofHash);
        usedProofHashes[proofHash] = true;
        emit CreditAnchored(msg.sender, applicationId, proofHash, isApproved);
    }
}
