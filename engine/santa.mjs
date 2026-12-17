// Stock Santa engine ("Santa's Sack") for $SANTA on Pons v3, paired with tokenized NVDA on Robinhood Chain.
//
// How it works (every step is an onchain tx anyone can check):
//   1. The Sack is a contract (contracts/SantaSack.sol) and the token's creator-fee wallet. It has no withdraw function.
//   2. Every drop: 80% of new fees is the gift pot. The contract pays each Nice wallet pot x its $SANTA / circulating $SANTA;
//      shares of wallets that are not on the list stay in the Sack for the next drop.
//      Nice = holds at least MIN_HOLD $SANTA, is a normal wallet (not a contract), and sent no $SANTA out since the
//      previous drop. Anyone who sold or moved $SANTA since the previous drop is on the Naughty list for this drop.
//   3. 20% is coal: it buys $SANTA on the Pons pool and every token bought goes straight to 0x…dEaD.
//   Advent drops Dec 18-24 at 9 PM PT (Oregon), the Big Drop Dec 25 9 PM PT, then every Sunday 9 PM PT.
//
// SACK_KEY is the elf: it pays gas and starts drops. It can't take NVDA out of the Sack.
// Safe by default: without SACK_KEY it only reads; without SANTA_LIVE=1 a drop is a dry run (nothing is sent).
import fs from 'node:fs';
import path from 'node:path';
import { ethers } from 'ethers';

export const NVDA = process.env.SANTA_PAIR || '0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec'; // tokenized NVDA
const FACTORY = '0x134216dE473810945cD63d6c874e7a5c42E64ced';
const POOL_MANAGER = '0x8366a39CC670B4001A1121B8F6A443A643e40951';
const ROUTER = '0x8876789976dEcBfCbBbe364623C63652db8C0904';
const FEE_ESCROW = '0xbb7cfc31ce0f041d8c63c6a21d8c1076e29ee95c';
export const DEAD = '0x000000000000000000000000000000000000dEaD';
const TRANSFER = ethers.id('Transfer(address,address,uint256)');

const DIR = process.env.SANTA_DIR || process.env.PANEL_DIR || '/var/lib/stocksanta';
const RPC = process.env.SANTA_RPC || process.env.PANEL_RPC || 'https://rpc.mainnet.chain.robinhood.com';
const LIVE = process.env.SANTA_LIVE === '1';
const MIN_HOLD = BigInt(process.env.MIN_HOLD || '250000') * 10n ** 18n;      // 0.025% of 1B supply
const COAL_BPS = BigInt(process.env.COAL_BPS || '2000');                       // 20% coal, 80% gifts
const MAX_RECIPIENTS = +(process.env.MAX_RECIPIENTS || 300);
const SLIPPAGE_BPS = 800n, BPS = 10_000n;
const MIN_GAS = ethers.parseEther(process.env.MIN_GAS_ETH || '0.0006');           // ETH the elf wallet needs for one drop
// Drops at 9:00 PM Pacific Time (Oregon, America/Los_Angeles). December is PST = UTC-8, so 05:00 UTC the next day.
const PT_OFFSET_H = 8, DROP_HOUR_PT = 21;
const ptToUtc = (y, m, d, h) => Date.UTC(y, m, d, h + PT_OFFSET_H);

fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch { return d; } };
const write = (f, v) => { const p = path.join(DIR, f), tmp = `${p}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(v, null, 1), { mode: 0o600 }); fs.renameSync(tmp, p); };
const lc = (a) => String(a || '').toLowerCase();
const hex = (n) => '0x' + BigInt(n).toString(16);
const log = (...a) => console.log(new Date().toISOString(), '[santa]', ...a);

export const provider = new ethers.JsonRpcProvider(RPC, 4663, { staticNetwork: true, cacheTimeout: -1 });
const elfWallet = () => (process.env.SACK_KEY ? new ethers.Wallet(process.env.SACK_KEY, provider) : null);   // pays gas, starts drops, holds no fees
export const elfAddress = () => (elfWallet()?.address || process.env.SACK_ADDRESS || '');

const ERC20 = ['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)', 'function approve(address,uint256) returns (bool)', 'function allowance(address,address) view returns (uint256)', 'function decimals() view returns (uint8)', 'function symbol() view returns (string)'];
const ESCROW = ['function balanceOfToken(address account, address token) view returns (uint256)', 'function claimToken(address token)'];
const HOOK_ABI = ['function pendingFees(bytes32,address) view returns (uint256)', 'function pendingCreatorTax(bytes32,address) view returns (uint256)', 'function protocolFeeShareBps() view returns (uint256)'];
const MIN_POT = ethers.parseEther(process.env.MIN_POT || '0.005');          // NVDA; a smaller sack waits for the next payout from Pons
const FACTORY_ABI = ['function getLaunchedToken(address token) view returns (tuple(address token, address curve, address deployer, address creatorFeeRecipient, address pairToken, uint256 graduationThreshold, uint24 poolFee, int24 tickSpacing, uint16 creatorTaxBps, bool buybackEnabled, uint8 phase, uint256 sweptQuote, uint256 sweptTokens, uint256 sweptAt, bool exists))', 'function hookOf(address token) view returns (address)'];
const coder = ethers.AbiCoder.defaultAbiCoder();

const busy = (e) => /429|too many|rate|timeout|ECONNRESET|socket hang up|503|502|SERVER_ERROR/i.test(String(e?.code) + ' ' + String(e?.message || e?.shortMessage || '') + ' ' + String(e?.info?.error?.message || ''));
async function again(fn, tries = 6) {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (e) {
      if ((!busy(e) && ['CALL_EXCEPTION', 'INSUFFICIENT_FUNDS', 'NONCE_EXPIRED'].includes(e.code)) || i >= tries) throw e;   // a rate limit can look like a CALL_EXCEPTION
      await new Promise((r) => setTimeout(r, (busy(e) ? 4000 : 1500) * i));
    }
  }
}

// ---------------------------------------------------------------- the token and its Pons v3 pool
export const tokenCa = () => { const t = read('token.json', {}); return ethers.isAddress(t.ca || '') ? ethers.getAddress(t.ca) : ''; };

let launchCache = null;
export async function launch() {
  const ca = tokenCa(); if (!ca) return null;
  if (launchCache?.ca === ca) return launchCache;
  const f = new ethers.Contract(FACTORY, FACTORY_ABI, provider);
  const l = await again(() => f.getLaunchedToken(ca));
  if (!l?.exists) throw new Error('The Pons v3 factory has no launch for this CA.');
  const hook = await again(() => f.hookOf(ca));
  const pair = ethers.getAddress(l.pairToken);
  const [c0, c1] = lc(pair) < lc(ca) ? [pair, ca] : [ca, pair];
  const key = { currency0: c0, currency1: c1, fee: Number(l.poolFee), tickSpacing: Number(l.tickSpacing), hooks: hook };
  const poolId = ethers.keccak256(coder.encode(['address', 'address', 'uint24', 'int24', 'address'], [c0, c1, key.fee, key.tickSpacing, hook]));
  launchCache = { ca, pair, key, poolId, hook, feeRecipient: ethers.getAddress(l.creatorFeeRecipient), deployer: l.deployer, creatorTaxBps: Number(l.creatorTaxBps), nvdaIsZero: lc(c0) === lc(NVDA) };
  return launchCache;
}

// ---------------------------------------------------------------- holders, Nice and Naughty (indexed from Transfer logs)
const blockOf = async (ms) => { const now = await provider.getBlock('latest'); const rate = 9.5; return Math.max(0, now.number - Math.floor((now.timestamp * 1000 - ms) / 1000 * rate)); };

/** getLogs that splits its block range in half whenever the RPC says the result is too large (10,000 logs max). */
async function logsIn(address, topics, from, to) {
  try { return await again(() => provider.getLogs({ address, topics, fromBlock: from, toBlock: to })); }
  catch (e) {
    if (!/exceeds limit|too many|limit of|response size/i.test(String(e.message || e.error?.message)) || to <= from) throw e;
    const mid = Math.floor((from + to) / 2);
    return (await logsIn(address, topics, from, mid)).concat(await logsIn(address, topics, mid + 1, to));
  }
}

/** The block where the token was minted (its first Transfer from 0x0), searched backwards in 2M-block windows. */
async function mintBlock(ca) {
  const head = await again(() => provider.getBlockNumber()), zero = ethers.zeroPadValue(ethers.ZeroAddress, 32);
  for (let e = head; e > 0 && head - e < 60_000_000; e -= 2_000_000) {
    const s0 = Math.max(0, e - 1_999_999);
    const logs = await again(() => provider.getLogs({ address: ca, topics: [TRANSFER, zero], fromBlock: s0, toBlock: e }));
    if (logs.length) { const b = Math.min(...logs.map((g) => g.blockNumber)); log('token minted at block', b); return b; }
  }
  return 0;
}

export async function indexHolders() {
  const ca = tokenCa(); if (!ca) return null;
  let st = read('holders.json', null);
  if (!st || st.ca !== ca) {
    const t = read('token.json', {});
    st = { ca, from: t.launchBlock || (await mintBlock(ca)) || (await blockOf((Date.parse(t.at || '') || Date.now()) - 3_600_000)), last: 0, bal: {}, out: {} };
    st.last = st.from - 1;
  }
  const head = await again(() => provider.getBlockNumber());
  for (let s = st.last + 1; s <= head; s += 2_000_000) {
    const e = Math.min(s + 1_999_999, head);
    const logs = await logsIn(ca, [TRANSFER], s, e);
    for (const g of logs) {
      const f = lc('0x' + g.topics[1].slice(26)), t = lc('0x' + g.topics[2].slice(26)), v = BigInt(g.data);
      if (v === 0n) continue;                                        // anyone can send a 0-token transfer "from" any wallet; it is not a sell
      st.bal[f] = (BigInt(st.bal[f] || 0) - v).toString();
      st.bal[t] = (BigInt(st.bal[t] || 0) + v).toString();
      if (t !== lc(DEAD)) st.out[f] = g.blockNumber;                 // a sell or a move: naughty until the next drop
    }
    st.last = e;
  }
  write('holders.json', st);
  return st;
}

const codeCache = read('codecache.json', {});
async function isContract(a, fresh = false) {
  if (codeCache[a] !== undefined && !(fresh && !codeCache[a])) return codeCache[a];
  const c = await again(() => provider.getCode(a)); codeCache[a] = c.length > 2 && !/^0xef0100[0-9a-f]{40}$/i.test(c); write('codecache.json', codeCache); return codeCache[a];
}

/** Saves every wallet's balance now. Taken 6 h before the first drop and right after every drop; the next drop pays
 *  each wallet on the smaller of its balance then and at drop time, so buying just before a drop earns nothing. */
export async function takeSnapshot(reason) {
  const st = await indexHolders(); if (!st) return null;
  st.snap = Object.fromEntries(Object.entries(st.bal).filter(([, b]) => BigInt(b) > 0n));
  st.snapAt = new Date().toISOString(); st.snapBlock = st.last; st.snapReason = reason || '';
  write('holders.json', st); log('snapshot', reason, Object.keys(st.snap).length, 'wallets at block', st.last);
  return { at: st.snapAt, block: st.snapBlock, wallets: Object.keys(st.snap).length };
}

/** Splits holders into Nice and Naughty for the window since the previous drop. */
export async function lists({ cached = false } = {}) {
  let st;
  if (cached) { st = read('holders.json', null); if (!st || st.ca !== tokenCa()) return { nice: [], naughty: [], since: 0, indexedTo: 0, snapAt: null, indexing: !!tokenCa() }; }
  else st = await indexHolders();
  if (!st) return { nice: [], naughty: [], since: 0 };
  const l = await launch();
  const skip = new Set([DEAD, ethers.ZeroAddress, POOL_MANAGER, ROUTER, FEE_ESCROW, coalAddress(), l.hook, l.ca, NVDA, sackAddress(), elfAddress(), l.feeRecipient].filter(Boolean).map(lc));
  const since = read('drops.json', []).at(-1)?.block || 0;
  const nice = [], naughty = [];
  for (const [a, b] of Object.entries(st.bal)) {
    if (skip.has(a)) continue;
    const now = BigInt(b);
    const sold = (st.out[a] || 0) > since;
    if (sold) { naughty.push({ a, bal: now }); continue; }
    const held = st.snap ? (BigInt(st.snap[a] || 0) < now ? BigInt(st.snap[a] || 0) : now) : now;   // smaller of snapshot and now
    if (held < MIN_HOLD) continue;
    if (await isContract(a)) continue;
    nice.push({ a, bal: held });
  }
  nice.sort((x, y) => (y.bal > x.bal ? 1 : -1));
  naughty.sort((x, y) => (y.bal > x.bal ? 1 : -1));
  return { nice, naughty, since, indexedTo: st.last, snapAt: st.snapAt || null };
}

// ---------------------------------------------------------------- the Sack (contracts/SantaSack.sol)
// The Sack is a contract without a withdraw function. The elf wallet (SACK_KEY) can only start a drop or the coal.
const J = (n) => JSON.parse(fs.readFileSync(new URL(`../contracts/${n}.json`, import.meta.url)));
const COAL_JSON = J('SantaCoal'), SACK_JSON = J('SantaSack'), SACK_I = new ethers.Interface(SACK_JSON.abi);
const envAddr = (k) => (ethers.isAddress(process.env[k] || '') ? ethers.getAddress(process.env[k]) : '');
export const coalAddress = () => envAddr('SANTA_COAL');
export const sackAddress = () => envAddr('SANTA_SACK');
const sackContract = (runner = provider) => new ethers.Contract(sackAddress(), SACK_JSON.abi, runner);
const burnedIn = (logs, ca) => (logs || []).filter((g) => lc(g.address) === lc(ca) && g.topics[0] === TRANSFER && lc(g.topics[2]).endsWith(lc(DEAD).slice(2))).reduce((a, g) => a + BigInt(g.data), 0n);

/** Creator fees still inside the Pons hook. Pons' own operator moves them to the escrow a few times a day; nobody else can. */
async function atPons() {
  const l = await launch().catch(() => null); if (!l) return 0n;
  const h = new ethers.Contract(l.hook, HOOK_ABI, provider), [f, t, s] = await Promise.all([again(() => h.pendingFees(l.poolId, NVDA)), again(() => h.pendingCreatorTax(l.poolId, NVDA)), again(() => h.protocolFeeShareBps())]);
  return f - (f * s) / BPS + t;
}
export async function sack() {
  const who = sackAddress(), elf = elfAddress();
  const eth = elf ? await again(() => provider.getBalance(elf)) : 0n;
  if (!who) return { address: '', elf, nvda: '0', claimable: '0', eth: ethers.formatEther(eth) };
  const n = new ethers.Contract(NVDA, ERC20, provider), e = new ethers.Contract(FEE_ESCROW, ESCROW, provider), k = sackContract();
  const [pend, bal, cl, gp, cp, set] = await Promise.all([atPons().catch(() => 0n), again(() => n.balanceOf(who)), again(() => e.balanceOfToken(who, NVDA)).catch(() => 0n), again(() => k.giftPot()), again(() => k.coalPot()), again(() => k.santa())]);
  const fresh = bal + cl - gp - cp, coal = cp + (fresh * COAL_BPS) / BPS;
  return { address: who, elf, nvda: ethers.formatUnits(bal, 18), claimable: ethers.formatUnits(cl, 18), atPons: ethers.formatUnits(pend, 18), total: ethers.formatUnits(bal + cl, 18), giftPot: ethers.formatUnits(bal + cl - coal, 18), coalPot: ethers.formatUnits(coal, 18), token: set === ethers.ZeroAddress ? '' : set, eth: ethers.formatEther(eth) };
}

/** Many balances in one request (100 reads per simulated block), so 300 holders don't hit the RPC's rate limit. */
async function balancesOf(token, who) {
  const I = new ethers.Interface(ERC20), out = [];
  for (let i = 0; i < who.length; i += 100) {
    const calls = who.slice(i, i + 100).map((a) => ({ to: token, data: I.encodeFunctionData('balanceOf', [a]) }));
    const r = (await again(() => provider.send('eth_simulateV1', [{ blockStateCalls: [{ calls }] }, 'latest'])))[0].calls;
    for (const c of r) { if (c.status !== '0x1') throw new Error('Could not read the holder balances.'); out.push(BigInt(c.returnData)); }
  }
  return out;
}

/** Deploys SantaCoal and SantaSack from the elf wallet once (node santa.mjs deploy). */
export async function deployContracts() {
  const w = elfWallet(); if (!w) throw new Error('Set SACK_KEY first.');
  if (sackAddress()) throw new Error('SANTA_SACK is already set: ' + sackAddress());
  const coal = coalAddress() || await (async () => { const c = await new ethers.ContractFactory(COAL_JSON.abi, COAL_JSON.bytecode, w).deploy(POOL_MANAGER); await c.waitForDeployment(); return c.getAddress(); })();
  const k = await new ethers.ContractFactory(SACK_JSON.abi, SACK_JSON.bytecode, w).deploy(coal); await k.waitForDeployment();
  return { coal, sack: await k.getAddress(), elf: w.address };
}

/** Links the launched token to the Sack (once; the contract itself checks the launch pays this Sack in NVDA). */
async function linkToken(l, w) {
  const k = sackContract(w), set = await again(() => k.santa());
  if (lc(set) === lc(l.ca)) return true;
  if (set !== ethers.ZeroAddress) throw new Error(`The Sack is linked to ${set}, not to ${l.ca}.`);
  if (lc(l.feeRecipient) !== lc(sackAddress())) throw new Error(`This launch pays its creator fees to ${l.feeRecipient}, not to the Sack ${sackAddress()}.`);
  const tx = await k.setToken(l.ca); await tx.wait(); log('token linked to the Sack', tx.hash); return true;
}

// ---------------------------------------------------------------- one drop
let running = false;
export async function drop({ label, slot = null, dry = !LIVE } = {}) {
  if (running) throw new Error('A drop is already running.');
  running = true;
  try {
    const l = await launch(); if (!l) throw new Error('Post the CA first.');
    if (lc(l.pair) !== lc(NVDA)) throw new Error(`This launch is paired with ${l.pair}, not NVDA.`);
    if (!sackAddress()) throw new Error('The SantaSack contract is not deployed yet.');
    const w = elfWallet(), elf = elfAddress();
    if (!dry && !w) throw new Error('SACK_KEY is not set, so the engine can only do dry runs.');
    if (!dry && (await provider.getBalance(elf)) < MIN_GAS) throw new Error(`The elf wallet has less than ${ethers.formatEther(MIN_GAS)} ETH for gas. Top it up; the drop keeps retrying for 24 hours.`);
    if (!dry && !slot) { const n = nextDrop(); if (n && n.at - Date.now() < 12 * 3_600_000) throw new Error(`"${n.label}" is less than 12 hours away, and the Sack allows one drop per 12 hours. A manual drop now would delay it.`); }
    if (!dry) await linkToken(l, w);
    const rec = { n: read('drops.json', []).length + 1, label: label || 'Drop', slot, at: new Date().toISOString(), dry, tx: null, gifts: [], coal: null };
    const sk = await sack();
    rec.total = sk.total; rec.coalIn = sk.coalPot;

    // 1. the Nice list, capped at what each wallet holds right now, sorted by address (the contract checks all of it again)
    const L = await lists();
    rec.block = L.indexedTo; rec.niceCount = L.nice.length; rec.naughtyCount = L.naughty.length;
    const top = [];                                                // a listed address can turn into a contract later, and the Sack would refuse the whole list
    for (let i = 0; i < Math.min(L.nice.length, MAX_RECIPIENTS); i += 25) { const part = L.nice.slice(i, Math.min(i + 25, MAX_RECIPIENTS)); const ok = await Promise.all(part.map((h) => isContract(h.a, true))); top.push(...part.filter((_, j) => !ok[j])); }
    const now = await balancesOf(l.ca, top.map((h) => h.a));
    const nice = top.map((h, i) => ({ a: h.a, bal: now[i] < h.bal ? now[i] : h.bal })).filter((h) => h.bal >= MIN_HOLD);
    nice.sort((x, y) => (BigInt(x.a) < BigInt(y.a) ? -1 : 1));
    const args = [nice.map((h) => ethers.getAddress(h.a)), nice.map((h) => h.bal)];
    const giftsIn = (logs) => (logs || []).filter((g) => lc(g.address) === lc(sackAddress())).map((g) => SACK_I.parseLog(g)).filter((e) => e?.name === 'Gift').map((e) => ({ a: e.args.to, nvda: ethers.formatUnits(e.args.nvda, 18), santa: ethers.formatUnits(e.args.santaHeld, 18) }));
    const pot = ethers.parseUnits(sk.total, 18);
    if (!dry && pot < MIN_POT) throw new Error(`The Sack holds ${sk.total} NVDA. The drop waits until Pons pays the fees out (${sk.atPons} NVDA is waiting there).`);

    if (dry) {                                                     // the same transactions, simulated in one block
      const to = sackAddress(), from = elf || ethers.ZeroAddress, calls = [];
      if (!sk.token) calls.push({ from, to, data: SACK_I.encodeFunctionData('setToken', [l.ca]) });
      calls.push({ from, to, data: SACK_I.encodeFunctionData('drop', args) }, { from, to, data: SACK_I.encodeFunctionData('coal', [0n]) });
      const r = pot > 0n ? (await again(() => provider.send('eth_simulateV1', [{ blockStateCalls: [{ stateOverrides: { [from]: { balance: hex(10n ** 18n) } }, calls }] }, 'latest'])))[0].calls : [];
      const d = r.at(-2), c = r.at(-1);
      rec.gifts = d?.status === '0x1' ? giftsIn(d.logs) : [];
      rec.coal = { nvda: sk.coalPot, simulated: c?.status === '0x1' ? ethers.formatUnits(burnedIn(c.logs, l.ca), 18) : null, burned: null, tx: null, note: pot === 0n ? 'The sack is empty.' : [d, c].filter((x) => x && x.status !== '0x1').map((x) => x.error?.message).join(' · ') };
      rec.simulation = { ok: r.every((x) => x.status === '0x1'), gas: r.reduce((a, x) => a + parseInt(x.gasUsed), 0) };
    } else {
      // 2. gifts: one transaction, every amount computed by the contract
      const k = sackContract(w), gas = await again(() => k.drop.estimateGas(...args));
      const tx = await k.drop(...args, { gasLimit: (gas * 12n) / 10n }); rec.tx = tx.hash; log('drop sent', tx.hash);
      const rc = await again(() => provider.waitForTransaction(tx.hash, 1, 180_000)); if (rc?.status !== 1) throw new Error('The drop transaction failed: ' + tx.hash);
      rec.gifts = giftsIn(rc.logs).map((g) => ({ ...g, tx: tx.hash }));
      // 3. coal: NVDA -> $SANTA -> 0x…dEaD
      rec.coal = { nvda: sk.coalPot, burned: null, tx: null, note: '' };
      try {
        const out = await again(() => k.coal.staticCall(0n)), min = (out * (BPS - SLIPPAGE_BPS)) / BPS, cg = await again(() => k.coal.estimateGas(min));
        const ct = await k.coal(min, { gasLimit: (cg * 15n) / 10n + 100_000n }), cr = await ct.wait();
        rec.coal.tx = ct.hash; rec.coal.burned = ethers.formatUnits(burnedIn(cr.logs, l.ca), 18);
      } catch (e) { rec.coal.note = 'coal waits for the next drop: ' + String(e.shortMessage || e.message).slice(0, 120); log(rec.coal.note); }
    }
    const given = rec.gifts.reduce((a, g) => a + ethers.parseUnits(g.nvda, 18), 0n);
    rec.giftPot = ethers.formatUnits(given, 18); rec.left = ethers.formatUnits(ethers.parseUnits(sk.giftPot || '0', 18) - given, 18);
    if (!dry) { const all = read('drops.json', []); all.push(rec); write('drops.json', all); await takeSnapshot('after ' + rec.label).catch((e) => log('snapshot failed', e.message)); }
    else write('dryrun.json', rec);
    log(dry ? 'dry run' : 'drop', rec.n, 'total', rec.total, 'gifts', rec.gifts.length, 'coal', rec.coal?.burned || rec.coal?.simulated);
    return rec;
  } finally { running = false; }
}

// ---------------------------------------------------------------- the calendar
export function schedule(year = 2026) {
  const s = [];
  for (let d = 18; d <= 24; d++) s.push({ at: ptToUtc(year, 11, d, DROP_HOUR_PT), label: `Advent door ${d - 17} of 7` });
  s.push({ at: ptToUtc(year, 11, 25, DROP_HOUR_PT), label: 'The Big Drop' });
  let t = ptToUtc(year, 11, 27, DROP_HOUR_PT);                        // Sundays after Christmas, 9 PM PT
  for (let i = 0; i < 10; i++, t += 7 * 86_400_000) s.push({ at: t, label: 'Sunday stocking' });
  return s;
}
// a scheduled door counts as done once a live drop recorded its slot (the scheduled time), so a late drop never repeats
const WAIT = 6 * 3_600_000;          // the first drop never comes sooner than 6 h after the first snapshot, also when the launch is late
const firstAt = (nx) => { const s = read('holders.json', null); return nx && s?.snapAt && s.ca === tokenCa() && !read('drops.json', []).length ? Math.max(nx.at, Date.parse(s.snapAt) + WAIT) : nx?.at; };

/** Finds drops the contract did but drops.json misses (the server stopped between the transaction and the save). */
export async function syncDrops() {
  if (!sackAddress() || !tokenCa()) return 0;
  const n = Number(await again(() => sackContract().drops())), all = read('drops.json', []), have = new Set(all.map((d) => lc(d.tx)).filter(Boolean));
  if (have.size >= n) return 0;
  const st = read('holders.json', null), head = await again(() => provider.getBlockNumber()), T = (e) => SACK_I.getEvent(e).topicHash;
  const logs = await logsIn(sackAddress(), [[T('Dropped'), T('Coal'), T('Gift')]], st?.from || 0, head), P = logs.map((g) => ({ g, e: SACK_I.parseLog(g) })), U = (v) => ethers.formatUnits(v, 18);
  let added = 0;
  for (const { g, e } of P.filter((x) => x.e.name === 'Dropped' && !have.has(lc(x.g.transactionHash)))) {
    const ms = (await again(() => provider.getBlock(g.blockNumber))).timestamp * 1000, done = new Set(all.map((d) => d.slot)), s = schedule().filter((x) => x.at <= ms && ms < x.at + 86_400_000 && !done.has(new Date(x.at).toISOString())).at(-1);
    const gifts = P.filter((x) => x.e.name === 'Gift' && x.g.transactionHash === g.transactionHash).map(({ e: i }) => ({ a: i.args.to, nvda: U(i.args.nvda), santa: U(i.args.santaHeld), tx: g.transactionHash }));
    const next = P.find((x) => x.e.name === 'Dropped' && x.g.blockNumber > g.blockNumber)?.g.blockNumber || Infinity, c = P.find((x) => x.e.name === 'Coal' && x.g.blockNumber >= g.blockNumber && x.g.blockNumber < next);
    all.push({ n: all.length + 1, label: s?.label || 'Manual drop', slot: s ? new Date(s.at).toISOString() : null, at: new Date(ms).toISOString(), dry: false, tx: g.transactionHash, block: g.blockNumber - 1, total: U(e.args.nvda + e.args.leftForNext + (c?.e.args.nvda || 0n)), giftPot: U(e.args.nvda), left: U(e.args.leftForNext), gifts, niceCount: gifts.length, naughtyCount: null, coal: c ? { nvda: U(c.e.args.nvda), burned: U(c.e.args.santaBurned), tx: c.g.transactionHash, note: '' } : { nvda: '0', burned: null, tx: null, note: 'coal waits for the next drop' }, recovered: true });
    added++; log('drop found on chain and saved', g.transactionHash);
  }
  if (added) { write('drops.json', all); await takeSnapshot('after ' + all.at(-1).label); }
  return added;
}
export const nextDrop = () => { const done = new Set(read('drops.json', []).map((d) => d.slot).filter(Boolean)); return schedule().find((x) => x.at > Date.now() - (tokenCa() ? 86_400_000 : 0) && !done.has(new Date(x.at).toISOString())) || null; };

let ticking = false;
export function startScheduler() {
  setInterval(async () => {
    if (ticking || !tokenCa()) return; ticking = true;
    try {
      const st = await indexHolders();
      if (LIVE && elfWallet() && sackAddress()) { const l = await launch(); if (l && lc(l.feeRecipient) === lc(sackAddress())) await linkToken(l, elfWallet()); }
      await syncDrops();
      const nx = nextDrop();
      if (st && !st.snap && nx && Date.now() >= nx.at - 6 * 3_600_000) await takeSnapshot('6 h before ' + nx.label);
      if (nx && Date.now() >= firstAt(nx) && Date.now() < nx.at + 86_400_000) await drop({ label: nx.label, slot: new Date(nx.at).toISOString() });
    } catch (e) { log('tick error', e.message); } finally { ticking = false; }
  }, 60_000);
}

// ---------------------------------------------------------------- what the site shows
const short = (a) => a.slice(0, 6) + '…' + a.slice(-4);
export async function publicView() {
  const ca = tokenCa(), nx = nextDrop();
  const out = { ca, nvda: NVDA, coalContract: coalAddress(), live: LIVE, minHold: ethers.formatUnits(MIN_HOLD, 18), coalPct: Number(COAL_BPS) / 100, next: nx && { label: nx.label, at: new Date(firstAt(nx)).toISOString() }, schedule: schedule().slice(0, 8).map((x) => ({ label: x.label, at: new Date(x.at).toISOString() })) };
  out.sack = await sack().catch(() => null);
  out.drops = read('drops.json', []).slice(-20).reverse().map((d) => ({ n: d.n, label: d.label, at: d.at, total: d.total, giftPot: d.giftPot, gifts: d.gifts.length, nice: d.niceCount, naughty: d.naughtyCount, claimTx: d.claimTx, coal: d.coal, tx: d.tx, left: d.left, top: d.gifts.slice(0, 10).map((g) => ({ a: short(g.a), nvda: g.nvda, tx: g.tx })) }));
  if (ca) { const L = await lists({ cached: true }).catch(() => null); if (L) { out.nice = L.nice.slice(0, 40).map((h) => ({ a: short(h.a), santa: ethers.formatUnits(h.bal, 18) })); out.naughty = L.naughty.slice(0, 40).map((h) => ({ a: short(h.a) })); out.niceCount = L.nice.length; out.naughtyCount = L.naughty.length; out.snapAt = L.snapAt; } }
  return out;
}
export async function holderStatus(addr) {
  if (!ethers.isAddress(addr || '')) throw new Error('Paste a wallet address.');
  const a = lc(addr), L = await lists({ cached: true });
  const i = L.nice.findIndex((h) => h.a === a);
  if (i >= 0) return { list: 'nice', rank: i + 1, santa: ethers.formatUnits(L.nice[i].bal, 18) };
  if (L.naughty.some((h) => h.a === a)) return { list: 'naughty' };
  return { list: 'none', minHold: ethers.formatUnits(MIN_HOLD, 18) };
}

// ---------------------------------------------------------------- /proof: every claim on the site, checked live
const EXP = 'https://robinhoodchain.blockscout.com';
/** The chain's code must equal our compiled code; the only allowed difference is the SantaCoal address written in at deploy. */
const sameCode = (onchain, built, coal) => { const a = lc(onchain).slice(2), b = lc(built).slice(2), w = lc(coal).slice(2).padStart(64, '0'); if (!coal || a.length !== b.length) return false; let i = 0; while (i < a.length) { if (a[i] === b[i]) { i++; continue; } let k = i; while (k % 2 || (k > i - 64 && a.slice(k, k + 64) !== w)) k--; if (a.slice(k, k + 64) !== w || /[^0]/.test(b.slice(k, k + 64))) return false; i = k + 64; } return true; };
const vCache = {};
const verifiedAt = async (a) => { if (!a) return ''; if (vCache[a]) return vCache[a]; try { const j = await (await fetch('https://sourcify.dev/server/v2/contract/4663/' + a, { signal: AbortSignal.timeout(6000) })).json(); if (j.match) vCache[a] = j.match; return j.match || ''; } catch { return ''; } };
const SRC = process.env.SOURCE_URL || '';          // public GitHub repo, once it exists
let ghC = { at: 0, v: false };
const repoHas = async () => {          // compares the public repository with our own contract files
  if (!SRC || Date.now() - ghC.at < 600_000) return ghC.v;
  const raw = SRC.replace('github.com', 'raw.githubusercontent.com') + '/main/contracts/', norm = (t) => t.replace(/\r/g, '').trim();
  try { const r = await Promise.all(['SantaSack.sol', 'SantaCoal.sol'].map(async (f) => { const x = await fetch(raw + f, { signal: AbortSignal.timeout(6000) }); return x.ok && norm(await x.text()) === norm(fs.readFileSync(new URL('../contracts/' + f, import.meta.url), 'utf8')); })); ghC = { at: Date.now(), v: r.every(Boolean) }; } catch { ghC = { at: Date.now() - 540_000, v: ghC.v }; }
  return ghC.v;
};
export async function proof() {
  const ca = tokenCa(), out = [], add = (id, claim, status, evidence, link) => out.push({ id, claim, status, evidence, link: link || null });
  const sackAddr = sackAddress(), coal = coalAddress();
  let l = null; try { l = ca ? await launch() : null; } catch { l = null; }
  // 1 token
  if (!ca) add('token', 'The $SANTA contract is posted on this site', 'at-launch', 'Not launched yet. The CA appears here, on the Home page and in llms.txt the moment the owner posts it.');
  else { const code = await again(() => provider.getCode(ca)); add('token', 'The $SANTA contract is posted on this site', code.length > 2 ? 'live' : 'fail', code.length > 2 ? 'Contract code found at ' + ca : 'No contract at ' + ca, EXP + '/token/' + ca); }
  // 2 launch + pair
  if (!l) add('pons', 'Launched on Pons v3, paired with tokenized NVDA', ca ? 'fail' : 'at-launch', ca ? 'The Pons v3 factory has no launch for this CA.' : 'Checked against the Pons v3 factory 0x1342…4ced at launch.');
  else add('pons', 'Launched on Pons v3, paired with tokenized NVDA', lc(l.pair) === lc(NVDA) ? 'live' : 'fail', 'Pons v3 factory getLaunchedToken: pair token ' + l.pair + ', pool id ' + l.poolId, EXP + '/address/0x134216dE473810945cD63d6c874e7a5c42E64ced');
  // 3 fees go to the Sack
  if (!l) add('fees', "Every trade's creator fee goes to Santa's Sack", 'at-launch', 'At launch the Pons factory must list the Sack ' + (sackAddr ? sackAddr + ' ' : '') + 'as creatorFeeRecipient.', sackAddr ? EXP + '/address/' + sackAddr : null);
  else add('fees', "Every trade's creator fee goes to Santa's Sack", lc(l.feeRecipient) === lc(sackAddr) ? 'live' : 'fail', 'Factory creatorFeeRecipient = ' + l.feeRecipient + (lc(l.feeRecipient) === lc(sackAddr) ? ' (the Sack)' : ' (NOT the Sack ' + sackAddr + ')') + ', creator tax ' + (l.creatorTaxBps / 100) + '%', EXP + '/address/' + l.feeRecipient);
  // 4 sack balance
  if (!sackAddr) add('sack', "Santa's Sack is a contract with no withdraw function", 'at-launch', 'Not deployed yet. It is deployed before the token launches. Source: /contracts/SantaSack.sol');
  else {
    const sk = await sack().catch(() => null), code = await again(() => provider.getCode(sackAddr)), same = sameCode(code, SACK_JSON.deployed, coal);
    add('sack', "Santa's Sack is a contract with no withdraw function", same ? 'live' : 'fail', (same ? 'Bytecode matches the public source. Only these functions change anything: ' + SACK_JSON.abi.filter((x) => x.type === 'function' && !/view|pure/.test(x.stateMutability)).map((x) => x.name).join(', ') + '.' : 'Bytecode does NOT match the public source.') + (sk ? ' Holds ' + sk.nvda + ' NVDA, ' + sk.claimable + ' waiting at the Pons fee escrow, ' + sk.atPons + ' not paid out by Pons yet.' : ''), EXP + '/address/' + sackAddr);
    const v = await Promise.all([sackAddr, coal].map(verifiedAt));
    add('verified', 'SantaSack and SantaCoal are source-verified on Sourcify', v.every(Boolean) ? 'live' : 'pending', v.map((x, i) => (i ? 'SantaCoal' : 'SantaSack') + ': ' + (x || 'not verified yet')).join(', '), 'https://repo.sourcify.dev/4663/' + sackAddr);
  }
  // 5 SantaCoal
  if (!coal) add('coal', 'Coal is burned through SantaCoal, a contract with no owner', 'at-launch', 'Deployed before launch. Source: /contracts/SantaCoal.sol');
  else {
    const code = await again(() => provider.getCode(coal)), sels = ['0x8da5cb5b', '0xf2fde38b', '0x3659cfe6', '0x4f1ef286'];   // owner(), transferOwnership, upgradeTo, upgradeToAndCall
    const hasAdmin = sels.some((x) => code.includes(x.slice(2)));
    const mgr = await again(() => provider.call({ to: coal, data: '0x481c6a75' })).catch(() => '0x');   // manager()
    const ok = code.length > 2 && !hasAdmin && lc('0x' + mgr.slice(26)) === lc(POOL_MANAGER);
    add('coal', 'Coal is burned through SantaCoal, a contract with no owner', ok ? 'live' : 'fail', 'Code at ' + coal + (hasAdmin ? ' HAS admin functions' : ': no owner, no upgrade functions') + '; manager() = Uniswap v4 PoolManager ' + POOL_MANAGER, EXP + '/address/' + coal);
  }
  // 6 dev bag
  if (!l) add('devbag', 'The dev bag is burned', 'at-launch', 'Right after launch the deployer sends its whole balance to 0x…dEaD; the tx is linked on the Home page.');
  else { const bal = await again(() => new ethers.Contract(ca, ERC20, provider).balanceOf(l.deployer)); add('devbag', 'The dev bag is burned', bal === 0n ? 'live' : 'fail', 'Deployer ' + l.deployer + ' holds ' + ethers.formatUnits(bal, 18) + ' $SANTA', EXP + '/address/' + l.deployer); }
  // 7 drops
  const drops = read('drops.json', []).filter((d) => d.tx);         // a door with an empty Sack is not a drop
  if (!drops.length) add('drops', '80% of the fees go to holders as gifts, 20% is burned as coal', ca ? 'pending' : 'at-launch', 'First drop: ' + (nextDrop() ? new Date(nextDrop().at).toISOString() : '—') + ' (9 PM PT). Every gift and burn will be listed with its transaction.');
  else { const last = drops.at(-1), sent = last.gifts.filter((g) => g.tx).length; add('drops', '80% of the fees go to holders as gifts, 20% is burned as coal', 'live', drops.length + ' drops done. Last: ' + last.label + ', ' + last.giftPot + ' NVDA to ' + sent + ' wallets, coal ' + (last.coal?.burned || 0) + ' $SANTA.', last.coal?.tx ? EXP + '/tx/' + last.coal.tx : (last.gifts.find((g) => g.tx) ? EXP + '/tx/' + last.gifts.find((g) => g.tx).tx : null)); }
  // 8 anti-snipe
  const st = read('holders.json', null);
  add('snapshot', 'Gifts are weighted by the smaller of the balance at the last snapshot and at the drop', ca ? (st?.snapAt ? 'live' : 'pending') : 'at-launch', st?.snapAt ? 'Last snapshot ' + st.snapAt + ' at block ' + st.snapBlock + ' (' + Object.keys(st.snap || {}).length + ' wallets).' : 'Taken 6 h before Door 1, then right after every drop.');
  // 9 open source
  const gh = await repoHas();
  add('source', 'The engine, the site and both contracts are open source', gh ? 'live' : 'pending', gh ? 'SantaSack.sol and SantaCoal.sol in the public repository are identical to the ones this engine uses.' : 'Both contract sources are served here (/contracts/SantaSack.sol, /contracts/SantaCoal.sol). The public repository is being updated to this version.', SRC || '/contracts/SantaSack.sol');
  const live = out.filter((x) => x.status === 'live').length;
  return { checkedAt: new Date().toISOString(), live, total: out.length, claims: out };
}

// CLI: node santa.mjs status | lists | dry | drop
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('santa.mjs')) {
  const cmd = process.argv[2] || 'status';
  (async () => {
    if (cmd === 'status') console.log(JSON.stringify(await publicView(), null, 1));
    else if (cmd === 'lists') { const L = await lists(); console.log('nice', L.nice.length, 'naughty', L.naughty.length); }
    else if (cmd === 'dry') console.log(JSON.stringify(await drop({ label: 'Dry run', dry: true }), null, 1));
    else if (cmd === 'deploy') console.log(JSON.stringify(await deployContracts()));
    else if (cmd === 'drop') console.log(JSON.stringify(await drop({ label: process.argv[3] || 'Manual drop', dry: false }), null, 1));
  })().catch((e) => { console.error(e.message); process.exit(1); });
}
