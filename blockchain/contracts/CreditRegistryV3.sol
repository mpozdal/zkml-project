// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";

/// @dev Weryfikator obwodu v3: sygnaly publiczne [y, applicant].
interface IVerifierV3 {
    function verifyProof(
        uint[2] calldata proofA,
        uint[2][2] calldata proofB,
        uint[2] calldata proofC,
        uint[2] calldata publicSignals
    ) external view returns (bool);
}

/**
 * @dev Rejestr dla obwodu v3. Rozni sie od CreditRegistry wylacznie tym, ze
 *      dowod niesie adres wnioskodawcy jako drugi sygnal publiczny, a kontrakt
 *      przyjmuje go tylko od tego adresu. Zamyka to scenariusz V
 *      (front-running): napastnik, ktory przechwyci dowod z puli transakcji,
 *      nie moze go przedlozyc z wlasnego konta, a zmiana sygnalu applicant
 *      na wlasny adres uniewaznia dowod.
 *
 *      Struktura rekordu jest celowo taka sama jak w CreditRegistry, aby
 *      roznica kosztu gazu wynikala tylko z powiazania z nadawca.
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
