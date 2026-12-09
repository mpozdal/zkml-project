#!/usr/bin/env bash
# ===========================================================================
# Analiza obwodow v1, v2, v3 narzedziami Circomspect i Picus (pkt 2 uwag).
#
# Wymaga: circomspect (cargo install circomspect), circom, Docker z obrazem
# veridise/picus:v1.0.3 (tylko amd64; na Apple Silicon przez emulacje).
#
# Uruchomienie: cd zero-knowledge && bash analysis/run-analyzers.sh [--no-picus]
# Wyniki: analysis/results/*.json, surowe wyjscia: analysis/out/ (niewersjonowane)
# ===========================================================================
set -euo pipefail

cd "$(dirname "$0")/.."

VERSIONS=(credit_classifier credit_classifier_v2 credit_classifier_v3)
OUT=analysis/out
RES=analysis/results
PICUS_IMAGE=veridise/picus:v1.0.3
PICUS_TIMEOUT_MS=${PICUS_TIMEOUT_MS:-5000}
# Limit czasu calej analizy jednego obwodu (s); Picus moze nie konczyc sie.
PICUS_WALL_LIMIT_S=${PICUS_WALL_LIMIT_S:-5400}
# Obwody dla Picusa (domyslnie wszystkie), np. PICUS_VERSIONS="credit_classifier_v2".
read -r -a PICUS_VERSIONS <<<"${PICUS_VERSIONS:-${VERSIONS[*]}}"
ONLY_PICUS=0
RUN_PICUS=1
[[ "${1:-}" == "--no-picus" ]] && RUN_PICUS=0
[[ "${1:-}" == "--only-picus" ]] && ONLY_PICUS=1

mkdir -p "$OUT" "$RES"

log() { printf '\n==> %s\n' "$*"; }

now_ms() { python3 -c 'import time; print(int(time.time() * 1000))'; }

sarif_summary() { # plik.sarif -> JSON {total, byRule}
	python3 - "$1" <<'EOF'
import json, sys
from collections import Counter
runs = json.load(open(sys.argv[1]))["runs"]
results = [r for run in runs for r in run.get("results", [])]
print(json.dumps({
    "total": len(results),
    "byRule": dict(Counter(r["ruleId"] for r in results)),
    "byLevel": dict(Counter(r.get("level", "?") for r in results)),
}))
EOF
}

r1cs_stats() { # plik.r1cs -> "wires constraints labels"
	npx snarkjs r1cs info "$1" 2>&1 |
		grep -oE '(Wires|Constraints|Labels): [0-9]+' | awk '{printf "%s ", $2}'
}

if [[ $ONLY_PICUS == 0 ]]; then
log "warianty z jawnym komponentem IsZero"
python3 analysis/make_explicit.py

log "rownowaznosc ukladow ograniczen"
for v in "${VERSIONS[@]}"; do
	circom "circuits/$v.circom" --r1cs --sym -l node_modules/circomlib -o "$OUT" >/dev/null
	mv "$OUT/$v.r1cs" "$OUT/${v}_orig.r1cs"
	mv "$OUT/$v.sym" "$OUT/${v}_orig.sym"
	circom "analysis/circuits/$v.circom" --r1cs -o "$OUT" >/dev/null
	a=$(r1cs_stats "$OUT/${v}_orig.r1cs")
	b=$(r1cs_stats "$OUT/$v.r1cs")
	echo "$v: oryginal [$a] wariant [$b]"
	if [[ "$a" != "$b" ]]; then
		echo "BLAD: wariant $v ma inny uklad ograniczen" >&2
		exit 1
	fi
done

log "Circomspect"
CS_VERSION=$(cargo install --list | awk '/^circomspect/ {print $2}' | tr -d 'v:')
for v in "${VERSIONS[@]}"; do
	for kind in orig explicit; do
		if [[ $kind == orig ]]; then
			src="circuits/$v.circom"; lib=(-L node_modules/circomlib)
		else
			src="analysis/circuits/$v.circom"; lib=()
		fi
		sarif="$OUT/$v.$kind.circomspect.sarif"
		start=$(now_ms)
		circomspect -l INFO ${lib[@]+"${lib[@]}"} -s "$sarif" "$src" >"$OUT/$v.$kind.circomspect.txt" 2>&1 || true
		elapsed=$(( $(now_ms) - start ))
		[[ -f "$sarif" ]] || echo '{"runs":[]}' >"$sarif"
		summary=$(sarif_summary "$sarif")
		echo "$v ($kind): $summary, ${elapsed} ms"
		python3 - "$RES/circomspect_${v}_${kind}.json" "$summary" "$elapsed" "$CS_VERSION" "$src" <<'EOF'
import json, sys
path, summary, elapsed, version, src = sys.argv[1:]
data = {"tool": "circomspect", "version": version, "level": "INFO",
        "source": src, "timeMs": int(elapsed), **json.loads(summary)}
json.dump(data, open(path, "w"), indent=2)
EOF
	done
done

fi # ONLY_PICUS

if [[ $RUN_PICUS == 1 ]]; then
	log "Picus ($PICUS_IMAGE, limit zapytania SMT ${PICUS_TIMEOUT_MS} ms)"
	for v in "${PICUS_VERSIONS[@]}"; do
		if [[ ! -f "$OUT/${v}_orig.r1cs" ]]; then
			circom "circuits/$v.circom" --r1cs --sym -l node_modules/circomlib -o "$OUT" >/dev/null
			mv "$OUT/$v.r1cs" "$OUT/${v}_orig.r1cs"; mv "$OUT/$v.sym" "$OUT/${v}_orig.sym"
		fi
		start=$(now_ms)
		docker run --rm --platform linux/amd64 -v "$PWD/$OUT":/work "$PICUS_IMAGE" \
			timeout "$PICUS_WALL_LIMIT_S" ./run-picus --timeout "$PICUS_TIMEOUT_MS" --solver cvc5 \
			--json "/work/$v.picus.json" "/work/${v}_orig.r1cs" \
			>"$OUT/$v.picus.txt" 2>&1 || true
		elapsed=$(( $(now_ms) - start ))
		verdict=$(grep -E 'properly constrained|underconstrained|Cannot determine' "$OUT/$v.picus.txt" | tail -1 || true)
		if [[ -z "$verdict" && $elapsed -ge $(( PICUS_WALL_LIMIT_S * 1000 )) ]]; then
			verdict="no verdict within ${PICUS_WALL_LIMIT_S} s (wall-clock limit)"
		fi
		echo "$v: ${verdict:-brak werdyktu} (${elapsed} ms)"
		python3 - "$RES/picus_${v}.json" "$verdict" "$elapsed" "$PICUS_TIMEOUT_MS" "$PICUS_IMAGE" <<'EOF'
import json, sys
path, verdict, elapsed, timeout, image = sys.argv[1:]
json.dump({"tool": "picus", "image": image, "solver": "cvc5",
           "smtTimeoutMs": int(timeout), "verdict": verdict,
           "wallTimeMs": int(elapsed),
           "note": "amd64 przez emulacje na Apple M1"}, open(path, "w"), indent=2)
EOF
	done
fi
