"""Fig. 3: gas per recorded decision vs. number of features.

Reads blockchain/gas-benchmark.json (Osaka, 8 identical runs) and writes a
vector PDF sized for one IEEE column. Grayscale plus a single accent color:
direct on-chain evaluation in gray (measured points + least-squares fit),
the zk-SNARK-verified variants in the accent (v3 solid, v1/v2 dashed).
Both sides record an approval, so the comparison uses the same decision.

Usage: figures/.venv/bin/python figures/plot_gas.py
"""

import json
from pathlib import Path

import matplotlib

matplotlib.use("pdf")
import matplotlib.pyplot as plt  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "blockchain" / "gas-benchmark.json"
OUT = ROOT / "figures" / "fig_gas.pdf"

GRAY = "#8a8a8a"     # direct evaluation (validated against the accent)
ACCENT = "#1f5fa8"   # zk-SNARK-verified variants
INK = "#222222"      # text
GRID = "#e6e6e6"

FEATURES = [4, 8, 16, 32, 64]

plt.rcParams.update({
    "font.family": "serif",
    "font.serif": ["Times New Roman", "Times", "STIXGeneral"],
    "mathtext.fontset": "stix",
    "font.size": 8,
    "axes.labelsize": 8,
    "xtick.labelsize": 7,
    "ytick.labelsize": 7,
    "axes.edgecolor": "#888888",
    "axes.linewidth": 0.6,
    "xtick.color": "#555555",
    "ytick.color": "#555555",
    "text.color": INK,
    "axes.labelcolor": INK,
    "pdf.fonttype": 42,  # embed TrueType, as IEEE PDF eXpress requires
})


def main() -> None:
    data = json.loads(DATA.read_text())
    m = data["measurements"]
    fit = data["plainCostModel"]
    a, b = fit["fixedCost"], fit["gasPerFeature"]

    direct = [m[f"bezposredni rachunek, n = {n}"] for n in FEATURES]
    zk_v1 = data["perVersion"]["v1"]["groth16"]["approve"]
    zk_v3 = data["perVersion"]["v3"]["groth16"]["approve"]
    n_v1 = (zk_v1 - a) / b
    n_v3 = (zk_v3 - a) / b

    x_max = 200
    k = 1e3  # plot in thousands of gas

    fig, ax = plt.subplots(figsize=(3.45, 2.3))

    # Least-squares fit, then the measured points on top (white ring).
    ax.plot([0, x_max], [a / k, (a + b * x_max) / k], color=GRAY, lw=1.2, zorder=2)
    ax.scatter(FEATURES, [g / k for g in direct], s=16, color=GRAY,
               edgecolor="white", linewidth=0.8, zorder=3)

    ax.axhline(zk_v3 / k, color=ACCENT, lw=1.2, zorder=2)
    ax.axhline(zk_v1 / k, color=ACCENT, lw=1.0, ls=(0, (4, 2)), zorder=2)

    # Break-even markers.
    for n_star in (n_v1, n_v3):
        ax.plot([n_star, n_star], [0, (a + b * n_star) / k], color="#b0b0b0",
                lw=0.6, ls=(0, (1, 1.5)), zorder=1)

    # Direct labels instead of a legend.
    ax.text(100, (a + b * 100) / k - 28,
            "direct evaluation\n$G(n) = " + f"{a:,}".replace(",", "{,}") + " + "
            + f"{b:,}".replace(",", "{,}") + "\\,n$",
            ha="left", va="top", fontsize=7, color=INK)
    ax.text(3, zk_v3 / k + 4, "zk-SNARK, v3 (sender-bound)", fontsize=7,
            color=INK, va="bottom")
    ax.text(3, zk_v1 / k - 4, "zk-SNARK, v1/v2", fontsize=7, color=INK, va="top")
    ax.text(n_v1 - 2, 8, f"$n^* \\approx {n_v1:.0f}$", fontsize=6.5, color="#555555",
            ha="right", va="bottom")
    ax.text(n_v3 + 2, 8, f"$n^* \\approx {n_v3:.0f}$", fontsize=6.5, color="#555555",
            ha="left", va="bottom")

    ax.set_xlim(0, x_max)
    ax.set_ylim(0, 400)
    ax.set_xlabel("Number of features $n$")
    ax.set_ylabel("Gas per recorded decision ($\\times 10^3$)")
    ax.grid(axis="y", color=GRID, lw=0.5)
    ax.set_axisbelow(True)
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)

    fig.tight_layout(pad=0.3)
    fig.savefig(OUT)
    fig.savefig(OUT.with_suffix(".png"), dpi=300)
    print(f"saved {OUT}")


if __name__ == "__main__":
    main()
