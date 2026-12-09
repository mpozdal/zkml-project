#!/usr/bin/env bash
# Item 12: Groth16 for circuit v3 on the BLS12-381 curve (EIP-2537 precompiles).
# Compiles v3 with --prime bls12381, runs a local 2^12 ceremony (a single
# participant - for measurements only), proves the inputs from attack-v3/
# and generates the Solidity verifier and calldata.
# Usage (from the zero-knowledge directory): bash bls12381/build.sh
set -euo pipefail
cd "$(dirname "$0")/.."
B=bls12381/build K=bls12381/keys
mkdir -p "$B" "$K"
S() { npx snarkjs "$@" >/dev/null; }

circom circuits/credit_classifier_v3.circom --prime bls12381 --r1cs --wasm --sym -l node_modules/circomlib -o "$B"

if [[ ! -f $K/pot12_bls_final.ptau ]]; then
	S powersoftau new bls12-381 12 $K/pot12_bls_0000.ptau
	S powersoftau contribute $K/pot12_bls_0000.ptau $K/pot12_bls_0001.ptau --name=research -e="zkml-bls"
	S powersoftau prepare phase2 $K/pot12_bls_0001.ptau $K/pot12_bls_final.ptau
fi
S groth16 setup $B/credit_classifier_v3.r1cs $K/pot12_bls_final.ptau $K/v3_bls_0000.zkey
S zkey contribute $K/v3_bls_0000.zkey $K/v3_bls_final.zkey --name=research -e=zkml-bls-v3
S zkey export verificationkey $K/v3_bls_final.zkey bls12381/vkey.json

for n in honest victim; do
	S groth16 fullprove attack-v3/input_$n.json $B/credit_classifier_v3_js/credit_classifier_v3.wasm \
		$K/v3_bls_final.zkey bls12381/proof_$n.json bls12381/public_$n.json
	npx snarkjs groth16 verify bls12381/vkey.json bls12381/public_$n.json bls12381/proof_$n.json | grep -q "OK!"
done

node bls12381/gen-verifier.mjs
echo "Done. Measure: cd ../blockchain && npx hardhat test test/ProofSystemGas.test.ts"
