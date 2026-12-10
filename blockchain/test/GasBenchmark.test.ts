import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect } from 'chai';
import hre, { network } from 'hardhat';

// ===========================================================================
// Gas measurement (hypothesis H2, scenarios VI and VII of the paper).
//
// For each circuit version (v1, v2, v3) we measure:
//   1. the full decision record with the REAL Groth16 verifier,
//   2. the same record with a mock verifier (cost of the registry layer
//      alone); the difference 1 - 2 is the proof verification cost,
// and a decision computed directly on-chain (PlainScoring) for a growing
// number of features.
//
// Each measurement is repeated GAS_RUNS times (default 8), each time on a
// fresh network; the test requires all repetitions to be identical. Proofs
// are loaded from versioned files, because the calldata cost depends on the
// proof bytes.
// ===========================================================================

const HERE = dirname(fileURLToPath(import.meta.url));
const ZK = resolve(HERE, '../../zero-knowledge');

const RUNS = Number(process.env.GAS_RUNS ?? 8);
const FEATURE_COUNTS = [4, 8, 16, 32, 64];

const HARDFORK =
	(hre.config.networks.default as { hardfork?: string }).hardfork ?? 'unknown';

const REPORT = resolve(
	HERE,
	HARDFORK === 'osaka' ? '../gas-benchmark.json' : `../gas-benchmark-${HARDFORK}.json`,
);

interface SnarkProof {
	pi_a: [string, string, string];
	pi_b: [[string, string], [string, string], [string, string]];
	pi_c: [string, string, string];
}

interface Variant {
	version: string;
	verifier: string;
	mock: string;
	registry: string;
	artifacts: string;
}

const VARIANTS: Variant[] = [
	{ version: 'v1', verifier: 'Groth16Verifier', mock: 'MockVerifier', registry: 'CreditRegistry', artifacts: 'attack' },
	{ version: 'v2', verifier: 'Groth16VerifierV2', mock: 'MockVerifier', registry: 'CreditRegistry', artifacts: 'attack-v2' },
	{ version: 'v3', verifier: 'Groth16VerifierV3', mock: 'MockVerifierV3', registry: 'CreditRegistryV3', artifacts: 'attack-v3' },
	// Item 8: the same registries with the packed record layout.
	{ version: 'v1-packed', verifier: 'Groth16Verifier', mock: 'MockVerifier', registry: 'CreditRegistryPacked', artifacts: 'attack' },
	{ version: 'v3-packed', verifier: 'Groth16VerifierV3', mock: 'MockVerifierV3', registry: 'CreditRegistryV3Packed', artifacts: 'attack-v3' },
];

function load<T>(dir: string, fileName: string): T {
	return JSON.parse(readFileSync(resolve(ZK, dir, fileName), 'utf8')) as T;
}

function loadProof(dir: string, name: 'honest' | 'victim') {
	const proof = load<SnarkProof>(dir, `proof_${name}.json`);
	const signals = load<string[]>(dir, `public_${name}.json`).map(BigInt);
	return {
		a: [BigInt(proof.pi_a[0]), BigInt(proof.pi_a[1])] as [bigint, bigint],
		b: [
			[BigInt(proof.pi_b[0][1]), BigInt(proof.pi_b[0][0])],
			[BigInt(proof.pi_b[1][1]), BigInt(proof.pi_b[1][0])],
		] as [[bigint, bigint], [bigint, bigint]],
		c: [BigInt(proof.pi_c[0]), BigInt(proof.pi_c[1])] as [bigint, bigint],
		signals,
	};
}

/** All repetitions of each measurement, label -> list of values. */
const samples: Record<string, number[]> = {};

function record(label: string, gas: bigint): void {
	(samples[label] ??= []).push(Number(gas));
}

/** A single measured value; throws if the repetitions differ. */
function value(label: string): number {
	const values = samples[label];
	expect(values, `missing measurement: ${label}`).to.not.equal(undefined);
	expect(values.length).to.equal(RUNS);
	expect(new Set(values).size, `${label}: differing results ${values.join(', ')}`).to.equal(1);
	return values[0];
}

async function anchorBoth(variant: Variant, useMock: boolean, label: string): Promise<void> {
	const { viem } = await network.create();
	const publicClient = await viem.getPublicClient();
	// Account #1: the v3 proofs are bound to its address.
	const [, applicant] = await viem.getWalletClients();

	const verifier = await viem.deployContract(useMock ? variant.mock : variant.verifier);
	const registry = await viem.deployContract(variant.registry, [verifier.address]);

	for (const [id, name, decision] of [
		[1n, 'honest', 'deny (y = 0)'],
		[2n, 'victim', 'approve (y = 1)'],
	] as const) {
		const p = loadProof(variant.artifacts, name);
		const hash = await registry.write.anchorCreditDecision(
			[id, p.a, p.b, p.c, p.signals],
			{ account: applicant.account },
		);
		const receipt = await publicClient.waitForTransactionReceipt({ hash });
		expect(receipt.status).to.equal('success');
		record(`${variant.version} ${label}, ${decision}`, receipt.gasUsed);
	}
}

describe(`Gas measurement (hardfork ${HARDFORK}, ${RUNS} runs)`, function () {
	// The versioned report is written only after a complete, successful run:
	// a partial run (--grep) or a failure must not overwrite it.
	let complete = true;
	afterEach(function () {
		if (this.currentTest?.state !== 'passed') complete = false;
	});

	for (const variant of VARIANTS) {
		it(`${variant.version}: record with the Groth16 verifier and with the mock`, async function () {
			for (let run = 0; run < RUNS; run += 1) {
				await anchorBoth(variant, false, 'Groth16');
				await anchorBoth(variant, true, 'mock');
			}
			for (const label of Object.keys(samples).filter((l) => l.startsWith(`${variant.version} `))) {
				value(label);
			}
		});
	}

	// The direct variant in both record layouts: the break-even comparison is
	// fair only with the same layout on both sides.
	const PLAIN = [
		{ contract: 'PlainScoring', label: 'direct evaluation' },
		{ contract: 'PlainScoringPacked', label: 'direct evaluation (packed)' },
	];

	for (const plainVariant of PLAIN) {
		it(`${plainVariant.label} for a growing number of features`, async function () {
			for (let run = 0; run < RUNS; run += 1) {
				const { viem } = await network.create();
				const publicClient = await viem.getPublicClient();
				const [, applicant] = await viem.getWalletClients();
				const plain = await viem.deployContract(plainVariant.contract);

				// Features of uniform sign and magnitude: calldata cost
				// distinguishes zero and non-zero bytes.
				for (const n of FEATURE_COUNTS) {
					const features = Array.from({ length: n }, (_, i) => BigInt(-240 - (i % 16)));
					const hash = await plain.write.anchorPlainDecision([BigInt(n), features], {
						account: applicant.account,
					});
					const receipt = await publicClient.waitForTransactionReceipt({ hash });
					record(`${plainVariant.label}, n = ${n}`, receipt.gasUsed);
				}
			}
			for (const n of FEATURE_COUNTS) {
				value(`${plainVariant.label}, n = ${n}`);
			}
		});
	}

	after(function () {
		const expectedTests = VARIANTS.length + PLAIN.length;
		const ran = this.test?.parent?.tests.filter((t) => t.state !== undefined).length ?? 0;
		if (!complete || ran !== expectedTests) {
			console.log(`\n      report not written (${ran}/${expectedTests} tests ran, complete = ${complete})`);
			return;
		}
		const measurements: Record<string, number> = {};
		for (const label of Object.keys(samples)) {
			measurements[label] = samples[label][0];
		}

		// Linear least-squares fit for the direct variant.
		function fit(label: string) {
			const points = FEATURE_COUNTS.map((n) => ({ n, gas: measurements[`${label}, n = ${n}`] }));
			const k = points.length;
			const sumN = points.reduce((s, p) => s + p.n, 0);
			const sumG = points.reduce((s, p) => s + p.gas, 0);
			const sumNN = points.reduce((s, p) => s + p.n * p.n, 0);
			const sumNG = points.reduce((s, p) => s + p.n * p.gas, 0);
			const slope = (k * sumNG - sumN * sumG) / (k * sumNN - sumN * sumN);
			return { slope, intercept: (sumG - slope * sumN) / k };
		}
		const plainFit = fit(PLAIN[0].label);
		const plainPackedFit = fit(PLAIN[1].label);

		const round1 = (x: number) => Math.round(x * 10) / 10;

		const perVersion: Record<string, unknown> = {};
		for (const { version } of VARIANTS) {
			const g0 = measurements[`${version} Groth16, deny (y = 0)`];
			const g1 = measurements[`${version} Groth16, approve (y = 1)`];
			const m0 = measurements[`${version} mock, deny (y = 0)`];
			const m1 = measurements[`${version} mock, approve (y = 1)`];
			// The proof variant is compared with the direct variant of the same record layout.
			const { slope, intercept } = version.endsWith('-packed') ? plainPackedFit : plainFit;
			perVersion[version] = {
				groth16: { deny: g0, approve: g1 },
				mock: { deny: m0, approve: m1 },
				verification: { deny: g0 - m0, approve: g1 - m1 },
				// Only for approvals: the direct variant always records an approval
				// (PlainScoring's score is positive), so a deny figure would compare
				// different decisions.
				breakEvenFeatures: {
					approve: round1((g1 - intercept) / slope),
				},
			};
		}

		const packingSavings: Record<string, unknown> = {};
		for (const version of ['v1', 'v3']) {
			const saving: Record<string, number> = {};
			for (const kind of ['Groth16', 'mock']) {
				for (const decision of ['deny (y = 0)', 'approve (y = 1)']) {
					saving[`${kind}, ${decision}`] =
						measurements[`${version} ${kind}, ${decision}`] -
						measurements[`${version}-packed ${kind}, ${decision}`];
				}
			}
			packingSavings[version] = saving;
		}

		const report = {
			hardfork: HARDFORK,
			runs: RUNS,
			identicalAcrossRuns: true,
			solc: hre.config.solidity.profiles.default.compilers[0].version,
			perVersion,
			packingSavings,
			plainCostModel: {
				gasPerFeature: Math.round(plainFit.slope),
				fixedCost: Math.round(plainFit.intercept),
			},
			plainPackedCostModel: {
				gasPerFeature: Math.round(plainPackedFit.slope),
				fixedCost: Math.round(plainPackedFit.intercept),
			},
			measurements,
			samples,
			note:
				'Measured in the Hardhat emulator (EDR). Each measurement repeated on a fresh network; ' +
				'all repetitions identical. The direct variant includes calldata growing with the ' +
				'number of features and an input hash as the audit anchor. Break-even is computed ' +
				'against the direct variant with the same record layout.',
		};

		writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

		console.log(`\n      hardfork ${HARDFORK}, ${RUNS} runs, all identical`);
		for (const [label, gas] of Object.entries(measurements)) {
			console.log(`      ${label.padEnd(44)} ${String(gas).padStart(9)}`);
		}
		console.log(`      direct: ${Math.round(plainFit.intercept)} + ${Math.round(plainFit.slope)} * n`);
		console.log(
			`      direct (packed): ${Math.round(plainPackedFit.intercept)} + ${Math.round(plainPackedFit.slope)} * n`,
		);
		console.log(`      packing savings: ${JSON.stringify(packingSavings)}`);
		console.log(`      report: ${REPORT}`);
	});
});
