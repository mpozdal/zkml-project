"""Records the Circomspect result for the pre-fix v2 variant, warnings included.

Usage: python3 analysis/prefix_result.py <sarif> <elapsed_ms> <version> <out.json>
"""

import json
import sys
from collections import Counter

sarif_path, elapsed, version, out = sys.argv[1:]
sarif = json.load(open(sarif_path))
results = [r for run in sarif.get("runs", []) for r in run.get("results", [])]
warnings = [
    {
        "rule": r.get("ruleId"),
        "line": r["locations"][0]["physicalLocation"]["region"]["startLine"],
        "message": r["message"]["text"],
    }
    for r in results
    if r.get("level") == "warning"
]
json.dump(
    {
        "tool": "circomspect",
        "version": version,
        "level": "INFO",
        "source": "analysis/circuits/credit_classifier_v2_prefix.circom",
        "timeMs": int(elapsed),
        "total": len(results),
        "byRule": dict(Counter(r.get("ruleId") for r in results)),
        "byLevel": dict(Counter(r.get("level") for r in results)),
        "warnings": warnings,
    },
    open(out, "w"),
    indent=2,
)
