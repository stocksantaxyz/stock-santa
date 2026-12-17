// Stock Santa owner panel: post the CA on the site, burn the dev bag, and preview or run a Santa's Sack drop.
// and burn the whole dev bag. The server never holds a key: it builds each transaction, the owner's wallet signs and sends
// it, and the server reads the receipt so only what really reached 0x…dEaD is recorded.
// Sign-in: the owner wallet signs a one-time message (free). OWNER_WALLETS (comma list) is the allowlist; when empty, the
// first wallet that connects and signs claims the panel (saved in owner.json).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ethers } from 'ethers';
// Pons v3 factory, Uniswap v4 PoolManager and the Pons Universal Router on Robinhood Chain (same route as the live MISTKEEP panel)
const FACTORY = '0x134216dE473810945cD63d6c874e7a5c42E64ced';
const POOL_MANAGER = '0x8366a39CC670B4001A1121B8F6A443A643e40951';
const ROUTER = '0x8876789976dEcBfCbBbe364623C63652db8C0904';
const DEAD = '0x000000000000000000000000000000000000dEaD';
const FACTORY_ABI = [
  'function getLaunchedToken(address token) view returns (tuple(address token, address curve, address deployer, address creatorFeeRecipient, address pairToken, uint256 graduationThreshold, uint24 poolFee, int24 tickSpacing, uint16 creatorTaxBps, bool buybackEnabled, uint8 phase, uint256 sweptQuote, uint256 sweptTokens, uint256 sweptAt, bool exists))',
  'function hookOf(address token) view returns (address)',
];
const HOOK_ABI = [
  'function launches(bytes32 poolId) view returns (bool registered, bool memecoinIsCurrency0, address memecoin, address quoteToken, address creator, address buybackCreatorRecipient, uint16 creatorTaxBps, uint16 protocolFeeShareBps, uint16 buybackBurnBps, uint16 hookFeeBps, uint16 maxInternalPriceImpactBps, bool buybackEnabled, uint64 buybackVestingSeconds)',
  'function currentSnipeTaxBps(bytes32 poolId, bool zeroForOne) view returns (uint256)',
];

const DIR = process.env.PANEL_DIR || process.env.SANTA_DIR || '/var/lib/stocksanta';
const SITE = process.env.SITE_DIR || '/var/www/stocksanta';
fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch { return d; } };
const write = (f, v) => { const p = path.join(DIR, f), tmp = `${p}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(v, null, 1), { mode: 0o600 }); fs.renameSync(tmp, p); };

const SYMBOL = 'SANTA';
const X_URL = process.env.X_URL || 'https://x.com/';
const RPC = process.env.PANEL_RPC || 'https://rpc.mainnet.chain.robinhood.com';
const provider = new ethers.JsonRpcProvider(RPC, 4663, { staticNetwork: true, cacheTimeout: -1, pollingInterval: 500 });
export const EXPLORER = 'https://robinhoodchain.blockscout.com';
const BPS = 10_000n, SLIPPAGE_BPS = 500n;
const MAX_USD = Number(process.env.BURN_MAX_USD || 500);
const ERC20 = ['function balanceOf(address) view returns (uint256)', 'function transfer(address to, uint256 amount) returns (bool)', 'function symbol() view returns (string)', 'function decimals() view returns (uint8)'];
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a || ''));
const lc = (a) => String(a || '').toLowerCase();
const hex = (n) => '0x' + BigInt(n).toString(16);
const TRANSFER = ethers.id('Transfer(address,address,uint256)');
const isDead = (topic) => lc(topic).endsWith(DEAD.slice(2).toLowerCase());
const short = (a) => a.slice(0, 6) + '…' + a.slice(-4);

async function again(fn, tries = 5) {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (e) {
      if (['CALL_EXCEPTION', 'INSUFFICIENT_FUNDS'].includes(e.code)) throw e;
      if (i >= tries) throw new Error(`Robinhood Chain's RPC is busy (${e.shortMessage || e.message}). Try again in a minute.`);
      await new Promise((r) => setTimeout(r, 1200 * i));
    }
  }
}

// ---------------------------------------------------------------- sign in with the owner wallet
export const ownerWallets = () => {
  const env = (process.env.OWNER_WALLETS || '').split(',').map((x) => x.trim().toLowerCase()).filter(isAddr);
  if (env.length) return env;
  const o = read('owner.json', null); return o && isAddr(o.wallet) ? [lc(o.wallet)] : [];
};
export const claimOpen = () => ownerWallets().length === 0;
const nonces = new Map(), SESSION_MS = 12 * 3600_000;
const tokHash = (t) => crypto.createHash('sha256').update(String(t || '')).digest('hex');
const sessions = new Map(Object.entries(read('sessions.json', {})).filter(([, v]) => v && v.exp > Date.now()));
const saveSessions = () => write('sessions.json', Object.fromEntries(sessions));
export function authNonce(wallet) {
  if (!isAddr(wallet)) throw new Error('Connect a wallet first.');
  if (!claimOpen() && !ownerWallets().includes(lc(wallet))) throw new Error(`This wallet (${ethers.getAddress(wallet)}) is not the owner of this panel. Switch to the owner wallet in your wallet app and connect again.`);
  for (const [k, v] of nonces) if (v.exp < Date.now()) nonces.delete(k);
  if (nonces.size > 500) nonces.clear();
  const nonce = crypto.randomBytes(16).toString('hex');
  const message = `Stock Santa owner panel\n\n${claimOpen() ? 'Claim this panel: this wallet becomes its only owner.\n' : ''}Sign in as ${ethers.getAddress(wallet)}.\nThis signature is free and sends nothing.\n\nNonce: ${nonce}\nIssued: ${new Date().toISOString()}`;
  nonces.set(nonce, { wallet: lc(wallet), message, exp: Date.now() + 5 * 60_000 });
  return { nonce, message, claim: claimOpen() };
}
export function authVerify(wallet, nonce, signature) {
  const n = nonces.get(String(nonce || '')); nonces.delete(String(nonce || ''));
  if (!n || n.exp < Date.now() || n.wallet !== lc(wallet)) throw new Error('The sign-in request expired. Try again.');
  let who = ''; try { who = lc(ethers.verifyMessage(n.message, String(signature || ''))); } catch { /* bad signature */ }
  if (who !== n.wallet) throw new Error('That signature does not match the wallet.');
  if (claimOpen()) { write('owner.json', { wallet: who, claimedAt: new Date().toISOString() }); log('ok', `Panel claimed by ${ethers.getAddress(who)}`); }
  if (!ownerWallets().includes(who)) throw new Error('This wallet is not the owner of this panel.');
  for (const [k, v] of sessions) if (v.exp < Date.now()) sessions.delete(k);
  const token = 's.' + crypto.randomBytes(32).toString('hex');
  sessions.set(tokHash(token), { wallet: who, exp: Date.now() + SESSION_MS }); saveSessions();
  log('info', `Owner signed in: ${ethers.getAddress(who)}`);
  return { token, wallet: ethers.getAddress(who), expires: new Date(Date.now() + SESSION_MS).toISOString() };
}
export const sessionOk = (token) => { const v = sessions.get(tokHash(token)); return !!v && v.exp > Date.now() && ownerWallets().includes(v.wallet); };
export const sessionWallet = (token) => sessions.get(tokHash(token))?.wallet || '';

// ---------------------------------------------------------------- log, history
let logs = read('log.json', []);
function log(level, text) { logs = [{ t: new Date().toISOString(), level, text }, ...logs].slice(0, 120); write('log.json', logs); console.log(`[panel] ${level} ${text}`); }
const history = () => read('history.json', []);
const sameCa = (a, b) => !!a && !!b && lc(a) === lc(b);
const doneFor = (ca) => history().filter((h) => h.status === 'done' && +h.burned > 0 && sameCa(h.ca, ca));
function record(entry) { const h = history(); h.unshift({ id: crypto.randomBytes(5).toString('hex'), t: new Date().toISOString(), ca: tokenConfig().ca, ...entry }); write('history.json', h.slice(0, 500)); return h[0]; }

// ---------------------------------------------------------------- ETH price
let ethUsdCache = { at: 0, v: 0 };
async function ethUsd() {
  if (Date.now() - ethUsdCache.at < 60_000 && ethUsdCache.v) return ethUsdCache.v;
  for (const [url, pick] of [['https://api.coinbase.com/v2/prices/ETH-USD/spot', (j) => +j.data.amount], ['https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=usd', (j) => +j.ethereum.usd]]) {
    try { const v = pick(await (await fetch(url, { signal: AbortSignal.timeout(6000) })).json()); if (v > 0) { ethUsdCache = { at: Date.now(), v }; return v; } } catch { /* next source */ }
  }
  if (ethUsdCache.v) return ethUsdCache.v;
  throw new Error('Could not read the ETH price. Try again in a minute.');
}
const usdIn = (v) => { const n = Number(String(v ?? '').trim().replace(/^\$/, '').replace(',', '.')); if (!(n > 0)) throw new Error('Enter an amount in dollars, for example 10.'); return n; };

// ---------------------------------------------------------------- Pons v3 pool
const coder = ethers.AbiCoder.defaultAbiCoder();
const poolIdOf = (k) => ethers.keccak256(coder.encode(['address', 'address', 'uint24', 'int24', 'address'], [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks]));
/** A Pons v3 launch: the pool key sorts the quote token and the memecoin by address (Uniswap v4 rule). */
export async function launchOf(token) {
  const f = new ethers.Contract(FACTORY, FACTORY_ABI, provider);
  const l = await f.getLaunchedToken(token);
  if (!l?.exists) return null;
  const hook = await f.hookOf(token);
  const t = ethers.getAddress(token), q = ethers.getAddress(l.pairToken);
  const [c0, c1] = q.toLowerCase() < t.toLowerCase() ? [q, t] : [t, q];
  const key = { currency0: c0, currency1: c1, fee: Number(l.poolFee), tickSpacing: Number(l.tickSpacing), hooks: hook };
  return { pairToken: l.pairToken, deployer: l.deployer, key, poolId: poolIdOf(key) };
}
/** Universal Router V4_SWAP: SWAP_EXACT_IN_SINGLE, SETTLE_ALL (pay ETH), TAKE (every token bought goes straight to 0x…dEaD). */
function buyToDead(key, amountIn, min) {
  const k = [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks];
  const swap = coder.encode(['tuple(tuple(address,address,uint24,int24,address),bool,uint128,uint128,bytes)'], [[k, true, amountIn, min, '0x']]);
  const input = coder.encode(['bytes', 'bytes[]'], ['0x060c0e', [swap, coder.encode(['address', 'uint256'], [ethers.ZeroAddress, amountIn]), coder.encode(['address', 'address', 'uint256'], [key.currency1, DEAD, 0n])]]);
  return new ethers.Interface(['function execute(bytes commands, bytes[] inputs, uint256 deadline) payable']).encodeFunctionData('execute', ['0x10', [input], Math.floor(Date.now() / 1000) + 600]);
}

// ---------------------------------------------------------------- the CA on the site
export const tokenConfig = () => ({ ca: '', symbol: SYMBOL, pool: null, ...read('token.json', {}) });
function siteWrite(f, s) { const p = path.join(SITE, f), tmp = `${p}.panel.tmp`; fs.writeFileSync(tmp, s); fs.chmodSync(tmp, 0o644); fs.renameSync(tmp, p); }
const buyLink = (ca) => 'https://ponsfamily.com/launchpad/' + ca;
/** Puts the CA (or nothing) into config.js, which drives the CA button and every Buy button, and into llms.txt's Token line. */
function applyCaToSite(ca) {
  const cfgPath = path.join(SITE, 'config.js'), llmsPath = path.join(SITE, 'llms.txt');
  const cfg = fs.readFileSync(cfgPath, 'utf8');
  if (!/ca:\s*'[^']*'/.test(cfg)) throw new Error('config.js on the site has no ca field. Nothing was changed.');
  const L = fs.readFileSync(llmsPath, 'utf8').split('\n'), i = L.findIndex((x) => x.startsWith('- Token:'));
  if (i < 0) throw new Error('llms.txt on the site has no "- Token:" line. Nothing was changed.');
  L[i] = ca ? `- Token: LAUNCHED. Contract address (CA): ${ca} on Robinhood Chain. Only trust this CA. Buy: ${buyLink(ca)}`
            : '- Token: the contract address is being updated. Only trust the CA posted by ' + X_URL;
  siteWrite('config.js', cfg.replace(/ca:\s*'[^']*'/, `ca: '${ca}'`)); siteWrite('llms.txt', L.join('\n'));
}
export async function saveToken({ ca }) {
  const c = String(ca ?? '').trim(); const out = { ...tokenConfig() };
  const warns = [];
  if (c === '') { out.ca = ''; out.pool = null; }
  else {
    if (!ethers.isAddress(c)) throw new Error('That is not a contract address.');
    const addr = ethers.getAddress(c), tok = new ethers.Contract(addr, ERC20, provider);
    const code = await again(() => provider.getCode(addr), 3);
    if (code === '0x') throw new Error('There is no contract at that address on Robinhood Chain. Check the CA.');
    const sym = await again(() => tok.symbol(), 3).catch(() => '');
    if (sym && sym.replace(/^\$/, '').toUpperCase() !== SYMBOL) warns.push(`This token's ticker is "${sym}", not ${SYMBOL}.`);
    const l = await Promise.race([again(() => launchOf(addr), 3).catch(() => null), new Promise((r) => setTimeout(() => r(undefined), 20_000))]);
    if (l === undefined) warns.push('The chain was slow, so the Pons launch was not checked yet; it is looked up again on the first buyback.');
    else if (!l) warns.push('The Pons v3 factory has no launch for this address, so Buy back and burn will not work for it.');
    else if (l.pairToken.toLowerCase() !== '0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec') warns.push(`This launch is paired with ${l.pairToken}, not tokenized NVDA, so Santa's Sack drops will not run for it.`);
    if (addr !== out.ca) out.at = new Date().toISOString();
    out.ca = addr; out.pool = l ? { poolId: l.poolId, hooks: l.key.hooks } : null;
  }
  applyCaToSite(out.ca);
  write('token.json', out);
  log('info', `CA set: ${out.ca || '(none)'}${out.pool ? ' · Pons pool ' + short(out.pool.poolId) : ''}`);
  return { config: out, warn: warns.length ? 'Posted. ' + warns.join(' ') : null };
}

// ---------------------------------------------------------------- buy back and burn
/** Runs the transaction on the latest block (ETH lent to the wallet) and returns { ok, toDead, gas, error }. */
async function simulate(from, to, data, value, token) {
  try {
    const r = await provider.send('eth_simulateV1', [{ blockStateCalls: [{ stateOverrides: { [from]: { balance: hex(value + 10n ** 18n) } }, calls: [{ from, to, data, value: hex(value) }] }] }, 'latest']);
    const c = r?.[0]?.calls?.[0]; if (!c) return null;
    const toDead = (c.logs || []).filter((g) => lc(g.address) === lc(token) && g.topics[0] === TRANSFER && isDead(g.topics[2])).reduce((a, g) => a + BigInt(g.data), 0n);
    return { ok: c.status === '0x1', toDead, gas: BigInt(c.gasUsed || 0), error: c.error?.message ? String(c.error.message).slice(0, 160) : '' };
  } catch { return null; }
}
/** A buy on the Pons pool, paid in ETH, whose tokens all go to 0x…dEaD in the same transaction; for the owner's wallet to sign. */
async function ownerBuyQuoteEth(usdRaw, wallet) { // unused: this launch is paired with NVDA, see ownerBuyQuote below
  const cfg = tokenConfig(); if (!ethers.isAddress(cfg.ca)) throw new Error('Post the CA first.');
  if (!isAddr(wallet)) throw new Error('Connect the owner wallet first.');
  const usd = usdIn(usdRaw); if (usd > MAX_USD) throw new Error(`At most $${MAX_USD} per buy and burn.`);
  const token = ethers.getAddress(cfg.ca), from = ethers.getAddress(wallet);
  const l = await again(() => launchOf(token));
  if (!l) throw new Error('The Pons v3 factory has no launch for this CA.');
  if (l.pairToken !== ethers.ZeroAddress) throw new Error('Only launches paired with native ETH are supported.');
  const hook = new ethers.Contract(l.key.hooks, HOOK_ABI, provider);
  const [info, snipe] = await Promise.all([again(() => hook.launches(l.poolId)), again(() => hook.currentSnipeTaxBps(l.poolId, true)).catch(() => 0n)]);
  const feeBps = BigInt(info.hookFeeBps) + BigInt(info.creatorTaxBps) + BigInt(snipe);
  const price = await ethUsd(), value = ethers.parseEther((usd / price).toFixed(18));
  const sim = await simulate(from, ROUTER, buyToDead(l.key, value, 0n), value, token);
  if (!sim) throw new Error('The dry run is not available right now, so nothing was prepared. Try again in a minute.');
  if (!sim.ok) throw new Error('The buy would fail right now' + (sim.error ? ': ' + sim.error : '.') + ' Try a smaller amount.');
  if (!sim.toDead) throw new Error('The dry run sent no tokens to 0x…dEaD, so nothing would burn.');
  const min = (sim.toDead * (BPS - SLIPPAGE_BPS)) / BPS;
  const gas = (sim.gas * 13n) / 10n + 30_000n;
  return {
    usd, ethUsd: price, eth: ethers.formatEther(value), tokens: ethers.formatUnits(sim.toDead, 18), symbol: SYMBOL, slippagePct: Number(SLIPPAGE_BPS) / 100, feePct: Number(feeBps) / 100,
    route: 'ETH → CLAUDOG (Pons v3 pool) → 0x…dEaD', checked: true,
    tx: { to: ROUTER, value: hex(value), data: buyToDead(l.key, value, min), gas: hex(gas) },
  };
}
/** The dev burn: every token the owner's wallet holds, sent to 0x…dEaD with one transfer. */
export async function ownerDevBurnTx(wallet) {
  const cfg = tokenConfig(); if (!ethers.isAddress(cfg.ca)) throw new Error('Post the CA first.');
  if (!isAddr(wallet)) throw new Error('Connect the owner wallet first.');
  const token = ethers.getAddress(cfg.ca), from = ethers.getAddress(wallet);
  const bal = await again(() => new ethers.Contract(token, ERC20, provider).balanceOf(from));
  if (!bal) throw new Error(`This wallet holds 0 ${SYMBOL}. On Pons the creator only holds tokens after a dev buy (and this launch's dev buy is already burned). There is nothing to burn here; use Buy back and burn instead.`);
  const data = new ethers.Interface(ERC20).encodeFunctionData('transfer', [DEAD, bal]);
  let gas; try { gas = hex(((await provider.estimateGas({ from, to: token, data })) * 13n) / 10n); } catch { /* wallet estimates */ }
  return { symbol: SYMBOL, amount: ethers.formatUnits(bal, 18), tx: { to: token, value: '0x0', data, ...(gas ? { gas } : {}) } };
}
// ---------------------------------------------------------------- buy back and burn, paid in NVDA through SantaCoal
const NVDA = '0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec';
const COAL = JSON.parse(fs.readFileSync(new URL('../contracts/SantaCoal.json', import.meta.url)));
const coalAddr = () => (ethers.isAddress(process.env.SANTA_COAL || '') ? ethers.getAddress(process.env.SANTA_COAL) : '');
const MAX_NVDA = Number(process.env.BUYBACK_MAX_NVDA || 10);
/** Dry-runs approve + coal() from the owner's wallet and returns the two transactions for the wallet to sign. */
export async function ownerBuyQuote(nvdaRaw, wallet) {
  const cfg = tokenConfig(); if (!ethers.isAddress(cfg.ca)) throw new Error('Post the CA first.');
  if (!isAddr(wallet)) throw new Error('Connect the owner wallet first.');
  const coal = coalAddr(); if (!coal) throw new Error('SantaCoal is not deployed yet, so buybacks are not open. It is deployed from the Sack wallet once it has ETH for gas.');
  const n = Number(String(nvdaRaw ?? '').replace(',', '.'));
  if (!(n > 0)) throw new Error('Type an amount of NVDA above 0.');
  if (n > MAX_NVDA) throw new Error(`At most ${MAX_NVDA} NVDA per buyback.`);
  const amount = ethers.parseUnits(n.toFixed(6), 18), from = ethers.getAddress(wallet), token = ethers.getAddress(cfg.ca);
  const l = await again(() => launchOf(token)); if (!l) throw new Error('The Pons v3 factory has no launch for this CA.');
  if (lc(l.pairToken) !== lc(NVDA)) throw new Error('This launch is not paired with NVDA.');
  const nv = new ethers.Contract(NVDA, ERC20, provider);
  const [bal, allowance] = await Promise.all([again(() => nv.balanceOf(from)), again(() => new ethers.Contract(NVDA, ['function allowance(address,address) view returns (uint256)'], provider).allowance(from, coal))]);
  if (bal < amount) throw new Error(`This wallet holds ${ethers.formatUnits(bal, 18)} NVDA, less than ${n}.`);
  const key = [l.key.currency0, l.key.currency1, l.key.fee, l.key.tickSpacing, l.key.hooks];
  const I = new ethers.Interface(COAL.abi), E = new ethers.Interface(ERC20.concat(['function approve(address,uint256) returns (bool)']));
  const approveData = E.encodeFunctionData('approve', [coal, amount]);
  const calls = [{ from, to: NVDA, data: approveData }, { from, to: coal, data: I.encodeFunctionData('coal', [key, NVDA, amount, 0n]), gas: hex(3_000_000) }];
  const r = await again(() => provider.send('eth_simulateV1', [{ blockStateCalls: [{ stateOverrides: { [from]: { balance: hex(10n ** 18n) } }, calls }] }, 'latest']));
  const c = r?.[0]?.calls?.[1];
  if (!c || c.status !== '0x1') throw new Error('The buy would fail right now' + (c?.error?.message ? ': ' + String(c.error.message).slice(0, 140) : '.') + ' Try a smaller amount.');
  const burned = BigInt(c.returnData); if (!burned) throw new Error('The dry run burned nothing.');
  const min = (burned * (BPS - SLIPPAGE_BPS)) / BPS, gas = hex((BigInt(c.gasUsed) * 13n) / 10n + 60_000n);
  return {
    nvda: n, tokens: ethers.formatUnits(burned, 18), symbol: SYMBOL, slippagePct: Number(SLIPPAGE_BPS) / 100, route: 'NVDA → SANTA (Pons v3 pool, SantaCoal) → 0x…dEaD', checked: true,
    needsApprove: allowance < amount,
    approveTx: { to: NVDA, value: '0x0', data: approveData },
    tx: { to: coal, value: '0x0', data: I.encodeFunctionData('coal', [key, NVDA, amount, min]), gas },
  };
}

/** After the owner's wallet sends a burn: read the receipt and record only what really reached 0x…dEaD. */
export async function ownerRecord(hashRaw) {
  const cfg = tokenConfig(); if (!ethers.isAddress(cfg.ca)) throw new Error('The CA is not set yet.');
  const hash = lc(String(hashRaw || '').trim()); if (!/^0x[0-9a-f]{64}$/.test(hash)) throw new Error('That is not a transaction hash.');
  const have = history().find((h) => lc(h.burnTx) === hash); if (have) return have;
  let rc = null;
  for (let i = 0; i < 12 && !rc; i++) { rc = await provider.getTransactionReceipt(hash).catch(() => null); if (!rc) await new Promise((s) => setTimeout(s, 2500)); }
  if (!rc) throw new Error('Transaction not found yet. Press Refresh in a few seconds.');
  if (rc.status !== 1) throw new Error('That transaction failed on chain. Nothing was burned and the ETH stayed in the wallet (only gas was used).');
  let amount = 0n;
  for (const g of rc.logs) if (lc(g.address) === lc(cfg.ca) && g.topics[0] === TRANSFER && g.topics.length === 3 && isDead(g.topics[2])) amount += BigInt(g.data);
  if (!amount) throw new Error(`No ${SYMBOL} went to 0x…dEaD in that transaction.`);
  const tx = await again(() => provider.getTransaction(hash));
  if (!ownerWallets().includes(lc(tx.from))) throw new Error('That transaction was not sent by the owner wallet.');
  const viaCoal = coalAddr() && lc(tx.to) === lc(coalAddr());
  const kind = viaCoal ? 'buyback' : 'devburn';
  let spentNvda = 0n;
  if (viaCoal) for (const g of rc.logs) if (lc(g.address) === lc(NVDA) && g.topics[0] === TRANSFER && lc('0x' + g.topics[1].slice(26)) === lc(tx.from)) spentNvda += BigInt(g.data);
  const paid = 0n, price = null;
  const e = record({ kind, status: 'done', wallet: lc(tx.from), burned: ethers.formatUnits(amount, 18), burnTx: hash, ...(kind === 'buyback' ? { spentNvda: ethers.formatUnits(spentNvda, 18), spentEth: ethers.formatEther(paid), usd: price ? +(Number(ethers.formatEther(paid)) * price).toFixed(2) : 0 } : {}) });
  log('ok', `${kind === 'buyback' ? 'Bought and burned' : 'Dev burn:'} ${ethers.formatUnits(amount, 18)} ${SYMBOL} (${hash})`);
  return e;
}

// ---------------------------------------------------------------- views
const totalsFor = (ca) => {
  const done = doneFor(ca), buys = done.filter((h) => h.kind === 'buyback'), dev = done.filter((h) => h.kind === 'devburn');
  const sum = (xs, k) => xs.reduce((a, h) => a + Number(h[k] || 0), 0);
  return { burned: String(sum(done, 'burned')), buybacks: buys.length, boughtUsd: +sum(buys, 'usd').toFixed(2), devBurned: String(sum(dev, 'burned')), devBurns: dev.length };
};
/** Public, for the site later: the CA and the burns. */
export function publicView() {
  const cfg = tokenConfig();
  if (!cfg.ca) return { live: false, symbol: SYMBOL };
  return { live: true, ca: cfg.ca, symbol: SYMBOL, explorer: EXPLORER, totals: totalsFor(cfg.ca), burns: doneFor(cfg.ca).slice(0, 20).map(({ t, kind, burned, usd, burnTx }) => ({ t, kind, burned, usd: usd ?? null, burnTx })) };
}
/** Owner: settings, totals, history and log. */
export async function status() {
  const cfg = tokenConfig();
  return {
    config: { ca: cfg.ca, symbol: SYMBOL, pool: cfg.pool ? { poolId: cfg.pool.poolId, hooks: cfg.pool.hooks } : null },
    explorer: EXPLORER, maxUsd: MAX_USD, owner: ownerWallets()[0] || null, ethUsd: await ethUsd().catch(() => null),
    totals: totalsFor(cfg.ca), logs: logs.slice(0, 40), history: history().filter((h) => sameCa(h.ca, cfg.ca)).slice(0, 30),
  };
}
