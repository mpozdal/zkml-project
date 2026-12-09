pragma circom 2.0.6;

include "circuits/comparators.circom";
include "circuits/bitify.circom";

// ===========================================================================
// Classifier circuit, version 3: version 2 + binding the proof to the sender.
//
// In versions 1 and 2 the proof says nothing about who may submit it, so any
// mempool observer can front-run the applicant and anchor the decision under
// their own address. Version 3 adds the applicant address as a second public
// signal. CreditRegistryV3 compares it with msg.sender, and the Groth16
// verifier binds it to the proof through the IC term of the verification key.
//
// The applicant signal takes no part in the model computation, so it is tied
// in by the quadratic constraint applicantSq <== applicant * applicant.
// Without it the signal would appear in no constraint, the compiler's
// optimizer could drop it, and the proof would not commit to its value.
//
// Public signal order (snarkjs): [y, applicant].
// ===========================================================================

template CreditClassifierV3() {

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

component main {public [applicant]} = CreditClassifierV3();
