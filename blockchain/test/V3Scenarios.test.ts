import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect } from 'chai';
import { network } from 'hardhat';
import * as snarkjs from 'snarkjs';

// ===========================================================================
// Scenarios I-V (Table IV of the paper) against circuit v3 and CreditRegistryV3.
//
// Circuit v3 = v2 (range checks in signed division) + the applicant address
// as a second public signal. Public signals: [y, applicant].
// All proofs are bound to Hardhat account #1 (the "victim").
//
// Artifacts: zero-knowledge/attack-v3 (scripts/rebuild.sh).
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

/**
 * Groth16 proofs are malleable: (-A, -B, C) satisfies the same pairing
 * equation, e(-A, -B) = e(A, B), so anyone can turn a valid proof into a
 * different valid proof without knowing the witness. A replay check keyed on
 * the proof bytes therefore only blocks byte-identical resubmissions.
 */
const BN254_P = 21888242871839275222246405745257275088696311157297823662689037894645226208583n;

function maul<T extends { a: [bigint, bigint]; b: [[bigint, bigint], [bigint, bigint]] }>(p: T): T {
	return {
		...p,
		a: [p.a[0], BN254_P - p.a[1]],
		b: [p.b[0], [BN254_P - p.b[1][0], BN254_P - p.b[1][1]]],
	};
}

async function expectRevert(call: Promise<unknown>, reason: string): Promise<void> {
	let threw = false;
	try {
		await call;
	} catch (err: unknown) {
		threw = true;
		const msg = err instanceof Error ? err.message : String(err);
		expect(msg).to.include(reason, `wrong revert reason: ${msg}`);
		console.log(`\n      [REJECTED ON-CHAIN] ${reason}`);
	}
	expect(threw, `expected revert "${reason}", but the transaction succeeded`).to.equal(true);
}

async function deployV3() {
	const { viem } = await network.create();
	const [, victim, attacker] = await viem.getWalletClients();

	const verifier = await viem.deployContract('Groth16VerifierV3');
	const registry = await viem.deployContract('CreditRegistryV3', [verifier.address]);

	return { registry, verifier, victim, attacker };
}

describe('v3: scenarios I-V with a sender-bound proof', function () {
	const honest = toSolidityArgs(load<SnarkProof>('proof_honest.json'));
	const honestSignals = toSignals(load<string[]>('public_honest.json'));

	const victimProof = toSolidityArgs(load<SnarkProof>('proof_victim.json'));
	const victimSignals = toSignals(load<string[]>('public_victim.json'));

	const tampered = toSolidityArgs(load<SnarkProof>('proof_tampered.json'));
	const tamperedSignals = toSignals(load<string[]>('public_tampered.json'));

	it('artifacts are bound to the victim address', async function () {
		const { victim } = await deployV3();
		const victimField = addressAsField(victim.account.address);

		expect(honestSignals).to.deep.equal([0n, victimField]);
		expect(victimSignals).to.deep.equal([1n, victimField]);
		expect(tamperedSignals).to.deep.equal([1n, victimField]);
	});

	it('BASELINE: the victim records an honest rejection', async function () {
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

	it('I. decision bit substitution is rejected', async function () {
		const { registry, victim } = await deployV3();

		await expectRevert(
			registry.write.anchorCreditDecision(
				[1n, honest.a, honest.b, honest.c, [1n, honestSignals[1]]],
				{ account: victim.account },
			),
			'Invalid ZK proof.',
		);
	});

	it('II. a proof from a circuit with a substituted weight is rejected', async function () {
		const { registry, victim } = await deployV3();

		await expectRevert(
			registry.write.anchorCreditDecision(
				[1n, tampered.a, tampered.b, tampered.c, tamperedSignals],
				{ account: victim.account },
			),
			'Invalid ZK proof.',
		);
	});

	it('III. a forged witness does not satisfy the v3 constraints', async function () {
		const input = JSON.parse(readFileSync(resolve(ARTIFACTS, 'input_honest.json'), 'utf8'));

		// The honest witness generator works for the same input...
		await snarkjs.wtns.calculate(input, HONEST_WASM, { type: 'mem' });

		// ...while the generator with a shifted quotient/remainder split (same
		// constraint system as v3) finds no satisfying assignment.
		const error = await witnessError(input, FORGED_WASM);
		expect(error, 'v3 accepted the forged witness').to.include('Assert Failed');
		console.log(`\n      [NO WITNESS] shift by k*SCALE: ${error.split('\n')[0]}`);
	});

	it('III. a witness with a "negative" remainder (p - k) does not satisfy the v3 constraints', async function () {
		// Vector with an honest score of -70 (y = 0). The remainder r - M*SCALE
		// wraps around modulo p; the 10-bit decomposition of absRem rejects it.
		const input = JSON.parse(readFileSync(resolve(ARTIFACTS, 'input_negrem.json'), 'utf8'));

		await snarkjs.wtns.calculate(input, HONEST_WASM, { type: 'mem' });

		const error = await witnessError(input, NEGREM_WASM);
		expect(error, 'v3 accepted the negative-remainder witness').to.include('Assert Failed');
		console.log(`\n      [NO WITNESS] negative remainder: ${error.split('\n')[0]}`);
	});

	it('IV. replay: the attacker cannot reuse the victim\'s anchored proof', async function () {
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

		// The victim cannot anchor the same proof a second time either.
		await expectRevert(
			registry.write.anchorCreditDecision(
				[2n, victimProof.a, victimProof.b, victimProof.c, victimSignals],
				{ account: victim.account },
			),
			'Proof already anchored.',
		);
	});

	it('IV. replay with a mauled proof (-A, -B, C) is rejected by the sender check', async function () {
		const { registry, verifier, victim, attacker } = await deployV3();

		await registry.write.anchorCreditDecision(
			[1n, victimProof.a, victimProof.b, victimProof.c, victimSignals],
			{ account: victim.account },
		);

		// The mauled proof is still valid for [y, victim] and has a fresh hash,
		// so it would pass usedProofHashes; only the sender binding stops it.
		const mauled = maul(victimProof);
		expect(
			await verifier.read.verifyProof([mauled.a, mauled.b, mauled.c, victimSignals]),
			'the mauled proof must still verify',
		).to.equal(true);
		await expectRevert(
			registry.write.anchorCreditDecision(
				[1n, mauled.a, mauled.b, mauled.c, victimSignals],
				{ account: attacker.account },
			),
			'Proof not bound to sender.',
		);

		// The same mauled proof from the victim is accepted under a new ID:
		// usedProofHashes is bypassed. This is not an attack - the applicant
		// can always generate a fresh proof for their own data - but it shows
		// that only the sender check, not the hash, blocks other accounts.
		await registry.write.anchorCreditDecision(
			[2n, mauled.a, mauled.b, mauled.c, victimSignals],
			{ account: victim.account },
		);
		const [, , exists] = await registry.read.userApplications([victim.account.address, 2n]);
		expect(exists).to.equal(true);
	});

	it('V. front-running: the attacker is rejected, the victim\'s record succeeds', async function () {
		const { registry, victim, attacker } = await deployV3();

		// a) the attacker submits the captured proof unchanged
		await expectRevert(
			registry.write.anchorCreditDecision(
				[1n, victimProof.a, victimProof.b, victimProof.c, victimSignals],
				{ account: attacker.account },
			),
			'Proof not bound to sender.',
		);

		// b) the attacker substitutes their own address as the public signal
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
		expect(attackerRecord, 'the attacker must not obtain a record').to.equal(false);

		// The victim records the decision after the attacker's attempts.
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
		console.log('\n      victim record: exists = true, isApproved = true');
	});
});
