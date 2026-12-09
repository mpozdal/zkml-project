/**
 * Lokalny serwer dla pomiaru w przegladarce (pkt 6). Serwuje tylko pliki
 * potrzebne stronie (scaling/, snarkjs) i przyjmuje wynik pod POST /results,
 * zapisujac go do scaling/results/browser_<przegladarka>_<data>.json.
 * Nasluchuje wylacznie na 127.0.0.1.
 *
 * Uzycie: node scaling/browser/server.mjs   (z katalogu zero-knowledge)
 *         nastepnie http://127.0.0.1:8787/scaling/browser/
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

createServer((req, res) => {
	const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

	if (req.method === 'POST' && url.pathname === '/results') {
		let body = '';
		req.on('data', (chunk) => (body += chunk));
		req.on('end', () => {
			const report = JSON.parse(body);
			mkdirSync('scaling/results', { recursive: true });
			const file = `scaling/results/browser_${browserName(report.userAgent)}_${report.date.slice(0, 10)}.json`;
			writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
			console.log(`zapisano ${file}`);
			res.end(file);
		});
		return;
	}

	let path = normalize(decodeURIComponent(url.pathname)).replace(/^[/\\]+/, '');
	if (path.endsWith('/') || path === 'scaling/browser') path = `${path.replace(/\/$/, '')}/index.html`;
	const full = resolve(ROOT, path);

	const allowed = ALLOWED.some((dir) => full.startsWith(resolve(ROOT, dir) + sep));
	if (!allowed || !existsSync(full) || !statSync(full).isFile()) {
		res.statusCode = 404;
		res.end('not found');
		return;
	}
	res.setHeader('Content-Type', TYPES[extname(full)] ?? 'application/octet-stream');
	createReadStream(full).pipe(res);
}).listen(PORT, '127.0.0.1', () => {
	console.log(`http://127.0.0.1:${PORT}/scaling/browser/`);
});
