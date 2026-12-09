/**
 * Pkt 12: weryfikator Groth16 dla krzywej BLS12-381 na prekompilatach
 * EIP-2537 (Pectra: G1ADD 0x0b, G1MSM 0x0c, PAIRING_CHECK 0x0f).
 *
 * snarkjs nie generuje weryfikatora w Solidity dla BLS12-381, dlatego ten
 * skrypt tworzy go z klucza weryfikujacego (bls12381/vkey.json). Sprawdzane
 * jest rownanie
 *     e(A, B) * e(alpha, -beta) * e(vk_x, -gamma) * e(C, -delta) = 1,
 * gdzie vk_x = IC0 + sum(pub_i * IC_i). Negacje punktow G2 sa liczone tutaj,
 * wiec kontrakt nie wykonuje arytmetyki w Fp. Sprawdzenie przynaleznosci
 * punktow dowodu do podgrup wykonuje prekompilat parowania.
 *
 * Kodowanie EIP-2537: element Fp = 64 bajty (16 bajtow zerowych + 48 bajtow
 * big-endian), punkt G1 = x || y (128 B), punkt G2 = x.c0 || x.c1 || y.c0 ||
 * y.c1 (256 B), skalar = 32 bajty big-endian.
 *
 * Uzycie: node bls12381/gen-verifier.mjs   (z katalogu zero-knowledge)
 */

import { readFileSync, writeFileSync } from 'node:fs';

const P = 0x1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaabn;
const R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;

const fp = (v) => {
	const x = BigInt(v);
	if (x < 0n || x >= P) throw new Error('element poza Fp');
	return x.toString(16).padStart(128, '0'); // 64 bajty
};

function g1([x, y, z]) {
	if (BigInt(z) === 0n) return '0'.repeat(256); // punkt w nieskonczonosci
	if (BigInt(z) !== 1n) throw new Error('oczekiwano wspolrzednych afinicznych');
	return fp(x) + fp(y);
}

function g2([[x0, x1], [y0, y1], [z0, z1]]) {
	if (BigInt(z0) !== 1n || BigInt(z1) !== 0n) throw new Error('oczekiwano wspolrzednych afinicznych');
	return fp(x0) + fp(x1) + fp(y0) + fp(y1);
}

function negG2([[x0, x1], [y0, y1], z]) {
	const neg = (v) => ((P - BigInt(v)) % P).toString();
	return g2([[x0, x1], [neg(y0), neg(y1)], z]);
}

const vk = JSON.parse(readFileSync('bls12381/vkey.json', 'utf8'));
if (vk.curve !== 'bls12381' || vk.protocol !== 'groth16') throw new Error('zly klucz');
const n = vk.nPublic;

const constants = [
	`    bytes constant ALPHA = hex"${g1(vk.vk_alpha_1)}";`,
	`    bytes constant NEG_BETA = hex"${negG2(vk.vk_beta_2)}";`,
	`    bytes constant NEG_GAMMA = hex"${negG2(vk.vk_gamma_2)}";`,
	`    bytes constant NEG_DELTA = hex"${negG2(vk.vk_delta_2)}";`,
	...vk.IC.map((p, i) => `    bytes constant IC${i} = hex"${g1(p)}";`),
].join('\n');

const rangeChecks = Array.from({ length: n }, (_, i) => `pub[${i}] >= R`).join(' || ');
const msmInput = Array.from({ length: n }, (_, i) => `IC${i + 1}, pub[${i}]`).join(', ');

const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @dev Weryfikator Groth16 dla obwodu v3 na krzywej BLS12-381, oparty na
 *      prekompilatach EIP-2537 (dostepnych od Pectra). WYGENEROWANY przez
 *      zero-knowledge/bls12381/gen-verifier.mjs - nie edytowac recznie.
 *
 *      Sprawdza e(A,B) * e(alpha,-beta) * e(vk_x,-gamma) * e(C,-delta) = 1.
 *      Punkty dowodu sa podawane w kodowaniu EIP-2537 (G1: 128 B, G2: 256 B).
 */
contract Groth16VerifierBLS12381V3 {
    uint256 constant R = 0x${R.toString(16)};

    address constant G1ADD = address(0x0b);
    address constant G1MSM = address(0x0c);
    address constant PAIRING_CHECK = address(0x0f);

${constants}

    function verifyProof(
        bytes calldata a,
        bytes calldata b,
        bytes calldata c,
        uint256[${n}] calldata pub
    ) external view returns (bool) {
        if (a.length != 128 || b.length != 256 || c.length != 128) return false;
        if (${rangeChecks}) return false;

        // vk_x = IC0 + sum(pub_i * IC_i)
        (bool ok, bytes memory acc) = G1MSM.staticcall(abi.encodePacked(${msmInput}));
        if (!ok || acc.length != 128) return false;
        bytes memory vkx;
        (ok, vkx) = G1ADD.staticcall(abi.encodePacked(IC0, acc));
        if (!ok || vkx.length != 128) return false;

        // Wejscie parowania skladane w dwoch krokach (limit stosu przy 8 argumentach).
        bytes memory input = bytes.concat(a, b, ALPHA, NEG_BETA);
        input = bytes.concat(input, vkx, NEG_GAMMA, c, NEG_DELTA);
        bytes memory out;
        (ok, out) = PAIRING_CHECK.staticcall(input);
        return ok && out.length == 32 && abi.decode(out, (uint256)) == 1;
    }
}
`;

writeFileSync('../blockchain/contracts/verifiers/Groth16VerifierBLS12381V3.sol', source);
console.log('zapisano blockchain/contracts/verifiers/Groth16VerifierBLS12381V3.sol');

for (const name of ['honest', 'victim']) {
	const proof = JSON.parse(readFileSync(`bls12381/proof_${name}.json`, 'utf8'));
	const pub = JSON.parse(readFileSync(`bls12381/public_${name}.json`, 'utf8'));
	const calldata = {
		a: `0x${g1(proof.pi_a)}`,
		b: `0x${g2(proof.pi_b)}`,
		c: `0x${g1(proof.pi_c)}`,
		pub,
	};
	writeFileSync(`bls12381/calldata_${name}.json`, `${JSON.stringify(calldata, null, 2)}\n`);
	console.log(`zapisano bls12381/calldata_${name}.json`);
}
