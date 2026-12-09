import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect } from 'chai';
import hre, { network } from 'hardhat';

// ===========================================================================
// Pomiar kosztu gazu (hipoteza H2, scenariusze VI i VII artykulu).
//
// Dla kazdej wersji obwodu (v1, v2, v3) mierzone sa:
//   1. pelny zapis decyzji z PRAWDZIWYM weryfikatorem Groth16,
//   2. ten sam zapis z makieta weryfikatora (koszt samej warstwy rejestru);
//      roznica 1 - 2 to koszt weryfikacji dowodu,
// oraz zapis decyzji liczonej bezposrednio w lancuchu (PlainScoring) dla
// rosnacej liczby cech.
//
// Kazdy pomiar powtarzany jest GAS_RUNS razy (domyslnie 8), za kazdym razem
// na swiezej sieci; test wymaga, by wszystkie powtorzenia daly identyczny
// wynik. Dowody sa wczytywane z wersjonowanych plikow, bo koszt danych
// wywolania zalezy od bajtow dowodu.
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
	// Pkt 8: te same rejestry z upakowana struktura rekordu.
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

/** Wszystkie powtorzenia pomiaru, etykieta -> lista wartosci. */
const samples: Record<string, number[]> = {};

function record(label: string, gas: bigint): void {
	(samples[label] ??= []).push(Number(gas));
}

/** Jedna wartosc pomiaru; rzuca, jesli powtorzenia sie roznia. */
function value(label: string): number {
	const values = samples[label];
	expect(values, `brak pomiaru: ${label}`).to.not.equal(undefined);
	expect(values.length).to.equal(RUNS);
	expect(new Set(values).size, `${label}: rozne wyniki ${values.join(', ')}`).to.equal(1);
	return values[0];
}

async function anchorBoth(variant: Variant, useMock: boolean, label: string): Promise<void> {
	const { viem } = await network.create();
	const publicClient = await viem.getPublicClient();
	// Konto nr 1: z jego adresem sa zwiazane dowody v3.
	const [, applicant] = await viem.getWalletClients();

	const verifier = await viem.deployContract(useMock ? variant.mock : variant.verifier);
	const registry = await viem.deployContract(variant.registry, [verifier.address]);

	for (const [id, name, decision] of [
		[1n, 'honest', 'odmowa (y = 0)'],
		[2n, 'victim', 'zgoda (y = 1)'],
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

describe(`Pomiar gazu (hardfork ${HARDFORK}, ${RUNS} powtorzen)`, function () {
	for (const variant of VARIANTS) {
		it(`${variant.version}: zapis z weryfikatorem Groth16 i z makieta`, async function () {
			for (let run = 0; run < RUNS; run += 1) {
				await anchorBoth(variant, false, 'Groth16');
				await anchorBoth(variant, true, 'makieta');
			}
			for (const label of Object.keys(samples).filter((l) => l.startsWith(`${variant.version} `))) {
				value(label);
			}
		});
	}

	// Wariant bezposredni w dwoch ukladach rekordu: porownanie progu
	// oplacalnosci jest uczciwe tylko przy tym samym ukladzie po obu stronach.
	const PLAIN = [
		{ contract: 'PlainScoring', label: 'bezposredni rachunek' },
		{ contract: 'PlainScoringPacked', label: 'bezposredni rachunek (packed)' },
	];

	for (const plainVariant of PLAIN) {
		it(`${plainVariant.label} dla rosnacej liczby cech`, async function () {
			for (let run = 0; run < RUNS; run += 1) {
				const { viem } = await network.create();
				const publicClient = await viem.getPublicClient();
				const [, applicant] = await viem.getWalletClients();
				const plain = await viem.deployContract(plainVariant.contract);

				// Cechy o jednorodnym znaku i rzedzie wielkosci: koszt danych
				// wywolania rozroznia bajty zerowe i niezerowe.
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
		const measurements: Record<string, number> = {};
		for (const label of Object.keys(samples)) {
			measurements[label] = samples[label][0];
		}

		// Regresja liniowa (najmniejsze kwadraty) dla wariantu bezposredniego.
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
			const g0 = measurements[`${version} Groth16, odmowa (y = 0)`];
			const g1 = measurements[`${version} Groth16, zgoda (y = 1)`];
			const m0 = measurements[`${version} makieta, odmowa (y = 0)`];
			const m1 = measurements[`${version} makieta, zgoda (y = 1)`];
			// Wariant z dowodem porownywany z wariantem bezposrednim o tym samym ukladzie rekordu.
			const { slope, intercept } = version.endsWith('-packed') ? plainPackedFit : plainFit;
			perVersion[version] = {
				groth16: { deny: g0, approve: g1 },
				mock: { deny: m0, approve: m1 },
				verification: { deny: g0 - m0, approve: g1 - m1 },
				breakEvenFeatures: {
					deny: round1((g0 - intercept) / slope),
					approve: round1((g1 - intercept) / slope),
				},
			};
		}

		const packingSavings: Record<string, unknown> = {};
		for (const version of ['v1', 'v3']) {
			const saving: Record<string, number> = {};
			for (const kind of ['Groth16', 'makieta']) {
				for (const decision of ['odmowa (y = 0)', 'zgoda (y = 1)']) {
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
				'Pomiar w emulatorze Hardhat (EDR). Kazdy pomiar powtorzony na swiezej sieci; ' +
				'wszystkie powtorzenia identyczne. Koszt wariantu bezposredniego zawiera koszt ' +
				'danych wywolania rosnacy z liczba cech oraz skrot wejscia jako kotwice audytowa. ' +
				'Prog oplacalnosci liczony wzgledem wariantu bezposredniego o tym samym ukladzie rekordu.',
		};

		writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

		console.log(`\n      hardfork ${HARDFORK}, ${RUNS} powtorzen, wszystkie identyczne`);
		for (const [label, gas] of Object.entries(measurements)) {
			console.log(`      ${label.padEnd(44)} ${String(gas).padStart(9)}`);
		}
		console.log(`      bezposredni: ${Math.round(plainFit.intercept)} + ${Math.round(plainFit.slope)} * n`);
		console.log(
			`      bezposredni (packed): ${Math.round(plainPackedFit.intercept)} + ${Math.round(plainPackedFit.slope)} * n`,
		);
		console.log(`      oszczednosc z upakowania: ${JSON.stringify(packingSavings)}`);
		console.log(`      raport: ${REPORT}`);
	});
});
