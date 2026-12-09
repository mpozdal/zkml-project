#!/usr/bin/env bash
# ===========================================================================
# Pkt 7: weryfikatory Plonk i fflonk (snarkjs) dla obwodu v3, do porownania
# kosztu gazu z Groth16 (blockchain/test/ProofSystemGas.test.ts).
#
# Wymaga: build/v3 (scripts/rebuild.sh) oraz pliku Powers of Tau 2^16.
# fflonk potrzebuje ok. 9x wiekszej dziedziny niz liczba ograniczen Plonk
# (875 -> dziedzina 1024), dlatego lokalny pot12 nie wystarcza. Uzyty plik:
# Perpetual Powers of Tau (PSE), runda 80, 2^16:
#   https://pse-trusted-setup-ppot.s3.eu-central-1.amazonaws.com/pot28_0080/ppot_0080_16.ptau
# Integralnosc: npx snarkjs powersoftau verify keys/ppot_0080_16.ptau
#
# Plonk i fflonk maja setup uniwersalny (bez fazy 2), wiec klucze .zkey sa
# deterministyczne i nie sa wersjonowane. Dowody i dane wywolania sa.
#
# Uruchomienie: cd zero-knowledge && bash scripts/proof-systems.sh
# ===========================================================================
set -euo pipefail

cd "$(dirname "$0")/.."

SNARKJS="npx snarkjs"
PTAU=keys/ppot_0080_16.ptau
R1CS=build/v3/credit_classifier_v3.r1cs
WASM=build/v3/credit_classifier_v3_js/credit_classifier_v3.wasm
OUT=proof-systems
VERIFIERS=../blockchain/contracts/verifiers

if [[ ! -f "$PTAU" ]]; then
	echo "Brak $PTAU - pobierz plik (adres w naglowku skryptu)." >&2
	exit 1
fi

mkdir -p "$OUT" "$VERIFIERS"

$SNARKJS plonk setup "$R1CS" "$PTAU" "$OUT/v3_plonk.zkey"
$SNARKJS fflonk setup "$R1CS" "$PTAU" "$OUT/v3_fflonk.zkey"

$SNARKJS zkey export solidityverifier "$OUT/v3_plonk.zkey" "$VERIFIERS/PlonkVerifierV3.sol"
$SNARKJS zkey export solidityverifier "$OUT/v3_fflonk.zkey" "$VERIFIERS/FflonkVerifierV3.sol"

for system in plonk fflonk; do
	$SNARKJS zkey export verificationkey "$OUT/v3_$system.zkey" "$OUT/v3_${system}_vkey.json"
	for name in honest victim; do
		$SNARKJS "$system" fullprove "attack-v3/input_$name.json" "$WASM" "$OUT/v3_$system.zkey" \
			"$OUT/proof_${system}_$name.json" "$OUT/public_${system}_$name.json"
		$SNARKJS "$system" verify "$OUT/v3_${system}_vkey.json" \
			"$OUT/public_${system}_$name.json" "$OUT/proof_${system}_$name.json"
		$SNARKJS zkey export soliditycalldata "$OUT/public_${system}_$name.json" \
			"$OUT/proof_${system}_$name.json" >"$OUT/calldata_${system}_$name.txt"
	done
done

# Groth16 v3 - te same dowody co w scenariuszach (attack-v3/).
for name in honest victim; do
	$SNARKJS zkey export soliditycalldata "attack-v3/public_$name.json" \
		"attack-v3/proof_$name.json" >"$OUT/calldata_groth16_$name.txt"
done
