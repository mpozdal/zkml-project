#!/usr/bin/env bash
# ===========================================================================
# Rebuilds all artifacts of circuits v1-v3 and of the attack experiments
# (scenarios I-V) from the current .circom sources.
#
# Requires: circom 2.x, snarkjs (node_modules), keys/pot12_final.ptau
# (Powers of Tau phase 1, 2^12 constraints; not versioned).
#
# Run: cd zero-knowledge && bash scripts/rebuild.sh
# ===========================================================================
set -euo pipefail

cd "$(dirname "$0")/.."

SNARKJS="npx snarkjs"
LIB="-l node_modules/circomlib"
PTAU="keys/pot12_final.ptau"
CONTRACTS="../blockchain/contracts"

# Entropy is passed explicitly only so that the script does not prompt for
# it. snarkjs still mixes in randomness, so every run produces new keys and
# OVERWRITES the versioned Verifier*.sol files and proofs in attack/,
# attack-v2/ and attack-v3/, which the gas benchmark reads. Constraint
# systems (R1CS) and public signals are deterministic; verification gas is
# unchanged, but calldata bytes (and hence total transaction gas) differ by
# a few tens of gas from the published gas-benchmark*.json.
ENTROPY="zkml-credit-research-artifact"

log() { printf '\n==> %s\n' "$*"; }

setup_groth16() { # r1cs  out_prefix
	$SNARKJS groth16 setup "$1" "$PTAU" "$2_0000.zkey" >/dev/null
	$SNARKJS zkey contribute "$2_0000.zkey" "$2_0001.zkey" \
		--name="research" -e="$ENTROPY" >/dev/null
}

prove() { # wasm zkey input proof public [wtns]
	# Without an explicit witness path, use a private temporary file and
	# remove it afterwards (mktemp needs the XXXXXX template on GNU/Linux).
	local wtns tmp="" status=0
	if [[ -n "${6:-}" ]]; then
		wtns="$6"
	else
		tmp=$(mktemp "${TMPDIR:-/tmp}/wtns.XXXXXX")
		wtns="$tmp"
		# Also on Ctrl-C / SIGTERM: remove the witness, then exit.
		trap 'rm -f "$tmp"; exit 130' INT TERM
	fi
	# The temporary file holds the full private witness: remove it on failure too.
	{ $SNARKJS wtns calculate "$1" "$3" "$wtns" >/dev/null &&
		$SNARKJS groth16 prove "$2" "$wtns" "$4" "$5" >/dev/null; } || status=$?
	if [[ -n "$tmp" ]]; then
		rm -f "$tmp"
		trap - INT TERM
	fi
	return "$status"
}

# Succeeds only if witness generation fails on a circuit assertion. Any other
# error (missing file, wrong input signal name) aborts the script instead of
# being mistaken for the circuit rejecting a forged witness.
expect_assert_failure() { # wasm input out_wtns
	local log
	if log=$($SNARKJS wtns calculate "$1" "$2" "$3" 2>&1); then
		return 1
	fi
	if ! grep -q "Assert Failed" <<<"$log"; then
		echo "ERROR: witness generation failed for another reason:" >&2
		echo "$log" | head -5 >&2
		exit 1
	fi
}

# ---------------------------------------------------------------- v1
log "v1: compile"
circom circuits/credit_classifier.circom --r1cs --wasm --sym $LIB -o build
$SNARKJS r1cs info build/credit_classifier.r1cs

log "v1: Groth16 setup"
setup_groth16 build/credit_classifier.r1cs keys/credit_classifier
$SNARKJS zkey export verificationkey keys/credit_classifier_0001.zkey keys/verification_key.json
$SNARKJS zkey export solidityverifier keys/credit_classifier_0001.zkey "$CONTRACTS/Verifier.sol"

log "v1: reference proof (applicant from the web app, y = 1)"
prove build/credit_classifier_js/credit_classifier.wasm keys/credit_classifier_0001.zkey \
	build/input.json build/proof.json build/public.json build/witness.wtns

# ---------------------------------------------------------------- v2
log "v2: compile"
mkdir -p build/v2
circom circuits/credit_classifier_v2.circom --r1cs --wasm --sym $LIB -o build/v2
$SNARKJS r1cs info build/v2/credit_classifier_v2.r1cs

log "v2: Groth16 setup"
setup_groth16 build/v2/credit_classifier_v2.r1cs keys/credit_classifier_v2
$SNARKJS zkey export verificationkey keys/credit_classifier_v2_0001.zkey keys/verification_key_v2.json
$SNARKJS zkey export solidityverifier keys/credit_classifier_v2_0001.zkey "$CONTRACTS/VerifierV2.sol"
# snarkjs always names the contract Groth16Verifier - give it a unique name.
sed -i.bak 's/contract Groth16Verifier /contract Groth16VerifierV2 /' "$CONTRACTS/VerifierV2.sol"
rm -f "$CONTRACTS/VerifierV2.sol.bak"

log "v2: proofs for the gas benchmark (deny and approve)"
mkdir -p attack-v2
V2_WASM=build/v2/credit_classifier_v2_js/credit_classifier_v2.wasm
V2_ZKEY=keys/credit_classifier_v2_0001.zkey
prove $V2_WASM $V2_ZKEY attack/input.json attack-v2/proof_honest.json attack-v2/public_honest.json
prove $V2_WASM $V2_ZKEY build/input.json attack-v2/proof_victim.json attack-v2/public_victim.json

# ---------------------------------------- Scenarios I, II, IV, V (attack/)
log "attack: honest proof (y = 0) and victim proof (y = 1)"
circom circuits/credit_classifier.circom --r1cs --wasm $LIB -o attack
prove attack/credit_classifier_js/credit_classifier.wasm keys/credit_classifier_0001.zkey \
	attack/input.json attack/proof_honest.json attack/public_honest.json attack/witness_honest.wtns
$SNARKJS wtns export json attack/witness_honest.wtns attack/w_honest.json >/dev/null
cp build/proof.json attack/proof_victim.json
cp build/public.json attack/public_victim.json

log "attack: model with a substituted weight (scenario II)"
circom circuits/credit_classifier_tampered.circom --r1cs --wasm $LIB -o attack
$SNARKJS groth16 setup attack/credit_classifier_tampered.r1cs "$PTAU" attack/tampered_0000.zkey >/dev/null
$SNARKJS zkey contribute attack/tampered_0000.zkey attack/tampered_final.zkey \
	--name="attacker" -e="$ENTROPY-tampered" >/dev/null
$SNARKJS zkey export verificationkey attack/tampered_final.zkey attack/vk_tampered.json
prove attack/credit_classifier_tampered_js/credit_classifier_tampered.wasm attack/tampered_final.zkey \
	attack/input.json attack/proof_tampered.json attack/public_tampered.json attack/witness_tampered.wtns
$SNARKJS wtns export json attack/witness_tampered.wtns attack/w_tampered.json >/dev/null

# ------------------------------------------ Scenario III (attack-witness/)
log "attack-witness: witness forgery against v1"
circom circuits/credit_classifier.circom --r1cs --wasm $LIB -o attack-witness
circom attack-witness/credit_classifier_forged.circom --r1cs --wasm $LIB -o attack-witness
shasum -a 256 attack-witness/credit_classifier.r1cs attack-witness/credit_classifier_forged.r1cs
if ! cmp -s attack-witness/credit_classifier.r1cs attack-witness/credit_classifier_forged.r1cs; then
	echo "ERROR: the forged circuit R1CS differs from the honest one" >&2
	exit 1
fi
prove attack-witness/credit_classifier_forged_js/credit_classifier_forged.wasm keys/credit_classifier_0001.zkey \
	attack/input.json attack-witness/forged_proof.json attack-witness/forged_public.json attack-witness/forged.wtns
$SNARKJS wtns export json attack-witness/forged.wtns attack-witness/forged_w.json >/dev/null
$SNARKJS groth16 verify keys/verification_key.json attack-witness/forged_public.json attack-witness/forged_proof.json
cp attack-witness/forged_proof.json attack/forged_proof.json
cp attack-witness/forged_public.json attack/forged_public.json

log "attack-witness: the same attack against v2 (failure expected)"
circom circuits/credit_classifier_v2.circom --r1cs --wasm $LIB -o attack-witness
circom attack-witness/credit_classifier_v2_forged.circom --r1cs --wasm $LIB -o attack-witness
if ! cmp -s attack-witness/credit_classifier_v2.r1cs attack-witness/credit_classifier_v2_forged.r1cs; then
	echo "ERROR: the forged v2 circuit R1CS differs from v2" >&2
	exit 1
fi
$SNARKJS wtns calculate attack-witness/credit_classifier_v2_js/credit_classifier_v2.wasm \
	attack/input.json attack-witness/honest_v2.wtns >/dev/null
$SNARKJS wtns export json attack-witness/honest_v2.wtns attack-witness/honest_v2_w.json >/dev/null
if ! expect_assert_failure attack-witness/credit_classifier_v2_forged_js/credit_classifier_v2_forged.wasm \
	attack/input.json attack-witness/forged_v2.wtns; then
	echo "ERROR: v2 accepted the forged witness" >&2
	exit 1
fi
echo "v2 rejects the forged witness (Assert Failed) - as expected"

log "attack-witness: negative-remainder forgery against v2 (failure expected)"
circom attack-witness/credit_classifier_v2_negrem.circom --r1cs --wasm $LIB -o attack-witness
if ! cmp -s attack-witness/credit_classifier_v2.r1cs attack-witness/credit_classifier_v2_negrem.r1cs; then
	echo "ERROR: the negative-remainder circuit R1CS differs from v2" >&2
	exit 1
fi
if ! expect_assert_failure attack-witness/credit_classifier_v2_negrem_js/credit_classifier_v2_negrem.wasm \
	attack-witness/input_negrem.json attack-witness/negrem.wtns; then
	echo "ERROR: v2 accepted the negative-remainder witness" >&2
	exit 1
fi
echo "v2 rejects the negative-remainder witness - as expected"

# ---------------------------------------------------------------- v3
# Applicant address: account #1 of the default Hardhat mnemonic
# (0x70997970C51812dc3A010C7d01b50e0d17dc79C8), the "victim" in the tests.
APPLICANT=642829559307850963015472508762062935916233390536

log "v3: compile"
circom circuits/credit_classifier_v3.circom --r1cs --wasm --sym $LIB -o build/v3
$SNARKJS r1cs info build/v3/credit_classifier_v3.r1cs

log "v3: Groth16 setup"
setup_groth16 build/v3/credit_classifier_v3.r1cs keys/credit_classifier_v3
$SNARKJS zkey export verificationkey keys/credit_classifier_v3_0001.zkey keys/verification_key_v3.json
$SNARKJS zkey export solidityverifier keys/credit_classifier_v3_0001.zkey "$CONTRACTS/VerifierV3.sol"
sed -i.bak 's/contract Groth16Verifier /contract Groth16VerifierV3 /' "$CONTRACTS/VerifierV3.sol"
rm -f "$CONTRACTS/VerifierV3.sol.bak"

log "attack-v3: honest (y = 0) and victim (y = 1) proofs bound to the address"
V3_WASM=build/v3/credit_classifier_v3_js/credit_classifier_v3.wasm
V3_ZKEY=keys/credit_classifier_v3_0001.zkey
node -e "
const fs = require('fs');
const a = '$APPLICANT';
const x = (f) => JSON.parse(fs.readFileSync(f, 'utf8')).x;
fs.writeFileSync('attack-v3/input_honest.json', JSON.stringify({ x: x('attack/input.json'), applicant: a }));
fs.writeFileSync('attack-v3/input_victim.json', JSON.stringify({ x: x('build/input.json'), applicant: a }));
"
prove $V3_WASM $V3_ZKEY attack-v3/input_honest.json attack-v3/proof_honest.json attack-v3/public_honest.json
prove $V3_WASM $V3_ZKEY attack-v3/input_victim.json attack-v3/proof_victim.json attack-v3/public_victim.json
# ProofSystemGas.test.ts checks the Groth16 calldata against VerifierV3, so it
# must be exported from the new proofs too (as scripts/proof-systems.sh does).
for name in honest victim; do
	$SNARKJS zkey export soliditycalldata "attack-v3/public_$name.json" \
		"attack-v3/proof_$name.json" >"proof-systems/calldata_groth16_$name.txt"
done

log "attack-v3: model with a substituted weight (scenario II)"
circom attack-v3/credit_classifier_v3_tampered.circom --r1cs --wasm $LIB -o attack-v3
$SNARKJS groth16 setup attack-v3/credit_classifier_v3_tampered.r1cs "$PTAU" attack-v3/tampered_0000.zkey >/dev/null
$SNARKJS zkey contribute attack-v3/tampered_0000.zkey attack-v3/tampered_final.zkey \
	--name="attacker" -e="$ENTROPY-tampered-v3" >/dev/null
$SNARKJS zkey export verificationkey attack-v3/tampered_final.zkey attack-v3/vk_tampered.json
prove attack-v3/credit_classifier_v3_tampered_js/credit_classifier_v3_tampered.wasm attack-v3/tampered_final.zkey \
	attack-v3/input_honest.json attack-v3/proof_tampered.json attack-v3/public_tampered.json

log "attack-v3: witness forgery (scenario III, failure expected)"
circom circuits/credit_classifier_v3.circom --r1cs $LIB -o attack-v3
circom attack-v3/credit_classifier_v3_forged.circom --r1cs --wasm $LIB -o attack-v3
if ! cmp -s attack-v3/credit_classifier_v3.r1cs attack-v3/credit_classifier_v3_forged.r1cs; then
	echo "ERROR: the forged circuit R1CS differs from v3" >&2
	exit 1
fi
if ! expect_assert_failure attack-v3/credit_classifier_v3_forged_js/credit_classifier_v3_forged.wasm \
	attack-v3/input_honest.json attack-v3/forged.wtns; then
	echo "ERROR: v3 accepted the forged witness" >&2
	exit 1
fi
echo "v3 rejects the forged witness (Assert Failed) - as expected"

log "attack-v3: negative-remainder forgery against v3 (failure expected)"
circom attack-v3/credit_classifier_v3_negrem.circom --r1cs --wasm $LIB -o attack-v3
if ! cmp -s attack-v3/credit_classifier_v3.r1cs attack-v3/credit_classifier_v3_negrem.r1cs; then
	echo "ERROR: the negative-remainder circuit R1CS differs from v3" >&2
	exit 1
fi
if ! expect_assert_failure attack-v3/credit_classifier_v3_negrem_js/credit_classifier_v3_negrem.wasm \
	attack-v3/input_negrem.json attack-v3/negrem.wtns; then
	echo "ERROR: v3 accepted the negative-remainder witness" >&2
	exit 1
fi
echo "v3 rejects the negative-remainder witness - as expected"

# -------------------------------------------------------------- summary
log "public signals"
for f in build/public.json attack/public_honest.json attack/public_tampered.json \
	attack/public_victim.json attack/forged_public.json \
	attack-v2/public_honest.json attack-v2/public_victim.json \
	attack-v3/public_honest.json attack-v3/public_victim.json attack-v3/public_tampered.json; do
	printf '%-32s %s\n' "$f" "$(tr -d ' \n' <"$f")"
done
