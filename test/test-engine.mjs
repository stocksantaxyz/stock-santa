// The real engine (santa.mjs) on a pretend chain: link token, dry run, live drop, coal, second drop. Nothing is sent.
import { ethers } from 'ethers'; import fs from 'node:fs'; import http from 'node:http';
const UP = 'https://rpc.mainnet.chain.robinhood.com', TOK = ethers.getAddress(process.argv[2]), NV = '0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC', PM = '0x8366a39CC670B4001A1121B8F6A443A643e40951', WH = '0x62AB521f71431f78ac374CdbadC6cda3c8916b6C', COAL = '0x00000000000000000000000000000000c0a1c0a1';
const abi = ethers.AbiCoder.defaultAbiCoder(), pad = (n) => ethers.zeroPadValue(ethers.toBeHex(n), 32), M = 10n ** 18n, ok = (c, m, x = '') => console.log(c ? 'PASS' : 'FAIL', m, x);
const J = (n) => JSON.parse(fs.readFileSync(new URL(`../contracts/${n}.json`, import.meta.url)));
let id = 1; const up = async (method, params) => { for (let i = 1; ; i++) { const r = await fetch(UP, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }), signal: AbortSignal.timeout(6000) }).then((r) => r.json()).catch((e) => ({ error: { code: 429, message: e.message } })); if (r.error && i < 6 && /429|rate|many|fetch|timeout|abort/i.test(r.error.code + r.error.message)) { await new Promise((s) => setTimeout(s, 800 * i)); continue; } return r; } };
const elf = ethers.Wallet.createRandom(), ELF = elf.address, built = async (bc) => (await up('eth_simulateV1', [{ blockStateCalls: [{ stateOverrides: { [ELF]: { balance: '0xde0b6b3a7640000' } }, calls: [{ from: ELF, data: bc, gas: '0x1c9c380' }] }] }, 'latest'])).result[0].calls[0].returnData;
const sel = ethers.id('getLaunchedToken(address)').slice(0, 10), SACK = ethers.getAddress('0x' + (await up('eth_call', [{ to: '0x134216dE473810945cD63d6c874e7a5c42E64ced', data: sel + TOK.slice(2).padStart(64, '0') }, 'latest'])).result.slice(2 + 64 * 3 + 24, 2 + 64 * 4));
const [cc, sc] = [await built(J('SantaCoal').bytecode + abi.encode(['address'], [PM]).slice(2)), await built(J('SantaSack').bytecode + abi.encode(['address'], [COAL]).slice(2))];
const E = new ethers.Interface(['function balanceOf(address) view returns(uint256)', 'function transfer(address,uint256)']), q = async (t, a) => BigInt((await up('eth_call', [{ to: t, data: E.encodeFunctionData('balanceOf', [a]) }, 'latest'])).result);
let slot; const pmb = await q(TOK, PM); for (const b of [...Array(12).keys()].map(BigInt).concat([0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00n])) { const f = (a) => ethers.keccak256(abi.encode(['address', 'uint256'], [a, b])); if (BigInt((await up('eth_getStorageAt', [TOK, f(PM), 'latest'])).result) === pmb) { slot = f; break; } }
const P = [...Array(12)].map((_, i) => ethers.getAddress('0x' + ethers.id('holder' + i).slice(-40))), B = P.map((_, i) => BigInt(1_000_000 * (i + 1)) * M), sum = B.reduce((a, b) => a + b, 0n);
const ov = { [ELF]: { balance: '0xde0b6b3a7640000' }, [WH]: { balance: '0xde0b6b3a7640000' }, [COAL]: { code: cc }, [SACK]: { code: sc, stateDiff: { [pad(0)]: pad(ELF) } }, [TOK]: { stateDiff: { ...Object.fromEntries(P.map((a, i) => [slot(a), pad(B[i])])), [slot(PM)]: pad(10n ** 27n - sum) } } };
// a fake 0-token transfer "from" holder 1 (anyone can make one), and holder 9 turned into a contract after it was cached as a wallet
const ZERO = [{ address: TOK, topics: [ethers.id('Transfer(address,address,uint256)'), ethers.zeroPadValue(P[0], 32), ethers.zeroPadValue(P[5], 32)], data: pad(0), blockNumber: '0x2', logIndex: '0x0', transactionIndex: '0x0', transactionHash: ethers.id('z'), blockHash: ethers.id('b'), removed: false }];
ov[P[8]] = { code: '0x6001600155' };
const sent = [{ from: WH, to: NV, data: E.encodeFunctionData('transfer', [SACK, 5n * M]), gas: '0x989680' }], rc = {}, mined = [];
const sim = async (calls) => { const r = await up('eth_simulateV1', [{ blockStateCalls: [{ stateOverrides: ov, calls: [...sent, ...calls] }] }, 'latest']); if (r.error) throw new Error(r.error.message); return r.result[0].calls.slice(sent.length); };
const cl = (c) => ({ from: c.from || WH, to: c.to, data: c.data || c.input, gas: c.gas || '0x2faf080' }), fail = (c) => ({ error: { code: 3, message: c.error?.message || 'execution reverted', data: c.error?.data || c.returnData } });
async function one({ method: m, params: p }) {
  if (m === 'eth_getLogs') { const a = String(p[0].address).toLowerCase(); if (a === SACK.toLowerCase()) return { result: Object.values(rc).flatMap((r) => r.logs).filter((l) => l.address.toLowerCase() === a && (p[0].topics?.[0] || []).includes(l.topics[0])) }; if (a === TOK.toLowerCase()) return { result: ZERO }; return up(m, p); }
  if (m === 'eth_getBlockByNumber' && p[0] === '0x1') { const b = await up(m, ['latest', false]); return { result: { ...b.result, number: '0x1', timestamp: '0x' + (Date.UTC(2026, 11, 19, 5, 1) / 1000).toString(16) } }; }
  if (m === 'eth_call') { const [c] = await sim([cl(p[0])]); return c.status === '0x1' ? { result: c.returnData } : fail(c); }
  if (m === 'eth_simulateV1') return { result: [{ calls: await sim(p[0].blockStateCalls[0].calls) }] };
  if (m === 'eth_estimateGas') { const [c] = await sim([cl(p[0])]); return c.status === '0x1' ? { result: c.gasUsed } : fail(c); }
  if (m === 'eth_getBalance') return { result: '0xde0b6b3a7640000' }; if (m === 'eth_getTransactionCount') return { result: '0x' + mined.length.toString(16) };
  if (m === 'eth_getCode') { const h = Object.entries(ov).find(([a, v]) => a.toLowerCase() === p[0].toLowerCase() && v.code); if (h) return { result: h[1].code }; }
  if (m === 'eth_sendRawTransaction') { const t = ethers.Transaction.from(p[0]), k = { from: t.from, to: t.to, data: t.data, gas: ethers.toQuantity(t.gasLimit) }, [c] = await sim([k]); sent.push(k); mined.push(t.hash); rc[t.hash] = { transactionHash: t.hash, transactionIndex: '0x0', blockHash: ethers.id('b'), blockNumber: '0x1', from: t.from, to: t.to, status: c.status, gasUsed: c.gasUsed, cumulativeGasUsed: c.gasUsed, effectiveGasPrice: '0x1', logsBloom: '0x' + '0'.repeat(512), type: '0x2', contractAddress: null, logs: (c.logs || []).map((l, i) => ({ ...l, logIndex: '0x' + i.toString(16), transactionHash: t.hash, transactionIndex: '0x0', blockHash: ethers.id('b'), blockNumber: '0x1', removed: false })) }; return { result: t.hash }; }
  if (m === 'eth_getTransactionReceipt') return { result: rc[p[0]] || null }; if (m === 'eth_getTransactionByHash') return { result: null };
  return up(m, p);
}
const srv = http.createServer((a, z) => { let s = ''; a.on('data', (d) => (s += d)); a.on('end', async () => { const b = JSON.parse(s), f = async (x) => { try { const r = await one(x); return { jsonrpc: '2.0', id: x.id, ...(r.error ? { error: r.error } : { result: r.result ?? null }) }; } catch (e) { return { jsonrpc: '2.0', id: x.id, error: { code: -32000, message: e.message } }; } }; z.setHeader('content-type', 'application/json'); z.end(JSON.stringify(Array.isArray(b) ? await Promise.all(b.map(f)) : await f(b))); }); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const D = fs.mkdtempSync('/tmp/sd-'); const st = { ca: TOK, from: 1, last: parseInt((await up('eth_blockNumber', [])).result) - 1, bal: Object.fromEntries(P.map((a, i) => [a.toLowerCase(), B[i].toString()])), out: { [P[11].toLowerCase()]: 5 } };
st.snap = { ...st.bal, [P[10].toLowerCase()]: (2_000_000n * M).toString() }; st.snapAt = new Date().toISOString();               // holder 11 sold, holder 10 bought most after the snapshot
fs.writeFileSync(D + '/codecache.json', JSON.stringify({ [P[8].toLowerCase()]: false }));
fs.writeFileSync(D + '/token.json', JSON.stringify({ ca: TOK })); fs.writeFileSync(D + '/holders.json', JSON.stringify(st));
Object.assign(process.env, { SANTA_RPC: 'http://127.0.0.1:' + srv.address().port, SANTA_DIR: D, SANTA_LIVE: '1', SACK_KEY: elf.privateKey, SANTA_COAL: COAL, SANTA_SACK: SACK });
const S = await import('../engine/santa.mjs');
let v, r; if (process.argv[3] === 'sync') {              // the server dies right after a drop: the record comes back from the chain
  r = await S.drop({ label: 'x', slot: 'x', dry: false }); fs.writeFileSync(D + '/drops.json', '[]'); const n = await S.syncDrops(), [d] = JSON.parse(fs.readFileSync(D + '/drops.json'));
  ok(n === 1 && d.tx === r.tx && d.gifts.length === r.gifts.length && d.coal.burned === r.coal.burned && d.giftPot === r.giftPot, 'lost record rebuilt from the chain', d.label + ' ' + d.giftPot); ok(d.slot === '2026-12-19T05:00:00.000Z', 'and the door counts as done', d.slot); ok((await S.syncDrops()) === 0, 'no double entry'); ok(S.nextDrop().label === 'Advent door 2 of 7', 'next is door 2'); process.exit();
}
if (process.argv[3] !== 'proof') { v = await S.sack(); ok(+v.nvda >= 5 && +v.coalPot > 1, 'sack view', JSON.stringify({ nvda: v.nvda, gift: v.giftPot, coal: v.coalPot }));
r = await S.drop({ label: 'Preview', dry: true }); ok(r.simulation.ok && r.gifts.length === 10 && +r.coal.simulated > 0, 'preview: 10 gifts, coal', 'gas ' + r.simulation.gas + ' ' + r.coal.note); ok(mined.length === 0, 'preview sends nothing');
r = await S.drop({ label: 'Advent door 1 of 7', slot: 'x', dry: false }); const by = Object.fromEntries(r.gifts.map((g) => [g.a, +g.nvda]));
ok(mined.length === 3, 'live drop = 3 transactions: link token, gifts, coal'); ok(r.gifts.length === 10 && !by[P[11]], 'the seller gets nothing'); ok(by[P[0]] > 0, 'a fake 0-token transfer does not make a holder Naughty'); ok(!by[P[8]], 'a wallet that became a contract is left out and the drop still works'); ok(Math.abs(by[P[10]] - by[P[1]]) < 1e-12, 'tokens bought after the snapshot do not count'); ok(Math.abs(by[P[9]] / by[P[0]] - 10) < 1e-6, '10x the tokens = 10x the gift');
ok(+r.coal.burned > 0 && r.coal.tx, 'coal burned', r.coal.burned); v = await S.sack(); ok(Math.abs(+v.nvda - +r.left) < 1e-9 && +r.left > 0, 'naughty share stays for the next drop', r.left);
const e = await S.drop({ label: 'again', dry: false }).catch((x) => x); ok(/too soon/i.test(e.message || ''), 'second drop right away is refused', (e.shortMessage || e.message || '').slice(0, 80));
process.exit(); }
// second part, run on its own: node test-engine.mjs <token> proof
sent.push({ from: ELF, to: SACK, data: new ethers.Interface(J('SantaSack').abi).encodeFunctionData('setToken', [TOK]), gas: '0x989680' });
const pr = await S.proof(), c = (i) => pr.claims.find((x) => x.id === i); ok(c('sack').status === 'live', '/proof: sack contract matches the source', c('sack').evidence.slice(0, 160)); ok(c('fees').status === 'live' && c('coal').status === 'live', '/proof: fees and coal live'); console.log(pr.claims.map((x) => x.id + ':' + x.status).join(' '));
v = await S.publicView(); ok(v.sack.address === SACK && v.sack.token.toLowerCase() === TOK.toLowerCase(), 'public view'); process.exit();
