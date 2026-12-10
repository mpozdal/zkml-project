// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @dev Mock IVerifierV3 (two public signals) used to isolate the gas cost of
 *      CreditRegistryV3 itself. Same storage layout as MockVerifier, so both
 *      mocks cost the same to call.
 */
contract MockVerifierV3 {
    bool private _result = true;

    function setResult(bool result) external {
        _result = result;
    }

    function verifyProof(
        uint[2] calldata,
        uint[2][2] calldata,
        uint[2] calldata,
        uint[2] calldata
    ) external view returns (bool) {
        return _result;
    }
}
