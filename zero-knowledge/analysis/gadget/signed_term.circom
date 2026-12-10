pragma circom 2.0.6;

// One score term of the classifier, isolated for Picus: q = floor(x * W / SCALE)
// for a signed 32-bit x and a constant weight W. The body is copied verbatim
// from the loop of circuits/credit_classifier*.circom (index [i] dropped).
// The rest of the circuit (bias + sum of the four q's, sign comparator) is
// deterministic in the q's, so the circuit is properly constrained iff this
// term is.
//
// VARIANT: 1 = v1 (no bounds), 2 = v2 before the fix (LessThan + 32-bit
// quotient), 3 = v2/v3 as committed (adds Num2Bits(10) on the remainder).

include "../../node_modules/circomlib/circuits/comparators.circom";
include "../../node_modules/circomlib/circuits/bitify.circom";

template SignedTerm(W, VARIANT) {
    signal input x;
    signal output q;

    var SCALE = 1000;
    var wNeg = W < 0 ? 1 : 0;

    component xBits = Num2Bits(32);
    xBits.in <== x;
    signal xSigned;
    xSigned <== x - xBits.out[31] * (1 << 32);

    signal products;
    signal prodNeg;
    signal negDoubleProd;
    signal absProd;
    signal absQuot;
    signal absRem;
    signal remIsZero;
    signal negQuot;
    signal posQuot;
    signal negBranch;

    products <== xSigned * W;
    prodNeg <== wNeg * (1 - xBits.out[31]) + (1 - wNeg) * xBits.out[31];

    negDoubleProd <== 2 * products;
    absProd <== products - prodNeg * negDoubleProd;

    absQuot <-- absProd \ SCALE;
    absRem  <-- absProd % SCALE;
    absProd === absQuot * SCALE + absRem;

    if (VARIANT >= 3) {
        component remBits = Num2Bits(10);
        remBits.in <== absRem;
    }
    if (VARIANT >= 2) {
        component remInRange = LessThan(16);
        remInRange.in[0] <== absRem;
        remInRange.in[1] <== SCALE;
        remInRange.out === 1;

        component quotBits = Num2Bits(32);
        quotBits.in <== absQuot;
    }

    component remZero = IsZero();
    remZero.in <== absRem;
    remIsZero <== remZero.out;
    negQuot <== 0 - absQuot - (1 - remIsZero);
    posQuot <== absQuot - prodNeg * absQuot;
    negBranch <== prodNeg * negQuot;
    q <== posQuot + negBranch;
}
