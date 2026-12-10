#!/usr/bin/env bash
# ===========================================================================
# Analysis of circuits v1, v2, v3 with Circomspect and Picus (item 2).
#
# Requires: circomspect (cargo install circomspect), circom, Docker with the
# veridise/picus:v1.0.3 image (amd64 only; emulated on Apple Silicon).
#
# Run: cd zero-knowledge && bash analysis/run-analyzers.sh [--no-picus | --only-picus]
# Results: analysis/results/*.json, raw outputs: analysis/out/ (not versioned)
# ===========================================================================
set -euo pipefail

cd "$(dirname "$0")/.."

VERSIONS=(credit_classifier credit_classifier_v2 credit_classifier_v3)
OUT=analysis/out
RES=analysis/results
PICUS_IMAGE=veridise/picus:v1.0.3
PICUS_TIMEOUT_MS=${PICUS_TIMEOUT_MS:-5000}
# Wall-clock limit for analysing one circuit (s); Picus may not terminate.
PICUS_WALL_LIMIT_S=${PICUS_WALL_LIMIT_S:-5400}
# Circuits for Picus (default: all), e.g. PICUS_VERSIONS="credit_classifier_v2".
read -r -a PICUS_VERSIONS <<<"${PICUS_VERSIONS:-${VERSIONS[*]}}"
ONLY_PICUS=0
RUN_PICUS=1
[[ "${1:-}" == "--no-picus" ]] && RUN_PICUS=0
[[ "${1:-}" == "--only-picus" ]] && ONLY_PICUS=1

mkdir -p "$OUT" "$RES"

log() { printf '\n==> %s\n' "$*"; }

now_ms() { python3 -c 'import time; print(int(time.time() * 1000))'; }

sarif_summary() { # file.sarif -> JSON {total, byRule}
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

r1cs_stats() { # file.r1cs -> "wires constraints labels"
	npx snarkjs r1cs info "$1" 2>&1 |
		grep -oE '(Wires|Constraints|Labels): [0-9]+' | awk '{printf "%s ", $2}'
}

if [[ $ONLY_PICUS == 0 ]]; then
log "variants with an explicit IsZero component"
python3 analysis/make_explicit.py

log "constraint system equivalence"
for v in "${VERSIONS[@]}"; do
	circom "circuits/$v.circom" --r1cs --sym -l node_modules/circomlib -o "$OUT" >/dev/null
	mv "$OUT/$v.r1cs" "$OUT/${v}_orig.r1cs"
	mv "$OUT/$v.sym" "$OUT/${v}_orig.sym"
	circom "analysis/circuits/$v.circom" --r1cs -o "$OUT" >/dev/null
	a=$(r1cs_stats "$OUT/${v}_orig.r1cs")
	b=$(r1cs_stats "$OUT/$v.r1cs")
	echo "$v: original [$a] variant [$b]"
	if [[ "$a" != "$b" ]]; then
		echo "ERROR: variant $v has a different constraint system" >&2
		exit 1
	fi
done

log "Circomspect: v2 before the 10-bit remainder bound (explicit variant only)"
v=credit_classifier_v2_prefix
sarif="$OUT/$v.explicit.circomspect.sarif"
rm -f "$sarif"
start=$(now_ms)
circomspect -l INFO -s "$sarif" "analysis/circuits/$v.circom" >"$OUT/$v.explicit.circomspect.txt" 2>&1 || true
elapsed=$(( $(now_ms) - start ))
if [[ ! -s "$sarif" ]]; then
	echo "ERROR: circomspect produced no SARIF for $v" >&2
	exit 1
fi
echo "$v (explicit): $(sarif_summary "$sarif"), ${elapsed} ms"
python3 analysis/prefix_result.py "$sarif" "$elapsed" \
	"$(cargo install --list | awk '/^circomspect/ {print $2}' | tr -d 'v:')" \
	"$RES/circomspect_${v}_explicit.json"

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
		# A stale SARIF from an earlier run must never be re-recorded.
		rm -f "$sarif"
		start=$(now_ms)
		# circomspect exits non-zero when it reports issues, so its status is
		# not an error signal; a missing SARIF is.
		circomspect -l INFO ${lib[@]+"${lib[@]}"} -s "$sarif" "$src" >"$OUT/$v.$kind.circomspect.txt" 2>&1 || true
		elapsed=$(( $(now_ms) - start ))
		if [[ ! -s "$sarif" ]]; then
			echo "ERROR: circomspect produced no SARIF for $src (see $OUT/$v.$kind.circomspect.txt)" >&2
			exit 1
		fi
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
	log "Picus ($PICUS_IMAGE, SMT query limit ${PICUS_TIMEOUT_MS} ms)"
	for v in "${PICUS_VERSIONS[@]}"; do
		if [[ ! -f "$OUT/${v}_orig.r1cs" ]]; then
			circom "circuits/$v.circom" --r1cs --sym -l node_modules/circomlib -o "$OUT" >/dev/null
			mv "$OUT/$v.r1cs" "$OUT/${v}_orig.r1cs"; mv "$OUT/$v.sym" "$OUT/${v}_orig.sym"
		fi
		start=$(now_ms)
		status=0
		docker run --rm --platform linux/amd64 -v "$PWD/$OUT":/work "$PICUS_IMAGE" \
			timeout "$PICUS_WALL_LIMIT_S" ./run-picus --timeout "$PICUS_TIMEOUT_MS" --solver cvc5 \
			--json "/work/$v.picus.json" "/work/${v}_orig.r1cs" \
			>"$OUT/$v.picus.txt" 2>&1 || status=$?
		elapsed=$(( $(now_ms) - start ))
		verdict=$(grep -E 'properly constrained|underconstrained|Cannot determine' "$OUT/$v.picus.txt" | tail -1 || true)
		if [[ -z "$verdict" ]]; then
			# timeout(1) exits 124 when the wall-clock limit is hit; anything
			# else without a verdict (Docker not running, image missing, crash)
			# must not overwrite a stored result.
			if [[ $status == 124 ]]; then
				verdict="no verdict within ${PICUS_WALL_LIMIT_S} s (wall-clock limit)"
			else
				echo "ERROR: Picus produced no verdict for $v (exit $status, see $OUT/$v.picus.txt)" >&2
				exit 1
			fi
		fi
		echo "$v: ${verdict:-no verdict} (${elapsed} ms)"
		python3 - "$RES/picus_${v}.json" "$verdict" "$elapsed" "$PICUS_TIMEOUT_MS" "$PICUS_IMAGE" <<'EOF'
import json, sys
path, verdict, elapsed, timeout, image = sys.argv[1:]
json.dump({"tool": "picus", "image": image, "solver": "cvc5",
           "smtTimeoutMs": int(timeout), "verdict": verdict,
           "wallTimeMs": int(elapsed),
           "note": "amd64 under emulation on Apple M1"}, open(path, "w"), indent=2)
EOF
	done
fi
