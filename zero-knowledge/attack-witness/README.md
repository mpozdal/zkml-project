# Scenario III: witness forgery without changing the circuit

This directory holds the evidence for scenario III (Sections 5.1.2 and 5.1.3
of the thesis): circuit `credit_classifier.circom` (v1) is under-constrained,
and the fix in v2/v3 closes the gap.

## The vulnerability

In signed division, the quotient and remainder are assigned with `<--` and
tied together by a single equation:

```
absProd[i] === absQuot[i] * SCALE + absRem[i];
```

One equation in two unknowns leaves one degree of freedom: for any `k`, the
pair `(absQuot - k, absRem + k * SCALE)` satisfies it as well. The condition
`0 <= absRem < SCALE`, which would make the decomposition unique, is missing.
The prover can therefore shift the model score by a multiple of `SCALE` and
flip the decision.

## Reproducing the attack

`credit_classifier_forged.circom` differs from the honest circuit **only** in
the bodies of the `<--` assignments. These assignments create no constraints,
so the resulting R1CS file is byte-for-byte identical and the original keys
remain valid.

```bash
# 1. Confirm the constraint systems are identical
circom attack-witness/credit_classifier_forged.circom --r1cs --wasm \
  -l node_modules/circomlib -o attack-witness
shasum -a 256 build/credit_classifier.r1cs \
  attack-witness/credit_classifier_forged.r1cs
# both hashes: 99eead237e90fb30da85fb4422e0fbdfc4c4418b8e1caba8fc1e8fdded6b62b7

# 2. Generate the forged witness and a proof with the ORIGINAL proving key
cd attack-witness
node credit_classifier_forged_js/generate_witness.js \
  credit_classifier_forged_js/credit_classifier_forged.wasm \
  ../attack/input.json forged.wtns
npx snarkjs groth16 prove ../keys/credit_classifier_0001.zkey forged.wtns \
  forged_proof.json forged_public.json

# 3. Verify with the ORIGINAL verification key
npx snarkjs groth16 verify ../keys/verification_key.json \
  forged_public.json forged_proof.json
# [INFO] snarkJS: OK!   -- with y = 1, while the honest witness gives y = 0
```

The on-chain effect is confirmed by `blockchain/test/WitnessForgeryAttack.test.ts`:
the real `Groth16Verifier` contract accepts the proof and `CreditRegistry`
records a credit approval that the model never issued.

## Verifying the fix

`circuits/credit_classifier_v2.circom` adds a range check on the remainder
(a 10-bit decomposition followed by `LessThan(16)`) and a 32-bit bound on the
quotient. The same attack against version 2 (`credit_classifier_v2_forged.circom`)
has no satisfying assignment:

```bash
cd attack-witness
node credit_classifier_v2_forged_js/generate_witness.js \
  credit_classifier_v2_forged_js/credit_classifier_v2_forged.wasm \
  ../attack/input.json forged_v2.wtns
# Error: Assert Failed. Error in template Num2Bits_1
```

The 10-bit decomposition is required: with `LessThan(16)` alone, a remainder
equal to `p - k` wraps around inside the comparator and passes
(`credit_classifier_v2_negrem.circom`, input `input_negrem.json`). Circomspect
reports this as "Inputs to LessThan need to be constrained".

The honest witness still gives `y = 0` under version 2. Cost of the fix: from
233 to 489 constraints (v3: 490), still within a 2^12 setup.

## Deploying the fix

The fix requires recompilation, a new phase-2 key setup, a new Solidity
verifier and redeployment of both contracts, because the verifier address in
`CreditRegistry` is immutable.
