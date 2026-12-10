/**
 * Local server for the browser measurement (item 6). It serves only the files
 * the page needs (scaling/, snarkjs) and accepts the result at POST /results,
 * saving it to scaling/results/browser_<browser>_<date>.json.
 * It listens on 127.0.0.1 only.
 *
 * Usage: node scaling/browser/server.mjs   (from the zero-knowledge directory)
 *        then open http://127.0.0.1:8787/scaling/browser/
 */

import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { extname, normalize, resolve, sep } from 'node:path';

const ROOT = resolve('.');
const PORT = 8787;
const ALLOWED = ['scaling', 'node_modules/snarkjs/build'];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };

function browserName(userAgent) {
	if (/Edg\//.test(userAgent)) return 'edge';
	if (/Chrome\//.test(userAgent)) return 'chrome';
	if (/Firefox\//.test(userAgent)) return 'firefox';
	if (/Safari\//.test(userAgent)) return 'safari';
	return 'browser';
}

const ORIGIN = `http://127.0.0.1:${PORT}`;
const LOCAL_ORIGINS = [ORIGIN, `http://localhost:${PORT}`, `http://[::1]:${PORT}`];
const MAX_BODY = 1 << 20;

function fail(res, status, message) {
	res.statusCode = status;
	res.end(message);
}

createServer((req, res) => {
	let url;
	try {
		url = new URL(req.url, ORIGIN);
	} catch {
		return fail(res, 400, 'bad request');
	}

	if (req.method === 'POST' && url.pathname === '/results') {
		// Only the benchmark page itself may store results: other pages open in
		// the browser could otherwise POST here without a CORS preflight.
		if (!LOCAL_ORIGINS.includes(req.headers.origin)) return fail(res, 403, 'forbidden origin');
		// Collect raw bytes: decoding chunk by chunk would corrupt a multi-byte
		// character split across chunks, and the limit is meant in bytes.
		const chunks = [];
		let size = 0;
		let tooLarge = false;
		req.on('data', (chunk) => {
			if (tooLarge) return;
			size += chunk.length;
			if (size > MAX_BODY) {
				tooLarge = true;
				chunks.length = 0;
				// Reply first, then close the connection once the reply is sent;
				// destroying the socket right away would lose the 413.
				res.setHeader('Connection', 'close');
				fail(res, 413, 'report too large');
				req.resume();
				return;
			}
			chunks.push(chunk);
		});
		req.on('end', () => {
			if (tooLarge) return;
			try {
				const report = JSON.parse(Buffer.concat(chunks).toString('utf8'));
				if (typeof report.userAgent !== 'string' || typeof report.date !== 'string'
					|| !/^\d{4}-\d{2}-\d{2}/.test(report.date)) {
					return fail(res, 400, 'report needs userAgent and an ISO date');
				}
				mkdirSync('scaling/results', { recursive: true });
				const file = `scaling/results/browser_${browserName(report.userAgent)}_${report.date.slice(0, 10)}.json`;
				writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
				console.log(`saved ${file}`);
				res.end(file);
			} catch (err) {
				fail(res, 400, `invalid report: ${err.message}`);
			}
		});
		return;
	}

	let path;
	try {
		path = normalize(decodeURIComponent(url.pathname)).replace(/^[/\\]+/, '');
	} catch {
		return fail(res, 400, 'bad path');
	}
	if (path.endsWith('/') || path === 'scaling/browser') path = `${path.replace(/\/$/, '')}/index.html`;
	const full = resolve(ROOT, path);

	const allowed = ALLOWED.some((dir) => full.startsWith(resolve(ROOT, dir) + sep));
	if (!allowed || !existsSync(full) || !statSync(full).isFile()) {
		return fail(res, 404, 'not found');
	}
	res.setHeader('Content-Type', TYPES[extname(full)] ?? 'application/octet-stream');
	createReadStream(full)
		.on('error', (err) => {
			if (!res.headersSent) fail(res, 500, `read error: ${err.code ?? err.message}`);
			else res.destroy();
		})
		.pipe(res);
}).listen(PORT, '127.0.0.1', () => {
	console.log(`http://127.0.0.1:${PORT}/scaling/browser/`);
});
