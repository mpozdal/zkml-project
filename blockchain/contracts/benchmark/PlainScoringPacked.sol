// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @dev Baseline for hypothesis H2: a registry that evaluates the model
 *      directly on-chain, without a zero-knowledge proof.
 *
 *      The applicant's features are plain transaction arguments, which is
 *      exactly what the proof-based variant avoids. The contract only
 *      measures gas as a function of the number of features, so the weights
 *      are generated arithmetically as code constants - their values do not
 *      affect the cost; what matters is the number of multiplications,
 *      divisions and additions and the calldata size.
 */
/// @dev PlainScoring with the packed record layout (item 8).
contract PlainScoringPacked {
    int256 private constant SCALE = 1000;
    int256 private constant BIAS = 906;

    // Packed as in CreditRegistryPacked: 2 slots instead of 4.
    struct CreditApplication {
        bool isApproved;
        bool exists;
        uint64 timestamp;
        bytes32 inputHash;
    }

    mapping(address => mapping(uint256 => CreditApplication))
        public userApplications;

    event CreditAnchoredPlainPacked(
        address indexed user,
        uint256 indexed applicationId,
        bytes32 indexed inputHash,
        bool isApproved
    );

    function anchorPlainDecision(
        uint256 applicationId,
        int256[] calldata features
    ) external {
        require(
            !userApplications[msg.sender][applicationId].exists,
            "Application ID already used."
        );

        int256 score = BIAS;
        uint256 n = features.length;

        for (uint256 i = 0; i < n; ++i) {
            score += (features[i] * _weight(i)) / SCALE;
        }

        bool isApproved = score >= 0;
        bytes32 inputHash = keccak256(abi.encode(features));

        userApplications[msg.sender][applicationId] = CreditApplication({
            isApproved: isApproved,
            exists: true,
            timestamp: uint64(block.timestamp),
            inputHash: inputHash
        });

        emit CreditAnchoredPlainPacked(
            msg.sender,
            applicationId,
            inputHash,
            isApproved
        );
    }

    function _weight(uint256 i) private pure returns (int256) {
        return int256(uint256(i)) * 7 - 274;
    }
}
