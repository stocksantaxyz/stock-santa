// Stock Santa server: public API for the site (/api/santa, /api/santa/holder), the owner panel at OWNER_PATH, and the
// Santa's Sack scheduler (drops at 9 PM PT, Oregon time). On the VPS nginx serves the site; set SITE_STATIC=<dir> to also serve it here.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = +(process.env.PORT || 5741);
const STATIC = process.env.SITE_STATIC ? path.resolve(process.env.SITE_STATIC) : '';
let S; const santa = async () => (S ||= await import('./santa.mjs'));
const OWNER_PATH = String(process.env.OWNER_PATH || '').replace(/\/+$/, '');
if (!/^\/owner-[a-f0-9]{16,}$/.test(OWNER_PATH)) { console.error('Set OWNER_PATH to /owner-<at least 16 hex chars>'); process.exit(1); }
let P; const panel = async () => (P ||= await import('./panel.mjs'));

const hits = new Map();
const limited = (k, max) => { const now = Date.now(), v = hits.get(k) || { n: 0, t: now }; if (now - v.t > 60_000) { v.n = 0; v.t = now; } v.n++; hits.set(k, v); if (hits.size > 5000) hits.clear(); return v.n > max; };
const miss = new Map();
const blocked = (ip) => { const v = miss.get(ip); return v && v.n >= 10 && Date.now() - v.t < 600_000; };
const missed = (ip) => { const v = miss.get(ip) || { n: 0, t: Date.now() }; if (Date.now() - v.t > 600_000) { v.n = 0; v.t = Date.now(); } v.n++; miss.set(ip, v); };
const SEC = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'cache-control': 'no-store' };
const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { 'content-type': type, ...SEC }); res.end(body); };
const json = (res, code, v) => send(res, code, JSON.stringify(v));
const bodyOf = (req) => new Promise((ok, bad) => { let s = ''; req.on('data', (d) => { s += d; if (s.length > 20_000) { bad(Object.assign(new Error('Request too large.'), { status: 413 })); req.destroy(); } }); req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { bad(Object.assign(new Error('Bad JSON.'), { status: 400 })); } }); });

async function route(p, req, ip) {
  if (blocked(ip)) throw Object.assign(new Error('Too many failed sign-ins. Wait 10 minutes.'), { status: 429 });
  if (limited('panel:' + ip, 60)) throw Object.assign(new Error('Too many requests. Wait a minute.'), { status: 429 });
  const X = await panel();
  const body = req.method === 'POST' ? await bodyOf(req) : {};
  if (p === '/api/panel/open') return { claimOpen: X.claimOpen() };
  if (p === '/api/panel/nonce' && req.method === 'POST') return X.authNonce(body.wallet);
  if (p === '/api/panel/verify' && req.method === 'POST') { try { return X.authVerify(body.wallet, body.nonce, body.signature); } catch (e) { missed(ip); throw e; } }
  const key = String(req.headers['x-panel-key'] || '');
  if (!X.sessionOk(key)) throw Object.assign(new Error('Your session ended. Connect the wallet again.'), { status: 401 });
  const me = X.sessionWallet(key);                       // actions always use the signed-in owner wallet
  if (p === '/api/panel/status') return X.status();
  if (p === '/api/panel/token' && req.method === 'POST') return X.saveToken(body);
  if (p === '/api/panel/owner-quote' && req.method === 'POST') return X.ownerBuyQuote(body.usd, me);
  if (p === '/api/panel/launch-quote' && req.method === 'POST') return X.ownerLaunchQuote(body, me);
  if (p === '/api/panel/launched' && req.method === 'POST') return X.ownerLaunched(body.hash);
  if (p === '/api/panel/owner-balances') return X.ownerBalances(me);
  if (p === '/api/panel/sack') return (await santa()).publicView();
  if (p === '/api/panel/drop-dry' && req.method === 'POST') return (await santa()).drop({ label: 'Preview', dry: true });
  if (p === '/api/panel/drop-live' && req.method === 'POST') { if (body.confirm !== 'DROP') throw new Error('Type DROP to confirm.'); return (await santa()).drop({ label: 'Manual drop', dry: false }); }
  if (p === '/api/panel/owner-devburn' && req.method === 'POST') return X.ownerDevBurnTx(me);
  if (p === '/api/panel/owner-record' && req.method === 'POST') return X.ownerRecord(body.hash);
  throw Object.assign(new Error('Not found.'), { status: 404 });
}

process.on('unhandledRejection', (e) => console.error('unhandled', e));      // one bad request must never stop the drops
http.createServer(async (req, res) => {
  const ip = String(req.headers['x-real-ip'] || req.socket.remoteAddress || '');
  let p; try { p = decodeURIComponent((req.url || '/').split('?')[0]); } catch { return json(res, 400, { error: 'Bad URL.' }); }   // a broken % must not stop the server
  try {
    if (p.startsWith('/api/panel/')) return json(res, 200, await route(p, req, ip));
    if (p === '/api/santa') { if (limited('pub:' + ip, 120)) return json(res, 429, { error: 'Slow down.' }); return json(res, 200, await pubCached()); }
    if (p === '/api/proof' || p === '/proof.json') { if (limited('pub:' + ip, 60)) return json(res, 429, { error: 'Slow down.' }); return json(res, 200, await proofCached()); }
    if (p === '/api/santa/holder') { if (limited('pub:' + ip, 60)) return json(res, 429, { error: 'Slow down.' }); return json(res, 200, await (await santa()).holderStatus(new URL(req.url, 'http://x').searchParams.get('address'))); }
    if (p === '/api/burns') { if (limited('pub:' + ip, 120)) return json(res, 429, { error: 'Slow down.' }); return json(res, 200, (await panel()).publicView()); }
    if (p === OWNER_PATH || p === OWNER_PATH + '/') return send(res, 200, fs.readFileSync(path.join(ROOT, 'owner', 'index.html'), 'utf8').replace('src="owner.js"', `src="${OWNER_PATH}/owner.js"`), 'text/html; charset=utf-8');
    if (p === OWNER_PATH + '/owner.js') return send(res, 200, fs.readFileSync(path.join(ROOT, 'owner', 'owner.js')), 'text/javascript; charset=utf-8');
    if (p === '/healthz') return json(res, 200, { ok: true });
    if (STATIC && req.method === 'GET') return serveStatic(p, res);
    return json(res, 404, { error: 'Not found.' });
  } catch (e) {
    const code = e.status || 400; if (code >= 500) console.error(e);
    return json(res, code, { error: String(e.message || e).slice(0, 400) });
  }
}).listen(PORT, '127.0.0.1', async () => {
  console.log(`stock santa on 127.0.0.1:${PORT}`);
  if (process.env.SANTA_SCHEDULER !== '0') { const S = await santa(); S.startScheduler(); S.indexHolders().catch(() => {}); }
});

let prC = { at: 0, v: null }, prP = null;             // one check at a time, however many visitors
async function proofCached() {
  if (prC.v && Date.now() - prC.at < 60_000) return prC.v;
  prP ||= santa().then((S) => S.proof()).then((v) => { prC = { at: Date.now(), v }; return v; }).finally(() => { prP = null; });
  return prP;
}
// the public view is cached 20 s so a busy site doesn't hammer the RPC
let pubC = { at: 0, v: null, p: null };
async function pubCached() {
  if (pubC.v && Date.now() - pubC.at < 20_000) return pubC.v;
  pubC.p ||= (await santa()).publicView().then((v) => { pubC = { at: Date.now(), v, p: null }; return v; }).catch((e) => { pubC.p = null; if (pubC.v) return pubC.v; throw e; });
  return pubC.p;
}
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.json': 'application/json', '.txt': 'text/plain', '.mp4': 'video/mp4', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.sol': 'text/plain; charset=utf-8', '.xml': 'application/xml' };
function serveStatic(p, res) {
  let f = path.join(STATIC, p.endsWith('/') ? p + 'index.html' : p);
  if (!f.startsWith(STATIC)) return send(res, 403, 'no', 'text/plain');
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  if (!fs.existsSync(f)) { const nf = path.join(STATIC, '404.html'); return fs.existsSync(nf) ? send(res, 404, fs.readFileSync(nf), 'text/html; charset=utf-8') : send(res, 404, 'Not found', 'text/plain'); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-cache' }); fs.createReadStream(f).pipe(res);
}
