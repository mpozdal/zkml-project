import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect } from 'chai';
import hre, { network } from 'hardhat';
import { encodeFunctionData, hexToBytes, type Abi, type Hex } from 'viem';

// ===========================================================================
// Pkt 7: koszt weryfikacji w lancuchu dla Groth16, Plonk i fflonk (SnarkJS)
// dla tego samego obwodu (v3, sygnaly publiczne [y, applicant]).
//
// Kazdy weryfikator jest wywolywany bezposrednio transakcja (verifyProof),
// GAS_RUNS razy na swiezej sieci; wszystkie powtorzenia musza byc identyczne.
// Raportowane sa: gaz transakcji, koszt danych wywolania (4/16 gazu za bajt
// zerowy/niezerowy), koszt wykonania (gaz - 21 000 - dane) oraz koszt
// wdrozenia weryfikatora.
// ===========================================================================

const HERE = dirname(fileURLToPath(import.meta.url));
const ZK = resolve(HERE, '../../zero-knowledge');
const RUNS = Number(process.env.GAS_RUNS ?? 8);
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
	// Pkt 12: Groth16 na BLS12-381 (prekompilaty EIP-2537), weryfikator z bls12381/gen-verifier.mjs.
	bls12381: 'Groth16VerifierBLS12381V3',
};

/**
 * Argumenty verifyProof w formacie weryfikatora w Solidity. Dane wywolania sa
 * wyeksportowane wczesniej przez CLI snarkjs (zkey export soliditycalldata)
 * do proof-systems/calldata_*.txt; uzycie biblioteki snarkjs w tescie
 * zostawia otwarte watki robocze krzywej i blokuje zakonczenie procesu.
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
	// Plonk: uint256[24]; fflonk: bytes32[24] (z dopelnieniem do 32 bajtow).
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
	expect(new Set(values).size, `${label}: rozne wyniki ${values.join(', ')}`).to.equal(1);
	return values[0];
}

describe(`Pkt 7: Groth16 / Plonk / fflonk, obwod v3 (hardfork ${HARDFORK}, ${RUNS} powtorzen)`, function () {
	const report: Record<string, unknown> = {};

	for (const system of Object.keys(CONTRACTS) as System[]) {
		it(`${system}: wdrozenie i weryfikacja dowodu`, async function () {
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
					expect(ok, `${system} ${name}: weryfikator odrzucil poprawny dowod`).to.equal(true);

					// Kontrola negatywna: zmieniony adres wnioskodawcy (drugi sygnal publiczny) musi byc odrzucony.
					const pubIdx = args.length - 1;
					const wrongPub = [...(args[pubIdx] as bigint[])];
					wrongPub[1] += 1n;
					const tampered = [...args.slice(0, pubIdx), wrongPub];
					const bad = await publicClient.readContract({ address, abi, functionName: 'verifyProof', args: tampered });
					expect(bad, `${system} ${name}: weryfikator przyjal zmieniony sygnal publiczny`).to.equal(false);

					const data = encodeFunctionData({ abi, functionName: 'verifyProof', args });
					const hash = await sender.sendTransaction({ to: address, data });
					const receipt = await publicClient.waitForTransactionReceipt({ hash });
					expect(receipt.status).to.equal('success');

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
		const out = {
			hardfork: HARDFORK,
			runs: RUNS,
			identicalAcrossRuns: true,
			circuit: 'credit_classifier_v3 (490 R1CS constraints, 2 public signals)',
			snarkjs: '0.7.6',
			systems: report,
			note:
				'Bezposrednie wywolanie verifyProof jako transakcja. execution = gasUsed - 21000 - calldata ' +
				'(4/16 gazu za bajt zerowy/niezerowy). Weryfikatory BN254 wygenerowane przez snarkjs; ' +
				'bls12381: Groth16 na BLS12-381 (EIP-2537), weryfikator z zero-knowledge/bls12381/gen-verifier.mjs, ' +
				'klucze z lokalnej ceremonii 2^12 (bls12381/keys).',
		};
		writeFileSync(REPORT, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
		console.log(`\n${JSON.stringify(report, null, 2)}`);
	});
});
