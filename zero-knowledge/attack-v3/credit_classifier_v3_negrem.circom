pragma circom 2.0.6;

include "circuits/comparators.circom";
include "circuits/bitify.circom";

// ===========================================================================
// RESEARCH ARTIFACT: witness forgery through a "negative" remainder.
//
// Same constraint system as credit_classifier_v3.circom; only the <-- assignments differ.
// The remainder absRem = r - M*SCALE equals p - k in the field. LessThan(16)
// alone does not reject it (the sum inside the comparator wraps around
// modulo p), which allowed each quotient to be raised by M <= ~64 and the
// decision to be flipped for applications scoring close to zero. Reported by
// Circomspect ("Inputs to LessThan need to be constrained"). With
// Num2Bits(10) on absRem, witness generation fails.
//
// Vector: x = (-100, -100, -100, -2900), honest score = -70 (y = 0).
// ===========================================================================

template CreditClassifierV3NegRem() {
    var M[4] = [65, 64, 0, 0];

    signal input x[4];
    signal input applicant;   // applicant address as a number (uint160)
    signal output y;

    // --- SENDER BINDING: quadratic constraint on applicant ---
    signal applicantSq;
    applicantSq <== applicant * applicant;
    // ---------------------------------------------------------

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

        // The only change: quotient raised by M[i], "negative" remainder (p - k).
        absQuot[i] <-- absProd[i] \ SCALE + M[i];
        absRem[i]  <-- absProd[i] % SCALE - M[i] * SCALE;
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

component main {public [applicant]} = CreditClassifierV3NegRem();
