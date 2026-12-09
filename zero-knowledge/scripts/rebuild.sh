#!/usr/bin/env bash
# ===========================================================================
# Odtwarza wszystkie artefakty obwodow v1 i v2 oraz eksperymentow ataku
# (scenariusze I-V) z biezacych zrodel .circom.
#
# Wymaga: circom 2.x, snarkjs (node_modules), keys/pot12_final.ptau
# (faza 1 Powers of Tau, 2^12 ograniczen; nie jest wersjonowana).
#
# Uruchomienie: cd zero-knowledge && bash scripts/rebuild.sh
# ===========================================================================
set -euo pipefail

cd "$(dirname "$0")/.."

SNARKJS="npx snarkjs"
LIB="-l node_modules/circomlib"
PTAU="keys/pot12_final.ptau"
CONTRACTS="../blockchain/contracts"

# Entropia podawana jawnie tylko po to, by skrypt nie pytal o nia
# interaktywnie. snarkjs i tak domiesza losowosc, wiec kazde uruchomienie
# daje nowe klucze (a wiec nowe Verifier*.sol i dowody). Uklady ograniczen
# (R1CS) i sygnaly publiczne sa natomiast deterministyczne. Pomiary gazu
# korzystaja z wersjonowanych dowodow, nie z regenerowanych.
ENTROPY="zkml-credit-research-artifact"

log() { printf '\n==> %s\n' "$*"; }

setup_groth16() { # r1cs  out_prefix
	$SNARKJS groth16 setup "$1" "$PTAU" "$2_0000.zkey" >/dev/null
	$SNARKJS zkey contribute "$2_0000.zkey" "$2_0001.zkey" \
		--name="research" -e="$ENTROPY" >/dev/null
}

prove() { # wasm zkey input proof public [wtns]
	local wtns="${6:-$(mktemp -t wtns).wtns}"
	$SNARKJS wtns calculate "$1" "$3" "$wtns" >/dev/null
	$SNARKJS groth16 prove "$2" "$wtns" "$4" "$5" >/dev/null
}

# ---------------------------------------------------------------- v1
log "v1: kompilacja"
circom circuits/credit_classifier.circom --r1cs --wasm --sym $LIB -o build
$SNARKJS r1cs info build/credit_classifier.r1cs

log "v1: konfiguracja Groth16"
setup_groth16 build/credit_classifier.r1cs keys/credit_classifier
$SNARKJS zkey export verificationkey keys/credit_classifier_0001.zkey keys/verification_key.json
$SNARKJS zkey export solidityverifier keys/credit_classifier_0001.zkey "$CONTRACTS/Verifier.sol"

log "v1: dowod referencyjny (wnioskodawca z aplikacji, y = 1)"
prove build/credit_classifier_js/credit_classifier.wasm keys/credit_classifier_0001.zkey \
	build/input.json build/proof.json build/public.json build/witness.wtns

# ---------------------------------------------------------------- v2
log "v2: kompilacja"
mkdir -p build/v2
circom circuits/credit_classifier_v2.circom --r1cs --wasm --sym $LIB -o build/v2
$SNARKJS r1cs info build/v2/credit_classifier_v2.r1cs

log "v2: konfiguracja Groth16"
setup_groth16 build/v2/credit_classifier_v2.r1cs keys/credit_classifier_v2
$SNARKJS zkey export verificationkey keys/credit_classifier_v2_0001.zkey keys/verification_key_v2.json
$SNARKJS zkey export solidityverifier keys/credit_classifier_v2_0001.zkey "$CONTRACTS/VerifierV2.sol"
# snarkjs zawsze nazywa kontrakt Groth16Verifier - nadajemy unikalna nazwe.
sed -i.bak 's/contract Groth16Verifier /contract Groth16VerifierV2 /' "$CONTRACTS/VerifierV2.sol"
rm -f "$CONTRACTS/VerifierV2.sol.bak"

log "v2: dowody do pomiaru gazu (odmowa i zgoda)"
mkdir -p attack-v2
V2_WASM=build/v2/credit_classifier_v2_js/credit_classifier_v2.wasm
V2_ZKEY=keys/credit_classifier_v2_0001.zkey
prove $V2_WASM $V2_ZKEY attack/input.json attack-v2/proof_honest.json attack-v2/public_honest.json
prove $V2_WASM $V2_ZKEY build/input.json attack-v2/proof_victim.json attack-v2/public_victim.json

# ------------------------------------- Scenariusze I, II, IV, V (attack/)
log "attack: dowod uczciwy (y = 0) i dowod ofiary (y = 1)"
circom circuits/credit_classifier.circom --r1cs --wasm $LIB -o attack
prove attack/credit_classifier_js/credit_classifier.wasm keys/credit_classifier_0001.zkey \
	attack/input.json attack/proof_honest.json attack/public_honest.json attack/witness_honest.wtns
$SNARKJS wtns export json attack/witness_honest.wtns attack/w_honest.json >/dev/null
cp build/proof.json attack/proof_victim.json
cp build/public.json attack/public_victim.json

log "attack: model z podmieniona waga (scenariusz II)"
circom circuits/credit_classifier_tampered.circom --r1cs --wasm $LIB -o attack
$SNARKJS groth16 setup attack/credit_classifier_tampered.r1cs "$PTAU" attack/tampered_0000.zkey >/dev/null
$SNARKJS zkey contribute attack/tampered_0000.zkey attack/tampered_final.zkey \
	--name="attacker" -e="$ENTROPY-tampered" >/dev/null
$SNARKJS zkey export verificationkey attack/tampered_final.zkey attack/vk_tampered.json
prove attack/credit_classifier_tampered_js/credit_classifier_tampered.wasm attack/tampered_final.zkey \
	attack/input.json attack/proof_tampered.json attack/public_tampered.json attack/witness_tampered.wtns
$SNARKJS wtns export json attack/witness_tampered.wtns attack/w_tampered.json >/dev/null

# ---------------------------------------- Scenariusz III (attack-witness/)
log "attack-witness: falszowanie swiadka wobec v1"
circom circuits/credit_classifier.circom --r1cs --wasm $LIB -o attack-witness
circom attack-witness/credit_classifier_forged.circom --r1cs --wasm $LIB -o attack-witness
shasum -a 256 attack-witness/credit_classifier.r1cs attack-witness/credit_classifier_forged.r1cs
if ! cmp -s attack-witness/credit_classifier.r1cs attack-witness/credit_classifier_forged.r1cs; then
	echo "BLAD: R1CS obwodu sfalszowanego rozni sie od uczciwego" >&2
	exit 1
fi
prove attack-witness/credit_classifier_forged_js/credit_classifier_forged.wasm keys/credit_classifier_0001.zkey \
	attack/input.json attack-witness/forged_proof.json attack-witness/forged_public.json attack-witness/forged.wtns
$SNARKJS wtns export json attack-witness/forged.wtns attack-witness/forged_w.json >/dev/null
$SNARKJS groth16 verify keys/verification_key.json attack-witness/forged_public.json attack-witness/forged_proof.json
cp attack-witness/forged_proof.json attack/forged_proof.json
cp attack-witness/forged_public.json attack/forged_public.json

log "attack-witness: ten sam atak wobec v2 (oczekiwany blad)"
circom circuits/credit_classifier_v2.circom --r1cs --wasm $LIB -o attack-witness
circom attack-witness/credit_classifier_v2_forged.circom --r1cs --wasm $LIB -o attack-witness
$SNARKJS wtns calculate attack-witness/credit_classifier_v2_js/credit_classifier_v2.wasm \
	attack/input.json attack-witness/honest_v2.wtns >/dev/null
$SNARKJS wtns export json attack-witness/honest_v2.wtns attack-witness/honest_v2_w.json >/dev/null
if $SNARKJS wtns calculate attack-witness/credit_classifier_v2_forged_js/credit_classifier_v2_forged.wasm \
	attack/input.json attack-witness/forged_v2.wtns >/dev/null 2>&1; then
	echo "BLAD: v2 przyjal sfalszowanego swiadka" >&2
	exit 1
fi
echo "v2 odrzuca sfalszowanego swiadka (Assert Failed) - zgodnie z oczekiwaniem"

log "attack-witness: falszowanie przez ujemna reszte wobec v2 (oczekiwany blad)"
circom attack-witness/credit_classifier_v2_negrem.circom --r1cs --wasm $LIB -o attack-witness
if ! cmp -s attack-witness/credit_classifier_v2.r1cs attack-witness/credit_classifier_v2_negrem.r1cs; then
	echo "BLAD: R1CS obwodu z ujemna reszta rozni sie od v2" >&2
	exit 1
fi
if $SNARKJS wtns calculate attack-witness/credit_classifier_v2_negrem_js/credit_classifier_v2_negrem.wasm \
	attack-witness/input_negrem.json attack-witness/negrem.wtns >/dev/null 2>&1; then
	echo "BLAD: v2 przyjal swiadka z ujemna reszta" >&2
	exit 1
fi
echo "v2 odrzuca swiadka z ujemna reszta - zgodnie z oczekiwaniem"

# ---------------------------------------------------------------- v3
# Adres wnioskodawcy: konto nr 1 domyslnego mnemonika Hardhat
# (0x70997970C51812dc3A010C7d01b50e0d17dc79C8), czyli "ofiara" w testach.
APPLICANT=642829559307850963015472508762062935916233390536

log "v3: kompilacja"
circom circuits/credit_classifier_v3.circom --r1cs --wasm --sym $LIB -o build/v3
$SNARKJS r1cs info build/v3/credit_classifier_v3.r1cs

log "v3: konfiguracja Groth16"
setup_groth16 build/v3/credit_classifier_v3.r1cs keys/credit_classifier_v3
$SNARKJS zkey export verificationkey keys/credit_classifier_v3_0001.zkey keys/verification_key_v3.json
$SNARKJS zkey export solidityverifier keys/credit_classifier_v3_0001.zkey "$CONTRACTS/VerifierV3.sol"
sed -i.bak 's/contract Groth16Verifier /contract Groth16VerifierV3 /' "$CONTRACTS/VerifierV3.sol"
rm -f "$CONTRACTS/VerifierV3.sol.bak"

log "attack-v3: dowody uczciwy (y = 0) i ofiary (y = 1) zwiazane z adresem"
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

log "attack-v3: model z podmieniona waga (scenariusz II)"
circom attack-v3/credit_classifier_v3_tampered.circom --r1cs --wasm $LIB -o attack-v3
$SNARKJS groth16 setup attack-v3/credit_classifier_v3_tampered.r1cs "$PTAU" attack-v3/tampered_0000.zkey >/dev/null
$SNARKJS zkey contribute attack-v3/tampered_0000.zkey attack-v3/tampered_final.zkey \
	--name="attacker" -e="$ENTROPY-tampered-v3" >/dev/null
$SNARKJS zkey export verificationkey attack-v3/tampered_final.zkey attack-v3/vk_tampered.json
prove attack-v3/credit_classifier_v3_tampered_js/credit_classifier_v3_tampered.wasm attack-v3/tampered_final.zkey \
	attack-v3/input_honest.json attack-v3/proof_tampered.json attack-v3/public_tampered.json

log "attack-v3: falszowanie swiadka (scenariusz III, oczekiwany blad)"
circom circuits/credit_classifier_v3.circom --r1cs $LIB -o attack-v3
circom attack-v3/credit_classifier_v3_forged.circom --r1cs --wasm $LIB -o attack-v3
if ! cmp -s attack-v3/credit_classifier_v3.r1cs attack-v3/credit_classifier_v3_forged.r1cs; then
	echo "BLAD: R1CS obwodu sfalszowanego rozni sie od v3" >&2
	exit 1
fi
if $SNARKJS wtns calculate attack-v3/credit_classifier_v3_forged_js/credit_classifier_v3_forged.wasm \
	attack-v3/input_honest.json attack-v3/forged.wtns >/dev/null 2>&1; then
	echo "BLAD: v3 przyjal sfalszowanego swiadka" >&2
	exit 1
fi
echo "v3 odrzuca sfalszowanego swiadka (Assert Failed) - zgodnie z oczekiwaniem"

log "attack-v3: falszowanie przez ujemna reszte wobec v3 (oczekiwany blad)"
circom attack-v3/credit_classifier_v3_negrem.circom --r1cs --wasm $LIB -o attack-v3
if ! cmp -s attack-v3/credit_classifier_v3.r1cs attack-v3/credit_classifier_v3_negrem.r1cs; then
	echo "BLAD: R1CS obwodu z ujemna reszta rozni sie od v3" >&2
	exit 1
fi
if $SNARKJS wtns calculate attack-v3/credit_classifier_v3_negrem_js/credit_classifier_v3_negrem.wasm \
	attack-v3/input_negrem.json attack-v3/negrem.wtns >/dev/null 2>&1; then
	echo "BLAD: v3 przyjal swiadka z ujemna reszta" >&2
	exit 1
fi
echo "v3 odrzuca swiadka z ujemna reszta - zgodnie z oczekiwaniem"

# -------------------------------------------------------- podsumowanie
log "sygnaly publiczne"
for f in build/public.json attack/public_honest.json attack/public_tampered.json \
	attack/public_victim.json attack/forged_public.json \
	attack-v2/public_honest.json attack-v2/public_victim.json \
	attack-v3/public_honest.json attack-v3/public_victim.json attack-v3/public_tampered.json; do
	printf '%-32s %s\n' "$f" "$(tr -d ' \n' <"$f")"
done
