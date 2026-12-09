/**
 * Pkt 6: obwody o konstrukcji v2 (z poprawka zakresu reszty) dla rosnacej
 * liczby cech n, z syntetycznymi wagami. Konstrukcja jest przepisywana
 * wprost z circuits/credit_classifier_v2.circom - zmienia sie tylko liczba
 * cech, wagi i rozmiary tablic - wiec koszt na ceche odpowiada v2.
 *
 * Wagi: deterministyczne liczby calkowite z przedzialu [-400, 400] bez zera
 * (prosty generator LCG z ustalonym ziarnem). Ograniczenie |score| < 2^43
 * pozostaje spelnione: 150 * 2^31 * 400 / 1000 + 906 < 1.3e11 < 2^43.
 *
 * Uzycie: node scaling/gen-circuits.mjs   (z katalogu zero-knowledge)
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

export const FEATURE_COUNTS = [4, 8, 16, 32, 64, 150];

function lcg(seed) {
	let state = seed >>> 0;
	return () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state / 2 ** 32;
	};
}

export function syntheticWeights(n) {
	const rand = lcg(42 + n);
	return Array.from({ length: n }, () => {
		const magnitude = 1 + Math.floor(rand() * 400);
		return rand() < 0.5 ? -magnitude : magnitude;
	});
}

/** Deterministyczne wejscie (cechy w skali SCALE) jako elementy ciala. */
export function syntheticInput(n) {
	const rand = lcg(1000 + n);
	return {
		x: Array.from({ length: n }, () => {
			const value = Math.floor(rand() * 4001) - 2000;
			return String(value < 0 ? value + 2 ** 32 : value);
		}),
	};
}

function generate(n, template) {
	const w = syntheticWeights(n);
	const wNeg = w.map((v) => (v < 0 ? 1 : 0));

	let source = template
		.replace(/var w\[4\] = \[[^\]]*\];/, `var w[${n}] = [${w.join(', ')}];`)
		.replace(/var wNeg\[4\] = \[[^\]]*\];/, `var wNeg[${n}] = [${wNeg.join(', ')}];`)
		.replace(/score\[5\]/g, `score[${n + 1}]`)
		.replace(/score\[4\]/g, `score[${n}]`)
		.replace(/\[4\]/g, `[${n}]`)
		.replace(/i < 4;/g, `i < ${n};`)
		.replace(/CreditClassifierV2\(\)/g, `CreditClassifierN${n}()`);

	const header =
		`// WYGENEROWANE przez scaling/gen-circuits.mjs - nie edytowac recznie.\n` +
		`// Konstrukcja v2, n = ${n} cech, wagi syntetyczne.\n`;
	source = header + source.replace('include "circuits/', 'include "../../node_modules/circomlib/circuits/').replace('include "circuits/', 'include "../../node_modules/circomlib/circuits/');

	if (/\[4\]|i < 4;/.test(source.replace(/\/\/.*$/gm, '')) && n !== 4) {
		throw new Error(`n = ${n}: pozostala stala 4 w obwodzie`);
	}
	return source;
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const template = readFileSync('circuits/credit_classifier_v2.circom', 'utf8');
	mkdirSync('scaling/circuits', { recursive: true });
	mkdirSync('scaling/inputs', { recursive: true });
	for (const n of FEATURE_COUNTS) {
		writeFileSync(`scaling/circuits/credit_n${n}.circom`, generate(n, template));
		writeFileSync(`scaling/inputs/input_n${n}.json`, `${JSON.stringify(syntheticInput(n))}\n`);
		console.log(`n = ${n}: scaling/circuits/credit_n${n}.circom`);
	}
}
