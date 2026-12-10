import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect } from 'chai';
import hre, { network } from 'hardhat';
import { decodeFunctionResult, encodeFunctionData, hexToBytes, type Abi, type Hex } from 'viem';

// ===========================================================================
// Items 7 and 12: on-chain verification cost of Groth16, Plonk and fflonk
// (SnarkJS, BN254) and of Groth16 on BLS12-381, for the same circuit
// (v3, public signals [y, applicant]).
//
// Each verifier is called directly in a transaction (verifyProof), GAS_RUNS
// times on a fresh network; all repetitions must be identical. Reported:
// transaction gas, calldata cost (4/16 gas per zero/non-zero byte),
// execution cost (gas - 21,000 - calldata) and verifier deployment cost.
// ===========================================================================

const HERE = dirname(fileURLToPath(import.meta.url));
const ZK = resolve(HERE, '../../zero-knowledge');
const RUNS = Number(process.env.GAS_RUNS ?? 8);
const MEASURE_GAS_LIMIT = 3_000_000n;
const HARDFORK =
	(hre.config.networks.default as { hardfork?: string }).hardfork ?? 'unknown';
const REPORT = resolve(
	HERE,
	HARDFORK === 'osaka' ? '../proof-system-gas.json' : `../proof-system-gas-${HARDFORK}.json`,
);

type System = 'groth16' | 'plonk' | 'fflonk' | 'bls12381';

const CONTRACTS: Record<System, string> = {
	groth16: 'Groth16VerifierV3',
	plonk: 'PlonkVerifier',
	fflonk: 'FflonkVerifier',
	// Item 12: Groth16 on BLS12-381 (EIP-2537 precompiles), verifier from bls12381/gen-verifier.mjs.
	bls12381: 'Groth16VerifierBLS12381V3',
};

/**
 * verifyProof arguments in the Solidity verifier format. The calldata is
 * exported beforehand with the snarkjs CLI (zkey export soliditycalldata)
 * to proof-systems/calldata_*.txt; using the snarkjs library inside the test
 * leaves the curve worker threads open and keeps the process from exiting.
 */
function callArgs(system: System, name: 'honest' | 'victim'): unknown[] {
	if (system === 'bls12381') {
		const c = JSON.parse(
			readFileSync(resolve(ZK, `bls12381/calldata_${name}.json`), 'utf8'),
		) as { a: Hex; b: Hex; c: Hex; pub: string[] };
		return [c.a, c.b, c.c, c.pub.map(BigInt)];
	}
	const text = readFileSync(resolve(ZK, `proof-systems/calldata_${system}_${name}.txt`), 'utf8');
	const words = text.match(/0x[0-9a-fA-F]+/g) ?? [];
	const big = (v: string) => BigInt(v);
	if (system === 'groth16') {
		expect(words.length).to.equal(10);
		const w = words.map(big);
		return [
			[w[0], w[1]],
			[
				[w[2], w[3]],
				[w[4], w[5]],
			],
			[w[6], w[7]],
			[w[8], w[9]],
		];
	}
	expect(words.length).to.equal(26);
	const proof = words.slice(0, 24);
	const pub = words.slice(24).map(big);
	// Plonk: uint256[24]; fflonk: bytes32[24] (padded to 32 bytes).
	return system === 'plonk'
		? [proof.map(big), pub]
		: [proof.map((v) => `0x${v.slice(2).padStart(64, '0')}`), pub];
}

function calldataGas(data: Hex): number {
	let gas = 0;
	for (const byte of hexToBytes(data)) gas += byte === 0 ? 4 : 16;
	return gas;
}

const results: Record<string, Record<string, number[]>> = {};

function record(system: System, label: string, gas: number): void {
	((results[system] ??= {})[label] ??= []).push(gas);
}

function single(values: number[], label: string): number {
	expect(values.length, label).to.equal(RUNS);
	expect(new Set(values).size, `${label}: differing results ${values.join(', ')}`).to.equal(1);
	return values[0];
}

describe(`Items 7, 12: Groth16 / Plonk / fflonk / BLS12-381, circuit v3 (hardfork ${HARDFORK}, ${RUNS} runs)`, function () {
	// The versioned report is written only after a complete, successful run:
	// a partial run (--grep) or a failure must not overwrite it.
	let complete = true;
	afterEach(function () {
		if (this.currentTest?.state !== 'passed') complete = false;
	});

	const report: Record<string, unknown> = {};

	for (const system of Object.keys(CONTRACTS) as System[]) {
		it(`${system}: deployment and proof verification`, async function () {
			for (let run = 0; run < RUNS; run += 1) {
				const { viem } = await network.create();
				const publicClient = await viem.getPublicClient();
				const [, sender] = await viem.getWalletClients();

				const deployHash = await sender.deployContract({
					abi: (await hre.artifacts.readArtifact(CONTRACTS[system])).abi as Abi,
					bytecode: (await hre.artifacts.readArtifact(CONTRACTS[system])).bytecode as Hex,
				});
				const deployReceipt = await publicClient.waitForTransactionReceipt({ hash: deployHash });
				const address = deployReceipt.contractAddress!;
				record(system, 'deployment', Number(deployReceipt.gasUsed));

				const abi = (await hre.artifacts.readArtifact(CONTRACTS[system])).abi as Abi;
				for (const name of ['honest', 'victim'] as const) {
					const args = callArgs(system, name);

					const ok = await publicClient.readContract({ address, abi, functionName: 'verifyProof', args });
					expect(ok, `${system} ${name}: the verifier rejected a valid proof`).to.equal(true);

					// Negative check: a changed applicant address (second public signal) must be rejected.
					const pubIdx = args.length - 1;
					const wrongPub = [...(args[pubIdx] as bigint[])];
					wrongPub[1] += 1n;
					const tampered = [...args.slice(0, pubIdx), wrongPub];
					const bad = await publicClient.readContract({ address, abi, functionName: 'verifyProof', args: tampered });
					expect(bad, `${system} ${name}: the verifier accepted a changed public signal`).to.equal(false);

					// An explicit, generous gas limit is required: with the estimated
					// limit the 63/64 rule starves the verifier's staticcall to the
					// pairing precompile, and verifyProof returns false without
					// reverting, so a failed verification would be measured.
					const data = encodeFunctionData({ abi, functionName: 'verifyProof', args });
					const hash = await sender.sendTransaction({ to: address, data, gas: MEASURE_GAS_LIMIT });
					const receipt = await publicClient.waitForTransactionReceipt({ hash });
					expect(receipt.status).to.equal('success');
					// The measured transaction itself must return true: replay it at
					// the same gas limit against the pre-transaction state.
					const replay = await publicClient.call({
						to: address,
						data,
						gas: MEASURE_GAS_LIMIT,
						account: sender.account.address,
						blockNumber: receipt.blockNumber - 1n,
					});
					const measuredOk = decodeFunctionResult({ abi, functionName: 'verifyProof', data: replay.data as Hex });
					expect(measuredOk, `${system} ${name}: the measured transaction did not verify`).to.equal(true);

					const gas = Number(receipt.gasUsed);
					const cd = calldataGas(data);
					record(system, `tx ${name}`, gas);
					record(system, `calldata ${name}`, cd);
					record(system, `execution ${name}`, gas - 21_000 - cd);
					record(system, `calldataBytes ${name}`, hexToBytes(data).length);
				}
			}

			const summary: Record<string, number> = {};
			for (const [label, values] of Object.entries(results[system])) {
				summary[label] = single(values, `${system} ${label}`);
			}
			report[system] = summary;
		});
	}

	after(function () {
		const expectedTests = Object.keys(CONTRACTS).length;
		const ran = this.test?.parent?.tests.filter((t) => t.state !== undefined).length ?? 0;
		if (!complete || ran !== expectedTests) {
			console.log(`\n      report not written (${ran}/${expectedTests} tests ran, complete = ${complete})`);
			return;
		}
		const out = {
			hardfork: HARDFORK,
			runs: RUNS,
			identicalAcrossRuns: true,
			circuit: 'credit_classifier_v3 (490 R1CS constraints, 2 public signals)',
			snarkjs: '0.7.6',
			systems: report,
			note:
				'Direct verifyProof call as a transaction. execution = gasUsed - 21000 - calldata ' +
				'(4/16 gas per zero/non-zero byte). BN254 verifiers generated by snarkjs; ' +
				'bls12381: Groth16 on BLS12-381 (EIP-2537), verifier from zero-knowledge/bls12381/gen-verifier.mjs, ' +
				'keys from a local 2^12 ceremony (bls12381/keys).',
		};
		writeFileSync(REPORT, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
		console.log(`\n${JSON.stringify(report, null, 2)}`);
	});
});
