import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect } from 'chai';
import { network } from 'hardhat';

// ===========================================================================
// Replay attack (scenarios IV and V against v1).
//
// A zk-SNARK proof is plain data and stays valid no matter who submits it.
// The cryptographic layer alone does not prevent reuse - protection has to
// come from the application layer, where the contract keeps a registry of
// used proof hashes.
//
// Scenario: the victim anchors their own positive credit decision (y = 1).
// The attacker reads the proof from the public chain and tries to submit it
// again from their own wallet to claim someone else's credit approval.
//
// The proof-hash check blocks an identical resubmission, but not a mauled
// copy of the proof (see maul() below): in v1/v2 the attacker obtains the
// victim's approval this way. v3 closes it by binding the proof to the
// sender (V3Scenarios.test.ts).
// ===========================================================================

const ARTIFACTS = resolve(
	dirname(fileURLToPath(import.meta.url)),
	'../../zero-knowledge/attack',
);

interface SnarkProof {
	pi_a: [string, string, string];
	pi_b: [[string, string], [string, string], [string, string]];
	pi_c: [string, string, string];
}

function load<T>(fileName: string): T {
	return JSON.parse(readFileSync(resolve(ARTIFACTS, fileName), 'utf8')) as T;
}

/** G2 coordinates must be swapped relative to the snarkjs serialisation. */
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

async function expectRevert(call: Promise<unknown>, reason: string): Promise<void> {
	let threw = false;
	try {
		await call;
	} catch (err: unknown) {
		threw = true;
		const msg = err instanceof Error ? err.message : String(err);
		expect(msg).to.include(reason, `wrong revert reason: ${msg}`);
		const summary = msg
			.split('\n')
			.map((line) => line.trim())
			.filter((line) => line.length > 0)
			.slice(0, 2)
			.join(' ');
		console.log(`\n      [REJECTED ON-CHAIN] ${summary}`);
	}
	expect(threw, `expected revert "${reason}", but the transaction succeeded`).to.equal(true);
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

async function deployWithRealVerifier() {
	const { viem } = await network.create();

	const [, victim, attacker] = await viem.getWalletClients();

	const verifier = await viem.deployContract('Groth16Verifier');
	const registry = await viem.deployContract('CreditRegistry', [verifier.address]);

	return { registry, victim, attacker };
}

describe('Replay attack', function () {
	const proof = toSolidityArgs(load<SnarkProof>('proof_victim.json'));
	const signals = load<string[]>('public_victim.json');
	const decision = [BigInt(signals[0])] as [bigint];

	it('the victim proof carries a positive decision', function () {
		expect(signals[0]).to.equal('1');
		console.log(`\n      victim proof -> decision y = ${signals[0]} (credit approval)`);
	});

	it('BASELINE: the victim anchors their own decision', async function () {
		const { registry, victim } = await deployWithRealVerifier();

		await registry.write.anchorCreditDecision(
			[1n, proof.a, proof.b, proof.c, decision],
			{ account: victim.account },
		);

		const [isApproved, , exists] = await registry.read.userApplications([
			victim.account.address,
			1n,
		]);
		expect(exists).to.equal(true);
		expect(isApproved).to.equal(true);
	});

	it('REPLAY: the attacker cannot submit a byte-identical captured proof', async function () {
		const { registry, victim, attacker } = await deployWithRealVerifier();

		await registry.write.anchorCreditDecision(
			[1n, proof.a, proof.b, proof.c, decision],
			{ account: victim.account },
		);

		// The attacker uses the identical proof from their own wallet.
		await expectRevert(
			registry.write.anchorCreditDecision(
				[1n, proof.a, proof.b, proof.c, decision],
				{ account: attacker.account },
			),
			'Proof already anchored.',
		);

		const [, , exists] = await registry.read.userApplications([
			attacker.account.address,
			1n,
		]);
		expect(exists, 'the attacker must not obtain a registry record').to.equal(false);
	});

	it('REPLAY: changing the application ID does not bypass the check', async function () {
		const { registry, victim, attacker } = await deployWithRealVerifier();

		await registry.write.anchorCreditDecision(
			[1n, proof.a, proof.b, proof.c, decision],
			{ account: victim.account },
		);

		// The proof hash does not cover applicationId, so a different ID maps
		// to the same entry in usedProofHashes.
		await expectRevert(
			registry.write.anchorCreditDecision(
				[999n, proof.a, proof.b, proof.c, decision],
				{ account: attacker.account },
			),
			'Proof already anchored.',
		);
	});

	it('LIMITATION: a mauled copy (-A, -B, C) of an anchored proof is accepted (closed in v3)', async function () {
		const { registry, victim, attacker } = await deployWithRealVerifier();

		await registry.write.anchorCreditDecision(
			[1n, proof.a, proof.b, proof.c, decision],
			{ account: victim.account },
		);

		// A different byte string, so a different proofHash, yet still a valid proof.
		const mauled = maul(proof);
		await registry.write.anchorCreditDecision(
			[1n, mauled.a, mauled.b, mauled.c, decision],
			{ account: attacker.account },
		);

		const [isApproved, , exists] = await registry.read.userApplications([
			attacker.account.address,
			1n,
		]);
		expect(exists).to.equal(true);
		expect(isApproved).to.equal(true);
		console.log(
			'\n      NOTE: the attacker anchors the victim\'s approval with a mauled proof - the proof-hash check is bypassed',
		);
	});

	it('LIMITATION: the proof is not bound to the applicant address (closed in v3)', async function () {
		const { registry, victim, attacker } = await deployWithRealVerifier();

		// The attacker sees the victim's transaction in the mempool and gets
		// ahead of it by submitting the same proof (front-running).
		await registry.write.anchorCreditDecision(
			[1n, proof.a, proof.b, proof.c, decision],
			{ account: attacker.account },
		);

		const [isApproved, , exists] = await registry.read.userApplications([
			attacker.account.address,
			1n,
		]);
		expect(exists).to.equal(true);
		expect(isApproved).to.equal(true);

		// The victim's byte-identical proof is now rejected. (The victim could
		// still anchor a mauled copy or a freshly generated proof, so they are
		// not locked out; the attack lets the attacker take the decision.)
		await expectRevert(
			registry.write.anchorCreditDecision(
				[1n, proof.a, proof.b, proof.c, decision],
				{ account: victim.account },
			),
			'Proof already anchored.',
		);

		console.log(
			'\n      NOTE: the first sender takes the decision - the proof is not bound to an address',
		);
	});

	it('the proof hash is permanently marked as used', async function () {
		const { registry, victim } = await deployWithRealVerifier();

		await registry.write.anchorCreditDecision(
			[1n, proof.a, proof.b, proof.c, decision],
			{ account: victim.account },
		);

		const [, , , proofHash] = await registry.read.userApplications([
			victim.account.address,
			1n,
		]);

		expect(await registry.read.usedProofHashes([proofHash])).to.equal(true);
		console.log(`\n      proofHash marked as used: ${proofHash}`);
	});
});
