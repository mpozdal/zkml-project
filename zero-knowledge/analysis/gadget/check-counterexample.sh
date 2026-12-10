#!/usr/bin/env bash
# Shows that the v1 term (term_v1_wm269) is under-constrained: a witness with
# the quotient lowered by 2 and the remainder raised by 2*SCALE satisfies the
# same R1CS but yields q = -537 instead of the honest -538 for x = 2000.
# Picus v1.0.3 with z3 (120 s per query) nevertheless reports this R1CS as
# "properly constrained" (results.json).
#
# Usage: bash analysis/gadget/check-counterexample.sh  (from zero-knowledge/)
set -euo pipefail
cd "$(dirname "$0")"
ZK=$(cd ../.. && pwd)
SNARKJS="$ZK/node_modules/.bin/snarkjs"
TMP=$(mktemp -d "${TMPDIR:-/tmp}/gadget.XXXXXX")
trap 'rm -rf "$TMP"' EXIT

sed -e 's|absQuot <-- absProd \\ SCALE;|absQuot <-- absProd \\ SCALE - 2;|' \
	-e 's|absRem  <-- absProd % SCALE;|absRem  <-- absProd % SCALE + 2 * SCALE;|' \
	-e "s|include \"../../node_modules|include \"$ZK/node_modules|" \
	signed_term.circom >"$TMP/signed_term.circom"
grep -q 'SCALE - 2;' "$TMP/signed_term.circom" || { echo "ERROR: hint rewrite failed" >&2; exit 1; }
printf 'pragma circom 2.0.6;\ninclude "signed_term.circom";\ncomponent main = SignedTerm(-269, 1);\n' >"$TMP/forged.circom"
circom term_v1_wm269.circom --r1cs -o "$TMP" >/dev/null
circom "$TMP/forged.circom" --r1cs --wasm -o "$TMP" >/dev/null
cmp "$TMP/term_v1_wm269.r1cs" "$TMP/forged.r1cs"
echo "forged circuit has the same R1CS as term_v1_wm269"

echo '{"x": "2000"}' >"$TMP/in.json"
$SNARKJS wtns calculate "$TMP/forged_js/forged.wasm" "$TMP/in.json" "$TMP/f.wtns" >/dev/null
$SNARKJS wtns check "$TMP/forged.r1cs" "$TMP/f.wtns" | grep -q "WITNESS IS CORRECT"
$SNARKJS wtns export json "$TMP/f.wtns" "$TMP/f.json" >/dev/null
python3 - "$TMP/f.json" <<'PY'
import json, sys
r = 21888242871839275222246405745257275088548364400416034343698204186575808495617
q = int(json.load(open(sys.argv[1]))[1])
q = q - r if q > r // 2 else q
print(f"witness satisfies the R1CS; q = {q} (honest q = -538)")
assert q == -537
PY
