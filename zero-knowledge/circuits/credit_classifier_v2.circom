pragma circom 2.0.6;

include "circuits/comparators.circom";
include "circuits/bitify.circom";

// ===========================================================================
// Classifier circuit, version 2: fixes the under-constrained quotient and
// remainder decomposition described in Section 5.1.4 of the thesis.
//
// In version 1 the equation
//     absProd === absQuot * SCALE + absRem
// was the only condition linking quotient and remainder. One equation in two
// unknowns admits the family (absQuot - k, absRem + k * SCALE), which let the
// prover shift the model score by any multiple of SCALE and flip the decision
// without changing the circuit or the verification key.
//
// The fix adds two constraints:
//   1. 0 <= absRem < SCALE  - a 10-bit decomposition (absRem < 1024) and a
//      LessThan(16) comparator (absRem < SCALE). The decomposition is needed:
//      LessThan assumes n-bit inputs, and without it a remainder equal to
//      p - k passes the comparison and lets the quotient be increased.
//      Together they make the remainder, and hence the quotient, unique.
//   2. absQuot fits in 32 bits - an extra safeguard against wrap-around in
//      the finite field.
// ===========================================================================

template CreditClassifierV2() {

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

    component remBits[4];
    component remInRange[4];
    component quotBits[4];

    for (var i = 0; i < 4; i++) {
        products[i] <== xSigned[i] * w[i];
        prodNeg[i] <== wNeg[i] * (1 - xBits[i].out[31]) + (1 - wNeg[i]) * xBits[i].out[31];

        negDoubleProd[i] <== 2 * products[i];
        absProd[i] <== products[i] - prodNeg[i] * negDoubleProd[i];

        absQuot[i] <-- absProd[i] \ SCALE;
        absRem[i]  <-- absProd[i] % SCALE;
        absProd[i] === absQuot[i] * SCALE + absRem[i];

        // --- FIX: unique decomposition into quotient and remainder ---
        // LessThan assumes n-bit inputs. Without this decomposition a
        // "negative" remainder (p - k) passes the comparison.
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

    // |score| < 2^32 (derived in Section 3.2.3 of the thesis), so a shift
    // by 2^43 keeps the comparator argument non-negative with ample margin.
    signal shiftedScore;
    shiftedScore <== score[4] + (1 << 43);

    component isPositive = GreaterEqThan(44);
    isPositive.in[0] <== shiftedScore;
    isPositive.in[1] <== (1 << 43);

    y <== isPositive.out;
}

component main = CreditClassifierV2();
