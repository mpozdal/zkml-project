/**
 * Pkt 6: czas generowania dowodu Groth16 w Node.js dla jednego obwodu.
 * Uruchamiany osobno dla kazdego n (osobny proces => osobny pomiar pamieci
 * szczytowej). Mierzy ten sam kod co przegladarka: generator swiadka w
 * WebAssembly + snarkjs.
 *
 * Uzycie: node scaling/bench-node.mjs <n> [runs=20]   (z katalogu zero-knowledge)
 */

import { readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { cpus, totalmem, release, platform } from 'node:os';
import { performance } from 'node:perf_hooks';

import * as snarkjs from 'snarkjs';

const n = Number(process.argv[2]);
const RUNS = Number(process.argv[3] ?? 20);

const WASM = `scaling/build/credit_n${n}_js/credit_n${n}.wasm`;
const ZKEY = `scaling/keys/credit_n${n}_final.zkey`;
const VKEY = `scaling/keys/credit_n${n}_vkey.json`;
const input = JSON.parse(readFileSync(`scaling/inputs/input_n${n}.json`, 'utf8'));
const vKey = JSON.parse(readFileSync(VKEY, 'utf8'));

function stats(samples) {
	const sorted = [...samples].sort((a, b) => a - b);
	const mean = sorted.reduce((s, v) => s + v, 0) / sorted.length;
	const variance = sorted.reduce((s, v) => s + (v - mean) ** 2, 0) / (sorted.length - 1);
	const mid = Math.floor(sorted.length / 2);
	const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
	const r = (v) => Number(v.toFixed(1));
	return { median: r(median), std: r(Math.sqrt(variance)), mean: r(mean), min: r(sorted[0]), max: r(sorted.at(-1)) };
}

// Przebieg rozgrzewajacy: kompilacja WebAssembly i inicjalizacja krzywej.
const warmStart = performance.now();
await snarkjs.groth16.fullProve(input, WASM, ZKEY);
const warmupMs = performance.now() - warmStart;

const witnessMs = [];
const proveMs = [];
const totalMs = [];
const verifyMs = [];
let publicSignals;

for (let i = 0; i < RUNS; i += 1) {
	const wtns = { type: 'mem' };
	const t0 = performance.now();
	await snarkjs.wtns.calculate(input, WASM, wtns);
	const t1 = performance.now();
	const { proof, publicSignals: pub } = await snarkjs.groth16.prove(ZKEY, wtns);
	const t2 = performance.now();
	witnessMs.push(t1 - t0);
	proveMs.push(t2 - t1);
	totalMs.push(t2 - t0);
	publicSignals = pub;

	const v0 = performance.now();
	const ok = await snarkjs.groth16.verify(vKey, pub, proof);
	verifyMs.push(performance.now() - v0);
	if (!ok) throw new Error(`n = ${n}: dowod nie przeszedl weryfikacji`);
}

const constraints = JSON.parse(readFileSync(`scaling/build/credit_n${n}.info.json`, 'utf8'));

const report = {
	n,
	runs: RUNS,
	constraints,
	warmupMs: Number(warmupMs.toFixed(1)),
	witnessMs: stats(witnessMs),
	proveMs: stats(proveMs),
	totalMs: stats(totalMs),
	verifyLocalMs: stats(verifyMs),
	// maxRSS: szczytowa pamiec rezydentna procesu (bajty; Node podaje kB).
	peakRssBytes: process.resourceUsage().maxRSS * 1024,
	artifactSizesBytes: {
		wasm: statSync(WASM).size,
		zkey: statSync(ZKEY).size,
		verificationKey: statSync(VKEY).size,
	},
	publicSignals,
	environment: {
		runtime: `node ${process.version}`,
		snarkjs: JSON.parse(readFileSync('node_modules/snarkjs/package.json', 'utf8')).version,
		cpu: cpus()[0].model,
		cores: cpus().length,
		ramBytes: totalmem(),
		os: `${platform()} ${release()}`,
	},
};

mkdirSync('scaling/results', { recursive: true });
writeFileSync(`scaling/results/node_n${n}.json`, `${JSON.stringify(report, null, 2)}\n`);
console.log(
	`n=${n} constraints=${constraints.total} prove(total) median=${report.totalMs.median}±${report.totalMs.std} ms ` +
		`peakRSS=${(report.peakRssBytes / 2 ** 20).toFixed(0)} MiB zkey=${(report.artifactSizesBytes.zkey / 1024).toFixed(0)} KiB`,
);

// snarkjs pozostawia otwarte watki robocze krzywej.
process.exit(0);
