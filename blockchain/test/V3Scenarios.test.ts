import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect } from 'chai';
import { network } from 'hardhat';
import * as snarkjs from 'snarkjs';

// ===========================================================================
// Scenariusze I-V (Tabela IV artykulu) wobec obwodu v3 i CreditRegistryV3.
//
// Obwod v3 = v2 (ograniczenia zakresu w dzieleniu ze znakiem) + adres
// wnioskodawcy jako drugi sygnal publiczny. Sygnaly publiczne: [y, applicant].
// Wszystkie dowody sa zwiazane z kontem nr 1 Hardhat ("ofiara").
//
// Artefakty: zero-knowledge/attack-v3 (scripts/rebuild.sh).
// ===========================================================================

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../zero-knowledge');
const ARTIFACTS = resolve(ROOT, 'attack-v3');

const HONEST_WASM = resolve(ROOT, 'build/v3/credit_classifier_v3_js/credit_classifier_v3.wasm');
const FORGED_WASM = resolve(
	ARTIFACTS,
	'credit_classifier_v3_forged_js/credit_classifier_v3_forged.wasm',
);
const NEGREM_WASM = resolve(
	ARTIFACTS,
	'credit_classifier_v3_negrem_js/credit_classifier_v3_negrem.wasm',
);

async function witnessError(input: unknown, wasm: string): Promise<string> {
	try {
		await snarkjs.wtns.calculate(input, wasm, { type: 'mem' });
	} catch (err: unknown) {
		return err instanceof Error ? err.message : String(err);
	}
	return '';
}

interface SnarkProof {
	pi_a: [string, string, string];
	pi_b: [[string, string], [string, string], [string, string]];
	pi_c: [string, string, string];
}

type Signals = [bigint, bigint];

function load<T>(fileName: string): T {
	return JSON.parse(readFileSync(resolve(ARTIFACTS, fileName), 'utf8')) as T;
}

function toSolidityArgs(proof: SnarkProof) {
	return {
		a: [BigInt(proof.pi_a[0]), BigInt(proof.pi_a[1])] as [bigint, bigint],
		b: [
			[BigInt(proof.pi_b[0][1]), BigInt(proof.pi_b[0][0])],
			[BigInt(proof.pi_b[1][1]), BigInt(proof.pi_b[1][0])],
		] as [[bigint, bigint], [bigint, bigint]],
		c: [BigInt(proof.pi_c[0]), BigInt(proof.pi_c[1])] as [bigint, bigint],
	};
}

function toSignals(raw: string[]): Signals {
	return [BigInt(raw[0]), BigInt(raw[1])];
}

function addressAsField(address: string): bigint {
	return BigInt(address);
}

async function expectRevert(call: Promise<unknown>, reason: string): Promise<void> {
	let threw = false;
	try {
		await call;
	} catch (err: unknown) {
		threw = true;
		const msg = err instanceof Error ? err.message : String(err);
		expect(msg).to.include(reason, `niepoprawny powod revertu: ${msg}`);
		console.log(`\n      [ODRZUCONO PRZEZ LANCUCH] ${reason}`);
	}
	expect(threw, `oczekiwano revertu "${reason}", transakcja przeszla`).to.equal(true);
}

async function deployV3() {
	const { viem } = await network.create();
	const [, victim, attacker] = await viem.getWalletClients();

	const verifier = await viem.deployContract('Groth16VerifierV3');
	const registry = await viem.deployContract('CreditRegistryV3', [verifier.address]);

	return { registry, verifier, victim, attacker };
}

describe('v3: scenariusze I-V z dowodem powiazanym z nadawca', function () {
	const honest = toSolidityArgs(load<SnarkProof>('proof_honest.json'));
	const honestSignals = toSignals(load<string[]>('public_honest.json'));

	const victimProof = toSolidityArgs(load<SnarkProof>('proof_victim.json'));
	const victimSignals = toSignals(load<string[]>('public_victim.json'));

	const tampered = toSolidityArgs(load<SnarkProof>('proof_tampered.json'));
	const tamperedSignals = toSignals(load<string[]>('public_tampered.json'));

	it('artefakty sa zwiazane z adresem ofiary', async function () {
		const { victim } = await deployV3();
		const victimField = addressAsField(victim.account.address);

		expect(honestSignals).to.deep.equal([0n, victimField]);
		expect(victimSignals).to.deep.equal([1n, victimField]);
		expect(tamperedSignals).to.deep.equal([1n, victimField]);
	});

	it('BASELINE: ofiara zapisuje uczciwa odmowe', async function () {
		const { registry, victim } = await deployV3();

		await registry.write.anchorCreditDecision(
			[1n, honest.a, honest.b, honest.c, honestSignals],
			{ account: victim.account },
		);

		const [isApproved, , exists] = await registry.read.userApplications([
			victim.account.address,
			1n,
		]);
		expect(exists).to.equal(true);
		expect(isApproved).to.equal(false);
	});

	it('I. podmiana bitu decyzji zostaje odrzucona', async function () {
		const { registry, victim } = await deployV3();

		await expectRevert(
			registry.write.anchorCreditDecision(
				[1n, honest.a, honest.b, honest.c, [1n, honestSignals[1]]],
				{ account: victim.account },
			),
			'Invalid ZK proof.',
		);
	});

	it('II. dowod z obwodu z podmieniona waga zostaje odrzucony', async function () {
		const { registry, victim } = await deployV3();

		await expectRevert(
			registry.write.anchorCreditDecision(
				[1n, tampered.a, tampered.b, tampered.c, tamperedSignals],
				{ account: victim.account },
			),
			'Invalid ZK proof.',
		);
	});

	it('III. sfalszowany swiadek nie spelnia ograniczen v3', async function () {
		const input = JSON.parse(readFileSync(resolve(ARTIFACTS, 'input_honest.json'), 'utf8'));

		// Uczciwy generator swiadka dziala dla tego samego wejscia...
		await snarkjs.wtns.calculate(input, HONEST_WASM, { type: 'mem' });

		// ...a generator z przesunietym rozkladem na iloraz i reszte (uklad
		// ograniczen identyczny z v3) nie znajduje spelniajacego przypisania.
		const error = await witnessError(input, FORGED_WASM);
		expect(error, 'v3 przyjal sfalszowanego swiadka').to.include('Assert Failed');
		console.log(`\n      [BRAK SWIADKA] przesuniecie o k*SCALE: ${error.split('\n')[0]}`);
	});

	it('III. swiadek z "ujemna" reszta (p - k) nie spelnia ograniczen v3', async function () {
		// Wektor z uczciwym score = -70 (y = 0). Reszta r - M*SCALE zawija sie
		// modulo p; odrzuca ja 10-bitowa dekompozycja absRem.
		const input = JSON.parse(readFileSync(resolve(ARTIFACTS, 'input_negrem.json'), 'utf8'));

		await snarkjs.wtns.calculate(input, HONEST_WASM, { type: 'mem' });

		const error = await witnessError(input, NEGREM_WASM);
		expect(error, 'v3 przyjal swiadka z ujemna reszta').to.include('Assert Failed');
		console.log(`\n      [BRAK SWIADKA] ujemna reszta: ${error.split('\n')[0]}`);
	});

	it('IV. replay: napastnik nie moze uzyc zapisanego dowodu ofiary', async function () {
		const { registry, victim, attacker } = await deployV3();

		await registry.write.anchorCreditDecision(
			[1n, victimProof.a, victimProof.b, victimProof.c, victimSignals],
			{ account: victim.account },
		);

		await expectRevert(
			registry.write.anchorCreditDecision(
				[1n, victimProof.a, victimProof.b, victimProof.c, victimSignals],
				{ account: attacker.account },
			),
			'Proof not bound to sender.',
		);

		// Ofiara takze nie moze zapisac tego samego dowodu drugi raz.
		await expectRevert(
			registry.write.anchorCreditDecision(
				[2n, victimProof.a, victimProof.b, victimProof.c, victimSignals],
				{ account: victim.account },
			),
			'Proof already anchored.',
		);
	});

	it('V. front-running: napastnik zostaje odrzucony, zapis ofiary sie udaje', async function () {
		const { registry, victim, attacker } = await deployV3();

		// a) napastnik wysyla przechwycony dowod bez zmian
		await expectRevert(
			registry.write.anchorCreditDecision(
				[1n, victimProof.a, victimProof.b, victimProof.c, victimSignals],
				{ account: attacker.account },
			),
			'Proof not bound to sender.',
		);

		// b) napastnik podstawia wlasny adres jako sygnal publiczny
		await expectRevert(
			registry.write.anchorCreditDecision(
				[
					1n,
					victimProof.a,
					victimProof.b,
					victimProof.c,
					[victimSignals[0], addressAsField(attacker.account.address)],
				],
				{ account: attacker.account },
			),
			'Invalid ZK proof.',
		);

		const [, , attackerRecord] = await registry.read.userApplications([
			attacker.account.address,
			1n,
		]);
		expect(attackerRecord, 'napastnik nie moze uzyskac wpisu').to.equal(false);

		// Ofiara zapisuje decyzje po probach napastnika.
		await registry.write.anchorCreditDecision(
			[1n, victimProof.a, victimProof.b, victimProof.c, victimSignals],
			{ account: victim.account },
		);

		const [isApproved, , exists] = await registry.read.userApplications([
			victim.account.address,
			1n,
		]);
		expect(exists).to.equal(true);
		expect(isApproved).to.equal(true);
		console.log('\n      zapis ofiary: exists = true, isApproved = true');
	});
});
