# ZKML Credit Classifier

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.25071744.svg)](https://doi.org/10.5281/zenodo.25071744)

Master's thesis prototype: **Zero-Knowledge Machine Learning (ZKML)** for consumer credit scoring.

A logistic regression model assesses creditworthiness **without putting raw financial features on-chain**. The applicant computes the decision and a Groth16 proof in the browser; a smart contract on Ethereum Sepolia only verifies the proof and anchors the public outcome.

**Live demo:** [credit-protocol.netlify.app](https://credit-protocol.netlify.app)  
**Repository:** [github.com/mpozdal/zkml-project](https://github.com/mpozdal/zkml-project)

## What this project shows

| Goal | How |
| --- | --- |
| Private inputs | Features stay in the browser as Circom private witnesses `x[4]`; only public bit `y` (approve / deny) is revealed |
| Bound model | Weights, bias and `SCALE` are **circuit constants**, not witness inputs — changing the model requires a new verifier |
| On-chain anchor | `CreditRegistry` verifies Groth16, stores decision + `proofHash`; `CreditRegistryV3` also binds the proof to the sender |
| Measurable claims | Attack suite (H1), gas vs direct on-chain scoring (H2), replay resistance (H3), prover timing |

This is a research prototype on the public **German Credit** dataset (4 features). It does **not** attest that form values are true bank data, and StandardScaler runs in the client **outside** the circuit.

## Circuit versions

| Version | File | Constraints | What it adds |
| --- | --- | --- | --- |
| v1 | `circuits/credit_classifier.circom` | 233 | Original circuit (deployed on Sepolia). Signed floor division is **under-constrained**: a forged witness flips the decision. |
| v2 | `circuits/credit_classifier_v2.circom` | 489 | Remainder range check: 10-bit decomposition + `LessThan(16)`, and a 32-bit quotient bound. |
| v3 | `circuits/credit_classifier_v3.circom` | 490 | v2 + applicant address as a second public signal (bound by a quadratic constraint). `CreditRegistryV3` accepts a proof only from that address, which closes front-running. |

The web app and the Sepolia deployment still use v1 **with the weights before the scaler fix** (`web/public/model_config.json`, `.wasm`, `.zkey`). The committed `Verifier.sol` and keys are rebuilt for the new weights, so redeploying the contracts requires copying the new `model_config.json`, `credit_classifier.wasm` and `credit_classifier_0001.zkey` into `web/public` as well. v2/v3 are evaluated in the test suite.

## System architecture

```
ml-model/          Train logistic regression → model_config.json (scaler, quantized weights)
zero-knowledge/    Circom circuit + Groth16 keys + attack / prover benchmarks
blockchain/        Groth16Verifier + CreditRegistry (Sepolia) + Hardhat tests
web/               Angular SPA: preprocess → snarkjs.fullProve → MetaMask anchor
```

1. **`ml-model/`** (Python, scikit-learn) — German Credit, 4 features (`duration`, `credit_amount`, `installment_commitment`, `age`), fixed-point export (`SCALE = 1000`), optional `evaluate.py` report.
2. **`zero-knowledge/`** (Circom, SnarkJS) — hand-written circuit matching fixed-point inference; `credit_classifier.wasm` + proving key; hardened `credit_classifier_v2.circom`; attack artifacts under `attack/` and `attack-witness/`.
3. **`blockchain/`** (Solidity, Hardhat Ignition) — on-chain verifier + registry with `proofHash` / `usedProofHashes`; gas benchmark vs `PlainScoring`; attack tests.
4. **`web/`** (Angular, Tailwind, ethers.js, SnarkJS) — wallet, preprocessing, in-browser proving, Sepolia submit.

## End-to-end data flow

```
Form (raw features)
  → StandardScaler + trunc(z × 1000)          [client JS, model_config.json]
  → unsigned 32-bit (two's complement)       [for Circom Num2Bits(32)]
  → private inputs x[4]
  → Groth16 proof + public y ∈ {0,1}         [snarkjs in browser]
  → CreditRegistry.anchorCreditDecision()
  → on-chain: isApproved, timestamp, proofHash, applicationId
```

Raw features never appear as plain calldata. Model weights are not stored on-chain; they are compiled into the circuit / verifier key.

## What is stored on-chain

Per `(userAddress, applicationId)`:

| Field | Meaning |
| --- | --- |
| `isApproved` | Model decision from `publicSignals[0]` |
| `timestamp` | Block time |
| `proofHash` | `keccak256(abi.encode(proofA, proofB, proofC, publicSignals))` — audit link |
| `exists` | Application ID already used for this wallet |

`usedProofHashes` rejects a byte-identical resubmission of an anchored proof. It does **not** stop replay on its own: Groth16 proofs are malleable, and `(-A, -B, C)` is a different, equally valid proof with a different hash. In v3 the sender check stops other accounts from reusing a proof, but an applicant can anchor their own decision under several application IDs (as they could with a freshly generated proof); in v1/v2 a mauled copy is accepted from any account (`ReplayAttack.test.ts`). The full proof remains in transaction calldata.

## Security model (short)

- **Protected:** forging a decision that does not match the **deployed** circuit/weights (v2/v3); reading private `x` from the chain; reusing another applicant's proof (v3 only: the proof is bound to the sender).
- **Not protected by ZK alone:** lying about raw form values; swapping client preprocessing; deploying a **new** verifier+registry with different weights; linking wallet address ↔ credit decision.
- **Replay and front-running:** in v1/v2 an attacker can front-run a pending proof, or replay an anchored one after negating `A` and `B` (Groth16 malleability), and take the applicant's decision. v3 rejects both because the applicant address is a public signal checked against `msg.sender`.
- **v1 is under-constrained** (witness forgery); v2/v3 close it. Circomspect (on variants with the anonymous `IsZero()` written out; on the original files it reports nothing) warns about the `<--` assignments of `absQuot`/`absRem` in all three versions: the warning is a true positive only in v1, which manual triage and the forged proof establish. Before the 10-bit bound was added, it also flagged the unconstrained `LessThan` input in v2 (`analysis/results/circomspect_credit_classifier_v2_prefix_explicit.json`).

Attack experiments and hypothesis checks live in:

- `blockchain/test/WeightSubstitutionAttack.test.ts`
- `blockchain/test/WitnessForgeryAttack.test.ts`
- `blockchain/test/ReplayAttack.test.ts`
- `blockchain/test/V3Scenarios.test.ts` (scenarios I–V against v3)
- `blockchain/test/GasBenchmark.test.ts`
- `zero-knowledge/attack/`, `zero-knowledge/attack-witness/`

## Prerequisites

- Node.js 22+ (required by Hardhat 3)
- Python 3 (optional retraining / evaluation)
- MetaMask + Sepolia ETH
- Circom 2.x / SnarkJS toolchain (optional circuit rebuild)

## Setup

### 1. Train the model (optional — artifacts included)

```bash
cd ml-model
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python train.py
cp model_config.json ../web/public/model_config.json
```

After changing weights: update the Circom constants, rebuild keys/verifier, redeploy.

### 2. Build ZK artifacts

`web/public/` still holds the v1 artifacts built **before** the scaler fix, which match the contracts currently on Sepolia, not the committed `Verifier.sol`. Before redeploying (step 3), copy the new artifacts into `web/public/` (step 1's `cp model_config.json` and the two `cp` lines below); otherwise every proof from the app is rejected.

```bash
cd zero-knowledge
# compile circuit, run trusted setup / contribute, export Verifier.sol
cp build/credit_classifier_js/credit_classifier.wasm ../web/public/
cp keys/credit_classifier_0001.zkey ../web/public/
```

### 3. Deploy contracts (Sepolia)

```bash
cd blockchain
npm install
npx hardhat compile
npx hardhat ignition deploy ignition/modules/CreditZKMLModule.ts --network sepolia --reset
```

Set `NG_APP_REGISTRY_ADDRESS` in `web/.env` (see `web/.env.example`). Build injects it via `web/scripts/generate-environment.mjs`.

### 4. Run the frontend

```bash
cd web
npm install
npm start   # or: ng serve
```

Open http://localhost:4200/

### 5. Netlify

Root `netlify.toml` builds `web/`. Set `NG_APP_REGISTRY_ADDRESS` in the Netlify env UI.

## Tests & benchmarks

```bash
# Preprocessing parity with Python (exampleRaw → features, score, decision)
cd web && npm test

# Registry, replay, weight substitution, witness forgery, gas
cd blockchain && npx hardhat test

# Optional prover timing (Node)
cd zero-knowledge && node benchmark-prover.mjs
```

Manual UI check (`model_config.json` → `exampleRaw`): duration **18**, amount **3190**, installment **2**, age **24** → expected **approved**.

Published measurement snapshots: `blockchain/gas-benchmark.json`, `zero-knowledge/prover-benchmark.json`, `ml-model/evaluation_report.json`.

## Reproducing the paper results

All commands run from the repository root unless noted. Measurements were taken on an Apple M1 (16 GB RAM), macOS 27.2.1, Node.js 26.13.1.

| Result | Command | Output |
| --- | --- | --- |
| Model, metrics (accuracy, AUC ± std) | `cd ml-model && python train.py && python evaluate.py` | `model_config.json`, `evaluation_report.json` |
| Circuits v1–v3, keys, verifiers, attack artifacts (checks that forged witnesses fail on v2/v3) | `cd zero-knowledge && bash scripts/rebuild.sh` | `build/`, `keys/`, `attack*/`, `blockchain/contracts/Verifier*.sol` |
| Security scenarios I–V (v1, v2, v3) | `cd blockchain && npx hardhat test` | test log |
| Gas: Groth16 vs. mock vs. direct evaluation, v1–v3, packed record (8 runs, Osaka) | `cd blockchain && npx hardhat test test/GasBenchmark.test.ts` (`GAS_HARDFORK=prague` to compare) | `blockchain/gas-benchmark.json` |
| Gas: Groth16 vs. Plonk vs. fflonk (v3) | `cd zero-knowledge && bash scripts/proof-systems.sh`, then `cd blockchain && npx hardhat test test/ProofSystemGas.test.ts` | `blockchain/proof-system-gas.json` |
| Gas: Groth16 on BLS12-381 (EIP-2537) vs. BN254 (v3) | `cd zero-knowledge && bash bls12381/build.sh`, then `cd blockchain && npx hardhat test test/ProofSystemGas.test.ts` | `blockchain/proof-system-gas.json` (`bls12381`) |
| Circomspect / Picus | `cd zero-knowledge && bash analysis/run-analyzers.sh` | `zero-knowledge/analysis/results/` |
| Prover scaling, n = 4…150 (Node.js) | `cd zero-knowledge && bash scaling/run.sh` | `zero-knowledge/scaling/results/node_n*.json` |
| Prover scaling in a browser | `cd zero-knowledge && node scaling/browser/server.mjs`, open `http://127.0.0.1:8787/scaling/browser/` | `zero-knowledge/scaling/results/browser_*.json` |
| Fig. 3 (gas vs. number of features) | `python -m venv figures/.venv && figures/.venv/bin/pip install -r figures/requirements.txt && figures/.venv/bin/python figures/plot_gas.py` | `figures/fig_gas.pdf` |

Powers of Tau: v1–v3 use a local 2^12 ceremony (`keys/pot12_final.ptau`, not versioned). Plonk/fflonk and the scaling circuits use the PSE Perpetual Powers of Tau, round 80, 2^16 (URL in `zero-knowledge/scripts/proof-systems.sh`). Phase-2 contributions are random, so a rebuild produces new keys and proofs; constraint systems and public signals are deterministic, and the gas benchmark reads the versioned proofs.

## Project layout

```
zkml-credit-project/
├── ml-model/                 # train.py, evaluate.py, model_config.json
├── zero-knowledge/
│   ├── circuits/             # v1, v2, v3 and the tampered-weights variant
│   ├── keys/                 # Groth16 zkeys + verification keys (v1–v3)
│   ├── attack/               # v1: weight substitution, replay, front-running artifacts
│   ├── attack-v2/            # v2 proofs for the gas benchmark
│   ├── attack-v3/            # v3: scenario I–V artifacts (sender-bound proofs)
│   ├── attack-witness/       # witness forgery against v1/v2
│   ├── analysis/             # Circomspect / Picus scripts and results
│   ├── proof-systems/        # Plonk / fflonk proofs and calldata
│   ├── scaling/              # prover scaling: generator, Node + browser benchmarks
│   ├── scripts/              # rebuild.sh, proof-systems.sh
│   └── benchmark-prover.mjs
├── blockchain/
│   ├── contracts/            # CreditRegistry(V3), Groth16 verifiers v1–v3, Plonk/fflonk, benchmark variants, mocks
│   ├── test/                 # unit + attack + gas benchmarks
│   └── ignition/             # Sepolia deployment
├── figures/                  # plot_gas.py → fig_gas.pdf
├── web/                      # Angular app + public wasm/zkey/config
└── netlify.toml
```

## How to cite

The code is archived on Zenodo. Cite the version used for the paper's results:

> Pożdał, M. (2026). *zkml-project: zk-SNARK-verified private credit scoring on Ethereum* (Version v1.0.0) [Computer software]. Zenodo. https://doi.org/10.5281/zenodo.25071745

The concept DOI [10.5281/zenodo.25071744](https://doi.org/10.5281/zenodo.25071744) always resolves to the latest version. GitHub's "Cite this repository" button gives the same metadata from `CITATION.cff`.

## License / academic use

MIT (see `LICENSE`), except the Solidity verifiers generated by SnarkJS, which carry SnarkJS's GPL-3.0 header: `blockchain/contracts/Verifier.sol`, `VerifierV2.sol`, `VerifierV3.sol`, and `blockchain/contracts/verifiers/PlonkVerifierV3.sol`, `FflonkVerifierV3.sol`. The BLS12-381 verifier (`verifiers/Groth16VerifierBLS12381V3.sol`) is generated by this project's `zero-knowledge/bls12381/gen-verifier.mjs` and is MIT.

Built as a master's thesis demonstration of ZKML in finance and as the artifact of the accompanying paper. Use and cite accordingly; not a production credit-decision system.
