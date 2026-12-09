"""Tworzy warianty obwodow do analizy Circomspect.

Circomspect 0.9.0 pomija bez ostrzezenia szablony zawierajace anonimowe
komponenty (skladnia Circom 2.1: `IsZero()(x)`) i raportuje "No issues
found". Skrypt przepisuje jedyne takie wyrazenie w naszych obwodach na
jawny komponent. Uklad ograniczen pozostaje rownowazny (ta sama liczba
ograniczen, przewodow i etykiet; rozni sie kolejnosc przewodow) - sprawdza
to run-analyzers.sh.

Uzycie: python3 analysis/make_explicit.py  (z katalogu zero-knowledge)
"""

from pathlib import Path

VERSIONS = ["credit_classifier", "credit_classifier_v2", "credit_classifier_v3"]

ANONYMOUS = "        remIsZero[i] <== IsZero()(absRem[i]);"
EXPLICIT = (
    "        remZero[i] = IsZero();\n"
    "        remZero[i].in <== absRem[i];\n"
    "        remIsZero[i] <== remZero[i].out;"
)
DECLARATION_ANCHOR = "    signal score[5];\n"

HEADER = (
    "// WARIANT DO ANALIZY (wygenerowany przez analysis/make_explicit.py):\n"
    "// kopia circuits/{name}.circom z anonimowym komponentem IsZero()(...)\n"
    "// zapisanym jawnie. Nie edytowac recznie.\n"
)


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    out_dir = root / "analysis" / "circuits"
    out_dir.mkdir(parents=True, exist_ok=True)

    for name in VERSIONS:
        source = (root / "circuits" / f"{name}.circom").read_text()

        if source.count(ANONYMOUS) != 1 or DECLARATION_ANCHOR not in source:
            raise SystemExit(f"{name}: nieoczekiwana struktura obwodu")

        source = source.replace(ANONYMOUS, EXPLICIT)
        source = source.replace(
            DECLARATION_ANCHOR,
            DECLARATION_ANCHOR + "    component remZero[4];\n",
            1,
        )
        source = source.replace(
            'include "circuits/', 'include "../../node_modules/circomlib/circuits/'
        )

        (out_dir / f"{name}.circom").write_text(HEADER.format(name=name) + source)
        print(f"zapisano analysis/circuits/{name}.circom")


if __name__ == "__main__":
    main()
