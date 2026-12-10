// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";

/// @dev Verifier for circuit v3: public signals [y, applicant].
interface IVerifierV3 {
    function verifyProof(
        uint[2] calldata proofA,
        uint[2][2] calldata proofB,
        uint[2] calldata proofC,
        uint[2] calldata publicSignals
    ) external view returns (bool);
}

/**
 * @dev Registry for circuit v3. It differs from CreditRegistry only in that
 *      the proof carries the applicant address as a second public signal and
 *      the contract accepts it only from that address. This closes scenario V
 *      (front-running): an attacker who captures the proof from the mempool
 *      cannot submit it from their own account, and replacing the applicant
 *      signal with their own address invalidates the proof.
 *
 *      The record layout is deliberately the same as in CreditRegistry, so
 *      that the gas difference comes only from the sender binding.
 */
contract CreditRegistryV3 is Ownable, Pausable {
    IVerifierV3 public immutable verifier;

    struct CreditApplication {
        bool isApproved;
        uint256 timestamp;
        bool exists;
        bytes32 proofHash;
    }

    mapping(address => mapping(uint256 => CreditApplication))
        public userApplications;

    // Rejects only a byte-identical resubmission: Groth16 proofs are malleable
    // ((-A, -B, C) is also valid). Reuse by another account is prevented by
    // the sender check in anchorCreditDecision, not by this mapping.
    mapping(bytes32 => bool) public usedProofHashes;

    event CreditAnchored(
        address indexed user,
        uint256 indexed applicationId,
        bytes32 indexed proofHash,
        bool isApproved
    );

    constructor(address _verifier) Ownable(msg.sender) {
        verifier = IVerifierV3(_verifier);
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
            isApproved, block.timestamp, true, proofHash);
        usedProofHashes[proofHash] = true;
        emit CreditAnchored(msg.sender, applicationId, proofHash, isApproved);
    }
}
