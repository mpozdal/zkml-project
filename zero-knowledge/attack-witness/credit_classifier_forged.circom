pragma circom 2.0.6;

include "circuits/comparators.circom";
include "circuits/bitify.circom";

// ===========================================================================
// Circuit with a constraint system IDENTICAL to credit_classifier.circom.
//
// It differs only in how the witness is computed: the unconstrained
// assignments (<--) for quotient and remainder are shifted by the constant
// FORGE. Since <-- assignments create no constraints, the resulting R1CS file
// is bit-for-bit the same as for the honest circuit, so the same proving key
// and the same verification key remain valid.
//
// The equation absProd === absQuot * SCALE + absRem still holds, because the
// pair (absQuot - FORGE, absRem + FORGE * SCALE) satisfies it. What is missing
// is the constraint 0 <= absRem < SCALE that would make the decomposition
// into quotient and remainder unique (Section 5.1.4 of the thesis).
// ===========================================================================

template CreditClassifierForged(FORGE) {

    signal input x[4];
    signal output y;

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

    for (var i = 0; i < 4; i++) {
        products[i] <== xSigned[i] * w[i];
        prodNeg[i] <== wNeg[i] * (1 - xBits[i].out[31]) + (1 - wNeg[i]) * xBits[i].out[31];

        negDoubleProd[i] <== 2 * products[i];
        absProd[i] <== products[i] - prodNeg[i] * negDoubleProd[i];

        // The only change from the honest circuit: the shifted decomposition.
        if (i == 0) {
            absQuot[i] <-- absProd[i] \ SCALE - FORGE;
            absRem[i]  <-- absProd[i] % SCALE + FORGE * SCALE;
        } else {
            absQuot[i] <-- absProd[i] \ SCALE;
            absRem[i]  <-- absProd[i] % SCALE;
        }
        absProd[i] === absQuot[i] * SCALE + absRem[i];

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

    signal shiftedScore;
    shiftedScore <== score[4] + (1 << 43);

    component isPositive = GreaterEqThan(44);
    isPositive.in[0] <== shiftedScore;
    isPositive.in[1] <== (1 << 43);

    y <== isPositive.out;
}

component main = CreditClassifierForged(1000);
