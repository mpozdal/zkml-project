pragma circom 2.0.6;

include "circuits/comparators.circom";
include "circuits/bitify.circom";

// ===========================================================================
// ARTEFAKT BADAWCZY: falszowanie swiadka przez "ujemna" reszte.
//
// Uklad ograniczen identyczny z obwodem credit_classifier_v3.circom; rozni sie tylko przypisaniami
// <--. Reszta absRem = r - M*SCALE jest w ciele rowna p - k. Sam komparator
// LessThan(16) jej nie odrzuca (suma wewnatrz komparatora zawija sie modulo
// p), co pozwalalo zwiekszyc iloraz o M <= ~64 w kazdym skladniku i odwrocic
// decyzje dla wnioskow z wynikiem bliskim zera. Wykryte jako ostrzezenie
// Circomspect ("Inputs to LessThan need to be constrained"). Po dodaniu
// Num2Bits(10) na absRem generacja swiadka konczy sie bledem.
//
// Wektor: x = (-100, -100, -100, -2900), uczciwy score = -70 (y = 0).
// ===========================================================================

template CreditClassifierV3NegRem() {
    var M[4] = [65, 64, 0, 0];

    signal input x[4];
    signal input applicant;   // adres wnioskodawcy jako liczba (uint160)
    signal output y;

    // --- POWIAZANIE Z NADAWCA: ograniczenie kwadratowe na applicant ---
    signal applicantSq;
    applicantSq <== applicant * applicant;
    // -------------------------------------------------------------------

    var w[4] = [-269, -242, -189, 360];
    var b = 906;
    var SCALE = 1000;

    component xBits[4];
    signal xSigned[4];

    for (var i = 0; i < 4; i++) {
        xBits[i] = Num2Bits(32);
        xBits[i].in <== x[i];

        xSigned[i] <== x[i] - xBits[i].out[31] * (1 << 32);
    }

    var wNeg[4] = [1, 1, 1, 0];
    signal products[4];
    signal prodNeg[4];
    signal negDoubleProd[4];
    signal absProd[4];
    signal absQuot[4];
    signal absRem[4];
    signal remIsZero[4];
    signal negQuot[4];
    signal posQuot[4];
    signal negBranch[4];
    signal quotients[4];
    signal score[5];

    component remBits[4];
    component remInRange[4];
    component quotBits[4];

    for (var i = 0; i < 4; i++) {
        products[i] <== xSigned[i] * w[i];
        prodNeg[i] <== wNeg[i] * (1 - xBits[i].out[31]) + (1 - wNeg[i]) * xBits[i].out[31];

        negDoubleProd[i] <== 2 * products[i];
        absProd[i] <== products[i] - prodNeg[i] * negDoubleProd[i];

        // Jedyna zmiana: iloraz zwiekszony o M[i], reszta "ujemna" (p - k).
        absQuot[i] <-- absProd[i] \ SCALE + M[i];
        absRem[i]  <-- absProd[i] % SCALE - M[i] * SCALE;
        absProd[i] === absQuot[i] * SCALE + absRem[i];

        // --- POPRAWKA: jednoznacznosc rozkladu na iloraz i reszte ---
        // LessThan zaklada wejscia ograniczone do n bitow. Bez tej
        // dekompozycji "ujemna" reszta (p - k) przechodzi porownanie.
        remBits[i] = Num2Bits(10);
        remBits[i].in <== absRem[i];
        remInRange[i] = LessThan(16);
        remInRange[i].in[0] <== absRem[i];
        remInRange[i].in[1] <== SCALE;
        remInRange[i].out === 1;

        quotBits[i] = Num2Bits(32);
        quotBits[i].in <== absQuot[i];
        // ------------------------------------------------------------

        remIsZero[i] <== IsZero()(absRem[i]);
        negQuot[i] <== 0 - absQuot[i] - (1 - remIsZero[i]);
        posQuot[i] <== absQuot[i] - prodNeg[i] * absQuot[i];
        negBranch[i] <== prodNeg[i] * negQuot[i];
        quotients[i] <== posQuot[i] + negBranch[i];
    }

    score[0] <== b;

    for (var i = 0; i < 4; i++) {
        score[i + 1] <== score[i] + quotients[i];
    }

    // |score| < 2^32 (wyprowadzenie w punkcie 3.2.3), wiec przesuniecie
    // o 2^43 z zapasem gwarantuje nieujemnosc argumentu komparatora.
    signal shiftedScore;
    shiftedScore <== score[4] + (1 << 43);

    component isPositive = GreaterEqThan(44);
    isPositive.in[0] <== shiftedScore;
    isPositive.in[1] <== (1 << 43);

    y <== isPositive.out;
}

component main {public [applicant]} = CreditClassifierV3NegRem();
