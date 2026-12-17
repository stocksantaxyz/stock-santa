// Stock Santa engine ("Santa's Sack") for $SANTA on Pons v3, paired with tokenized NVDA on Robinhood Chain.
//
// How it works (every step is an onchain tx anyone can check):
//   1. The Sack wallet is the token's creator-fee recipient. Pons credits its creator fees (in NVDA) to the Pons fee
//      escrow; the engine claims them with claimToken(NVDA).
//   2. Every drop: 80% of the Sack's NVDA is gifted to the Nice list, pro rata to $SANTA held.
//      Nice = holds at least MIN_HOLD $SANTA, is a normal wallet (not a contract), and sent no $SANTA out since the
//      previous drop. Anyone who sold or moved $SANTA since the previous drop is on the Naughty list for this drop.
//   3. 20% is coal: it buys $SANTA on the Pons pool and every token bought goes straight to 0x…dEaD.
//   Advent drops Dec 18-24 at 9 PM PT (Oregon), the Big Drop Dec 25 9 PM PT, then every Sunday 9 PM PT.
//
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
const MIN_GIFT_UNITS = BigInt(process.env.MIN_GIFT_UNITS || '1000000000000'); // skip gifts below 0.000001 NVDA
const SLIPPAGE_BPS = 800n, BPS = 10_000n;
const MIN_GAS = ethers.parseEther(process.env.MIN_GAS_ETH || '0.0003');           // ETH the Sack keeps for gas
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
const sackWallet = () => (process.env.SACK_KEY ? new ethers.Wallet(process.env.SACK_KEY, provider) : null);
export const sackAddress = () => (sackWallet()?.address || process.env.SACK_ADDRESS || '');

const ERC20 = ['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)', 'function approve(address,uint256) returns (bool)', 'function allowance(address,address) view returns (uint256)', 'function decimals() view returns (uint8)', 'function symbol() view returns (string)'];
const ESCROW = ['function balanceOfToken(address token, address account) view returns (uint256)', 'function claimToken(address token)'];
const FACTORY_ABI = ['function getLaunchedToken(address token) view returns (tuple(address token, address curve, address deployer, address creatorFeeRecipient, address pairToken, uint256 graduationThreshold, uint24 poolFee, int24 tickSpacing, uint16 creatorTaxBps, bool buybackEnabled, uint8 phase, uint256 sweptQuote, uint256 sweptTokens, uint256 sweptAt, bool exists))', 'function hookOf(address token) view returns (address)'];
const coder = ethers.AbiCoder.defaultAbiCoder();

const busy = (e) => /429|too many|rate|timeout|ECONNRESET|socket hang up|503|502|SERVER_ERROR/i.test(String(e?.code) + ' ' + String(e?.message || e?.shortMessage || ''));
async function again(fn, tries = 6) {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (e) {
      if (['CALL_EXCEPTION', 'INSUFFICIENT_FUNDS', 'NONCE_EXPIRED'].includes(e.code) || i >= tries) throw e;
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
async function isContract(a) {
  if (codeCache[a] !== undefined) return codeCache[a];
  const c = await again(() => provider.getCode(a)); codeCache[a] = c.length > 2; write('codecache.json', codeCache); return codeCache[a];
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
  const skip = new Set([DEAD, ethers.ZeroAddress, POOL_MANAGER, ROUTER, FEE_ESCROW, coalAddress(), l.hook, l.ca, NVDA, sackAddress(), l.feeRecipient].filter(Boolean).map(lc));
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

// ---------------------------------------------------------------- the Sack
export async function sack() {
  const who = sackAddress(); if (!who) return { address: '', nvda: '0', claimable: '0' };
  const n = new ethers.Contract(NVDA, ERC20, provider), e = new ethers.Contract(FEE_ESCROW, ESCROW, provider);
  const [bal, cl, eth] = await Promise.all([again(() => n.balanceOf(who)), again(() => e.balanceOfToken(NVDA, who)).catch(() => 0n), again(() => provider.getBalance(who))]);
  return { address: who, nvda: ethers.formatUnits(bal, 18), claimable: ethers.formatUnits(cl, 18), total: ethers.formatUnits(bal + cl, 18), eth: ethers.formatEther(eth) };
}

// ---------------------------------------------------------------- coal: buy $SANTA with NVDA, every token to 0x…dEaD
// Pons' router can't take an ERC20 quote token, so coal goes through our own SantaCoal contract (contracts/SantaCoal.sol):
// it swaps directly on the Uniswap v4 PoolManager and sends the whole output to 0x…dEaD. No owner, holds nothing.
const COAL_JSON = JSON.parse(fs.readFileSync(new URL('../contracts/SantaCoal.json', import.meta.url)));
const COAL_I = new ethers.Interface(COAL_JSON.abi);
export const coalAddress = () => (ethers.isAddress(process.env.SANTA_COAL || '') ? ethers.getAddress(process.env.SANTA_COAL) : '');
const keyTuple = (l) => [l.key.currency0, l.key.currency1, l.key.fee, l.key.tickSpacing, l.key.hooks];
const burnedIn = (logs, ca) => (logs || []).filter((g) => lc(g.address) === lc(ca) && g.topics[0] === TRANSFER && lc(g.topics[2]).endsWith(lc(DEAD).slice(2))).reduce((a, g) => a + BigInt(g.data), 0n);

/** Dry run of approve + coal from the Sack (deploys SantaCoal inside the simulation if it isn't deployed yet). */
async function simulateCoal(from, l, amountIn) {
  try {
    const e20 = new ethers.Interface(ERC20), calls = [];
    let coal = coalAddress();
    if (!coal) {
      coal = ethers.getCreateAddress({ from, nonce: await provider.getTransactionCount(from) });
      calls.push({ from, data: COAL_JSON.bytecode + coder.encode(['address'], [POOL_MANAGER]).slice(2), gas: hex(15_000_000) });
    }
    calls.push({ from, to: NVDA, data: e20.encodeFunctionData('approve', [coal, amountIn]) });
    calls.push({ from, to: coal, data: COAL_I.encodeFunctionData('coal', [keyTuple(l), NVDA, amountIn, 0n]), gas: hex(3_000_000) });
    const r = await provider.send('eth_simulateV1', [{ blockStateCalls: [{ stateOverrides: { [from]: { balance: hex(10n ** 18n) } }, calls }] }, 'latest']);
    const c = r?.[0]?.calls?.at(-1); if (!c) return null;
    return { ok: c.status === '0x1', toDead: burnedIn(c.logs, l.ca), gas: BigInt(c.gasUsed || 0), error: c.error?.message || '' };
  } catch (e) { return { ok: false, toDead: 0n, gas: 0n, error: e.message }; }
}

/** Runs the whole drop as one simulated block from the Sack (nothing is sent) and reports every step. */
async function simulateDrop(from, l, { claimable, gifts, coalIn }) {
  const e20 = new ethers.Interface(ERC20), esc = new ethers.Interface(ESCROW), calls = [], steps = [];
  if (claimable > 0n) { calls.push({ from, to: FEE_ESCROW, data: esc.encodeFunctionData('claimToken', [NVDA]) }); steps.push('claim'); }
  const sample = gifts.slice(0, 25);   // a representative sample keeps one simulated block small enough for the public RPC
  for (const g of sample) { calls.push({ from, to: NVDA, data: e20.encodeFunctionData('transfer', [g.a, ethers.parseUnits(g.nvda, 18)]) }); steps.push('gift ' + g.a.slice(0, 8)); }
  if (coalIn > 0n) {
    let coal = coalAddress();
    if (!coal) { coal = ethers.getCreateAddress({ from, nonce: (await again(() => provider.getTransactionCount(from))) + calls.length }); calls.push({ from, data: COAL_JSON.bytecode + coder.encode(['address'], [POOL_MANAGER]).slice(2), gas: hex(15_000_000) }); steps.push('deploy SantaCoal'); }
    calls.push({ from, to: NVDA, data: e20.encodeFunctionData('approve', [coal, coalIn]) }); steps.push('approve coal');
    calls.push({ from, to: coal, data: COAL_I.encodeFunctionData('coal', [keyTuple(l), NVDA, coalIn, 0n]), gas: hex(3_000_000) }); steps.push('coal');
  }
  if (!calls.length) return { ok: true, steps: [], note: 'nothing to send' };
  // gifts are sent in order; when the claim is part of the drop, the transfers run on the claimed balance
  const r = await again(() => provider.send('eth_simulateV1', [{ blockStateCalls: [{ stateOverrides: { [from]: { balance: hex(10n ** 18n) } }, calls }] }, 'latest']));
  const res = r[0].calls.map((c, i) => ({ step: steps[i], ok: c.status === '0x1', gas: parseInt(c.gasUsed), error: c.error?.message || '' }));
  const last = r[0].calls.at(-1); if (process.env.SANTA_DEBUG) console.log('sim last', last.status, last.returnData, (last.logs || []).length);
  let burned = 0n;
  if (coalIn > 0n && last.status === '0x1') { try { burned = BigInt(last.returnData); } catch { burned = burnedIn(last.logs, l.ca); } }
  return { ok: res.every((x) => x.ok), steps: res, simulatedGifts: sample.length, totalGifts: gifts.length, burned: ethers.formatUnits(burned, 18), gas: res.reduce((a, x) => a + x.gas, 0) };
}

/** Deploys SantaCoal from the Sack wallet once (node santa.mjs deploy-coal). */
export async function deployCoal() {
  const w = sackWallet(); if (!w) throw new Error('Set SACK_KEY first.');
  const f = new ethers.ContractFactory(COAL_JSON.abi, COAL_JSON.bytecode, w);
  const c = await f.deploy(POOL_MANAGER); await c.waitForDeployment();
  return { address: await c.getAddress(), tx: c.deploymentTransaction().hash };
}

// ---------------------------------------------------------------- one drop
let running = false;
export const _coal = { simulateCoal: (...a) => simulateCoal(...a), simulateDrop: (...a) => simulateDrop(...a) };
export async function drop({ label, slot = null, dry = !LIVE } = {}) {
  if (running) throw new Error('A drop is already running.');
  running = true;
  try {
    const l = await launch(); if (!l) throw new Error('Post the CA first.');
    if (lc(l.pair) !== lc(NVDA)) throw new Error(`This launch is paired with ${l.pair}, not NVDA.`);
    const w = sackWallet();
    if (!dry && !w) throw new Error('SACK_KEY is not set, so the engine can only do dry runs.');
    if (w && lc(l.feeRecipient) !== lc(w.address)) log(`warning: creator fees go to ${l.feeRecipient}, not the Sack ${w.address}`);
    if (!dry && (await provider.getBalance(w.address)) < MIN_GAS) throw new Error(`The Sack has less than ${ethers.formatEther(MIN_GAS)} ETH for gas. Top it up; the drop keeps retrying for 24 hours.`);
    const n = new ethers.Contract(NVDA, ERC20, w || provider), esc = new ethers.Contract(FEE_ESCROW, ESCROW, w || provider);
    const rec = { n: read('drops.json', []).length + 1, label: label || 'Drop', slot, at: new Date().toISOString(), dry, claimTx: null, gifts: [], coal: null };
    const who = sackAddress();

    // 1. claim the creator fees Pons credited to the Sack
    const claimable = who ? await again(() => esc.balanceOfToken(NVDA, who)).catch(() => 0n) : 0n;
    if (claimable > 0n && !dry) { const tx = await esc.claimToken(NVDA); await tx.wait(); rec.claimTx = tx.hash; log('claimed', ethers.formatUnits(claimable, 18), 'NVDA', tx.hash); }
    const total = who ? (dry ? (await again(() => n.balanceOf(who))) + claimable : await again(() => n.balanceOf(who))) : 0n;
    rec.claimed = ethers.formatUnits(claimable, 18); rec.total = ethers.formatUnits(total, 18);

    // 2. lists and the split
    const L = await lists();
    rec.block = L.indexedTo; rec.niceCount = L.nice.length; rec.naughtyCount = L.naughty.length;
    const coalIn = (total * COAL_BPS) / BPS, giftPot = total - coalIn;
    const nice = L.nice.slice(0, MAX_RECIPIENTS), weight = nice.reduce((a, h) => a + h.bal, 0n);
    rec.giftPot = ethers.formatUnits(giftPot, 18); rec.coalIn = ethers.formatUnits(coalIn, 18);

    // 3. gifts, pro rata to $SANTA held
    if (giftPot > 0n && weight > 0n) {
      let nonce = w ? await provider.getTransactionCount(w.address, 'pending') : 0;
      for (const h of nice) {
        const amt = (giftPot * h.bal) / weight; if (amt < MIN_GIFT_UNITS) continue;
        const g = { a: ethers.getAddress(h.a), nvda: ethers.formatUnits(amt, 18), santa: ethers.formatUnits(h.bal, 18), tx: null };
        if (!dry) {
          for (let k = 1; k <= 3 && !g.tx; k++) {
            try { const tx = await n.transfer(h.a, amt, { nonce }); nonce++; g.tx = tx.hash; await again(() => provider.waitForTransaction(tx.hash, 1, 120_000)); delete g.error; }
            catch (e) {
              g.error = String(e.shortMessage || e.message).slice(0, 120);
              nonce = await again(() => provider.getTransactionCount(w.address, 'pending'));
              if (!busy(e)) break;
              await new Promise((r) => setTimeout(r, 4000 * k));
            }
          }
          if (g.error) log('gift failed', h.a, g.error);
        }
        rec.gifts.push(g);
      }
    }

    // 4. coal: NVDA -> $SANTA -> 0x…dEaD (through SantaCoal)
    if (coalIn > 0n) {
      const sim = who ? await simulateCoal(who, l, coalIn) : null;
      rec.coal = { nvda: rec.coalIn, simulated: sim ? ethers.formatUnits(sim.toDead, 18) : null, burned: null, tx: null, note: sim && !sim.ok ? String(sim.error).slice(0, 160) : '' };
      const coal = coalAddress();
      if (!dry && !coal) rec.coal.note = 'coal skipped: SantaCoal is not deployed yet (node santa.mjs deploy-coal)';
      else if (!dry && sim?.ok && sim.toDead > 0n) {
        if ((await n.allowance(w.address, coal)) < coalIn) await (await n.approve(coal, coalIn)).wait();
        const min = (sim.toDead * (BPS - SLIPPAGE_BPS)) / BPS;
        const tx = await new ethers.Contract(coal, COAL_JSON.abi, w).coal(keyTuple(l), NVDA, coalIn, min, { gasLimit: (sim.gas * 13n) / 10n + 60_000n });
        const r = await tx.wait(); rec.coal.tx = tx.hash; rec.coal.burned = ethers.formatUnits(burnedIn(r.logs, l.ca), 18);
      } else if (!dry) rec.coal.note ||= 'coal skipped: the dry run did not pass, the NVDA stays in the Sack for the next drop';
    }

    if (dry && who) {
      const sim = await simulateDrop(who, l, { claimable, gifts: rec.gifts, coalIn }).catch((e) => ({ ok: false, steps: [], error: e.message }));
      rec.simulation = sim;
    }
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
export const nextDrop = () => { const done = new Set(read('drops.json', []).map((d) => d.slot).filter(Boolean)); return schedule().find((x) => x.at > Date.now() - 86_400_000 && !done.has(new Date(x.at).toISOString())) || null; };

let ticking = false;
export function startScheduler() {
  setInterval(async () => {
    if (ticking || !tokenCa()) return; ticking = true;
    try {
      const st = await indexHolders();
      const nx = nextDrop();
      if (st && !st.snap && nx && Date.now() >= nx.at - 6 * 3_600_000) await takeSnapshot('6 h before ' + nx.label);
      if (nx && Date.now() >= nx.at && Date.now() < nx.at + 86_400_000) await drop({ label: nx.label, slot: new Date(nx.at).toISOString() });
    } catch (e) { log('tick error', e.message); } finally { ticking = false; }
  }, 60_000);
}

// ---------------------------------------------------------------- what the site shows
const short = (a) => a.slice(0, 6) + '…' + a.slice(-4);
export async function publicView() {
  const ca = tokenCa(), nx = nextDrop();
  const out = { ca, nvda: NVDA, coalContract: coalAddress(), live: LIVE, minHold: ethers.formatUnits(MIN_HOLD, 18), coalPct: Number(COAL_BPS) / 100, next: nx && { label: nx.label, at: new Date(nx.at).toISOString() }, schedule: schedule().slice(0, 8).map((x) => ({ label: x.label, at: new Date(x.at).toISOString() })) };
  out.sack = await sack().catch(() => null);
  out.drops = read('drops.json', []).slice(-20).reverse().map((d) => ({ n: d.n, label: d.label, at: d.at, total: d.total, giftPot: d.giftPot, gifts: d.gifts.length, nice: d.niceCount, naughty: d.naughtyCount, claimTx: d.claimTx, coal: d.coal, top: d.gifts.slice(0, 10).map((g) => ({ a: short(g.a), nvda: g.nvda, tx: g.tx })) }));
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
const SRC = process.env.SOURCE_URL || '';          // public GitHub repo, once it exists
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
  if (!l) add('fees', "Every trade's creator fee goes to Santa's Sack", 'at-launch', 'At launch the factory must list the Sack ' + (sackAddr || '') + ' as creatorFeeRecipient.', sackAddr ? EXP + '/address/' + sackAddr : null);
  else add('fees', "Every trade's creator fee goes to Santa's Sack", lc(l.feeRecipient) === lc(sackAddr) ? 'live' : 'fail', 'Factory creatorFeeRecipient = ' + l.feeRecipient + (lc(l.feeRecipient) === lc(sackAddr) ? ' (the Sack)' : ' (NOT the Sack ' + sackAddr + ')') + ', creator tax ' + (l.creatorTaxBps / 100) + '%', EXP + '/address/' + l.feeRecipient);
  // 4 sack balance
  const sk = await sack().catch(() => null);
  if (sk && sackAddr) add('sack', "Santa's Sack is a public wallet", 'live', 'Holds ' + sk.nvda + ' NVDA, ' + sk.claimable + ' NVDA waiting at the Pons fee escrow, ' + sk.eth + ' ETH for gas.', EXP + '/address/' + sackAddr);
  // 5 SantaCoal
  if (!coal) add('coal', 'Coal is burned through SantaCoal, a contract with no owner', 'at-launch', 'Deployed from the Sack before the first drop. Source: /contracts/SantaCoal.sol');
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
  const drops = read('drops.json', []);
  if (!drops.length) add('drops', 'Each drop gifts 80% of the sack to the Nice list and burns 20% as coal', ca ? 'pending' : 'at-launch', 'First drop: ' + (nextDrop() ? new Date(nextDrop().at).toISOString() : '—') + ' (9 PM PT). Every gift and burn will be listed with its transaction.');
  else { const last = drops.at(-1), sent = last.gifts.filter((g) => g.tx).length; add('drops', 'Each drop gifts 80% of the sack to the Nice list and burns 20% as coal', 'live', drops.length + ' drops done. Last: ' + last.label + ', ' + last.giftPot + ' NVDA to ' + sent + ' wallets, coal ' + (last.coal?.burned || 0) + ' $SANTA.', last.coal?.tx ? EXP + '/tx/' + last.coal.tx : (last.gifts.find((g) => g.tx) ? EXP + '/tx/' + last.gifts.find((g) => g.tx).tx : null)); }
  // 8 anti-snipe
  const st = read('holders.json', null);
  add('snapshot', 'Gifts are weighted by the smaller of the balance at the last snapshot and at the drop', ca ? (st?.snapAt ? 'live' : 'pending') : 'at-launch', st?.snapAt ? 'Last snapshot ' + st.snapAt + ' at block ' + st.snapBlock + ' (' + Object.keys(st.snap || {}).length + ' wallets).' : 'Taken 6 h before Door 1, then right after every drop.');
  // 9 open source
  add('source', 'The engine, the site and SantaCoal are open source', SRC ? 'live' : 'pending', SRC ? 'Public repository: ' + SRC : 'Engine and contract source are served on this site (/contracts/SantaCoal.sol); the public repository link appears here when it is published.', SRC || '/contracts/SantaCoal.sol');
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
    else if (cmd === 'deploy-coal') console.log(JSON.stringify(await deployCoal()));
    else if (cmd === 'drop') console.log(JSON.stringify(await drop({ label: process.argv[3] || 'Manual drop', dry: false }), null, 1));
  })().catch((e) => { console.error(e.message); process.exit(1); });
}
