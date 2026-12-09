#!/usr/bin/env bash
# ===========================================================================
# Pkt 6: skalowanie provera. Dla n = 4, 8, 16, 32, 64, 150 cech:
# kompilacja, liczba ograniczen, konfiguracja Groth16 i pomiar w Node.js
# (20 przebiegow). Pomiar w przegladarce: scaling/browser/index.html.
#
# Wymaga: circom, keys/ppot_0080_16.ptau (zob. scripts/proof-systems.sh).
# NODE pozwala wskazac konkretna wersje Node.js (domyslnie: node z PATH).
#
# Uruchomienie: cd zero-knowledge && bash scaling/run.sh [--skip-setup]
# ===========================================================================
set -euo pipefail

cd "$(dirname "$0")/.."

NODE=${NODE:-node}
PTAU=keys/ppot_0080_16.ptau
SNARKJS="npx snarkjs"
NS=(4 8 16 32 64 150)
RUNS=${RUNS:-20}

if [[ "${1:-}" != "--skip-setup" ]]; then
	$NODE scaling/gen-circuits.mjs
	mkdir -p scaling/build scaling/keys
	for n in "${NS[@]}"; do
		circom "scaling/circuits/credit_n$n.circom" --r1cs --wasm -o scaling/build \
			| tee "scaling/build/credit_n$n.compile.txt" | grep -E 'constraints' || true
		python3 - "$n" <<'EOF'
import json, re, sys
n = sys.argv[1]
text = open(f"scaling/build/credit_n{n}.compile.txt").read()
nl = int(re.search(r"non-linear constraints: (\d+)", text).group(1))
li = int(re.search(r"(?<!non-)linear constraints: (\d+)", text).group(1))
json.dump({"nonLinear": nl, "linear": li, "total": nl + li},
          open(f"scaling/build/credit_n{n}.info.json", "w"))
EOF
		$SNARKJS groth16 setup "scaling/build/credit_n$n.r1cs" "$PTAU" "scaling/keys/credit_n${n}_0000.zkey" >/dev/null
		$SNARKJS zkey contribute "scaling/keys/credit_n${n}_0000.zkey" "scaling/keys/credit_n${n}_final.zkey" \
			--name="scaling" -e="zkml-scaling-$n" >/dev/null
		rm "scaling/keys/credit_n${n}_0000.zkey"
		$SNARKJS zkey export verificationkey "scaling/keys/credit_n${n}_final.zkey" "scaling/keys/credit_n${n}_vkey.json" >/dev/null
	done
fi

echo "Node: $($NODE --version)"
for n in "${NS[@]}"; do
	$NODE scaling/bench-node.mjs "$n" "$RUNS"
done
