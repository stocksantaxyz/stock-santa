// Stock Santa owner panel: post the CA on the site, burn the dev bag, and preview or run a Santa's Sack drop.
// and burn the whole dev bag. The server never holds a key: it builds each transaction, the owner's wallet signs and sends
// it, and the server reads the receipt so only what really reached 0x…dEaD is recorded.
// Sign-in: the owner wallet signs a one-time message (free). OWNER_WALLETS (comma list) is the allowlist; when empty, the
// first wallet that connects and signs claims the panel (saved in owner.json).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ethers } from 'ethers';
// Pons v3 factory and Uniswap v4 PoolManager on Robinhood Chain
const FACTORY = '0x134216dE473810945cD63d6c874e7a5c42E64ced';
const POOL_MANAGER = '0x8366a39CC670B4001A1121B8F6A443A643e40951';
const DEAD = '0x000000000000000000000000000000000000dEaD';
const FACTORY_ABI = [
  'function getLaunchedToken(address token) view returns (tuple(address token, address curve, address deployer, address creatorFeeRecipient, address pairToken, uint256 graduationThreshold, uint24 poolFee, int24 tickSpacing, uint16 creatorTaxBps, bool buybackEnabled, uint8 phase, uint256 sweptQuote, uint256 sweptTokens, uint256 sweptAt, bool exists))',
  'function hookOf(address token) view returns (address)',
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
const MAX_USD = Number(process.env.BURN_MAX_USD || 5000);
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
      if (!/429|too many|rate/i.test(String(e.info?.error?.message || '')) && ['CALL_EXCEPTION', 'INSUFFICIENT_FUNDS'].includes(e.code)) throw e;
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
  return { pairToken: l.pairToken, deployer: l.deployer, feeRecipient: l.creatorFeeRecipient, buyback: l.buybackEnabled, key, poolId: poolIdOf(key) };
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
    const sk = process.env.SANTA_SACK || '';
    if (l && sk && lc(l.feeRecipient) !== lc(sk)) warns.push(`This launch pays its creator fees to ${l.feeRecipient}, not to Santa's Sack ${sk}. Gifts can't run for it.`);
    if (l?.buyback) warns.push('Pons buyback is ON for this launch, so part of the creator fee buys tokens instead of filling the Sack.');
    if (addr !== out.ca) out.at = new Date().toISOString();
    out.ca = addr; out.pool = l ? { poolId: l.poolId, hooks: l.key.hooks } : null;
  }
  applyCaToSite(out.ca);
  write('token.json', out);
  log('info', `CA set: ${out.ca || '(none)'}${out.pool ? ' · Pons pool ' + short(out.pool.poolId) : ''}`);
  return { config: out, warn: warns.length ? 'Posted. ' + warns.join(' ') : null };
}

// ---------------------------------------------------------------- launch $SANTA on Pons (v3, paired with NVDA)
// The pair, the fee wallet (the Sack) and buyback OFF are fixed here: they can't be chosen wrong, and the pair can't be changed after a launch.
const LAUNCH_ABI = [
  'function launchTokenInstant(tuple(string name, string symbol, string logo, string description, tuple(string twitter, string telegram, string discord, string website, string farcaster) socials, address creatorFeeRecipient, uint16 creatorTaxBps, bool buybackEnabled, bytes32 expectedEconomics, bytes32 salt) params, uint256 launchConfigId, address pairToken, uint256 devBuyQuote, uint256 minDevBuyOut) payable returns (address token, uint256 positionId)',
  'function previewLaunchEconomics(uint256 launchConfigId, address pairToken) view returns (bytes32)',
  'function launchFee() view returns (uint256)', 'function launchEnabled() view returns (bool)', 'function canLaunch(address launcher) view returns (bool)',
  'event TokenLaunchedInstant(address indexed token, address indexed deployer, address indexed pairToken, uint256 launchConfigId, uint256 positionId, int24 startTick)',
];
const LAUNCH_I = new ethers.Interface(LAUNCH_ABI), FACTORY_I = new ethers.Interface(FACTORY_ABI);
const LAUNCH = {
  name: 'Stock Santa', symbol: SYMBOL, logo: 'https://stocksanta.xyz/santa.jpg',
  description: 'Santa stopped giving toys. He gives NVDA now. 80% of creator fees are NVDA gifts for holders, 20% buys and burns $SANTA.',
  socials: { twitter: 'https://x.com/stocksantaxyz', telegram: '', discord: '', website: 'https://stocksanta.xyz', farcaster: '' },
};
/** Builds the launch for the owner's wallet and runs the exact same transaction in a simulation first. */
export async function ownerLaunchQuote({ devBuy, tax }, wallet) {
  if (tokenConfig().ca) throw new Error(`A CA is already posted (${tokenConfig().ca}). A second launch from here is blocked.`);
  const sack = process.env.SANTA_SACK || ''; if (!isAddr(sack)) throw new Error("Santa's Sack is not deployed yet. Do not launch.");
  const pct = Number(tax); if (!(pct >= 1 && pct <= 5)) throw new Error('Pick a creator fee from 1% to 5%.');
  const raw = String(devBuy ?? '').trim().replace(',', '.') || '0'; if (!/^\d*\.?\d{0,18}$/.test(raw) || raw === '.') throw new Error('Enter the dev buy in NVDA, for example 0.05, or 0 for none.');
  const buy = ethers.parseEther(raw), from = ethers.getAddress(wallet), nv = ethers.getAddress(NVDA);
  const f = new ethers.Contract(FACTORY, LAUNCH_ABI, provider), q = new ethers.Contract(nv, ERC20.concat(ALLOW), provider);
  const [economics, fee, on, can, held, allowed, eth, feeData] = await Promise.all([again(() => f.previewLaunchEconomics(0, nv)), again(() => f.launchFee()), again(() => f.launchEnabled()), again(() => f.canLaunch(from)), again(() => q.balanceOf(from)), again(() => q.allowance(from, FACTORY)), again(() => provider.getBalance(from)), again(() => provider.getFeeData())]);
  if (!on || !can) throw new Error('Pons is not accepting launches from this wallet right now. Try again later.');
  if (held < buy) throw new Error(`This wallet holds ${ethers.formatEther(held)} NVDA, less than the ${raw} NVDA dev buy. Swap some ETH to NVDA first or type a smaller amount.`);
  const params = { ...LAUNCH, creatorFeeRecipient: ethers.getAddress(sack), creatorTaxBps: Math.round(pct * 100), buybackEnabled: false, expectedEconomics: economics, salt: ethers.hexlify(crypto.randomBytes(32)) };
  const data = LAUNCH_I.encodeFunctionData('launchTokenInstant', [params, 0, nv, buy, 0]);
  const approveData = new ethers.Interface(['function approve(address,uint256)']).encodeFunctionData('approve', [FACTORY, buy]);
  const needsApprove = buy > 0n && allowed < buy, predicted = { from, to: FACTORY, data, value: hex(fee), gas: hex(6_000_000) }, E = new ethers.Interface(ERC20);
  const sim = async (calls) => (await again(() => provider.send('eth_simulateV1', [{ blockStateCalls: [{ calls }] }, 'latest'])))[0].calls;
  const pre = needsApprove ? [{ from, to: nv, data: approveData }] : [];
  const a = (await sim([...pre, predicted])).at(-1);
  if (a.status !== '0x1') throw new Error('The launch would fail right now' + (a.error?.message ? ': ' + String(a.error.message).slice(0, 140) : '.') + ' Nothing was sent.');
  const token = ethers.getAddress('0x' + a.returnData.slice(26, 66));
  const b = await sim([...pre, predicted, { from, to: FACTORY, data: FACTORY_I.encodeFunctionData('getLaunchedToken', [token]) }, { from, to: token, data: E.encodeFunctionData('balanceOf', [from]) }]);
  const l = FACTORY_I.decodeFunctionResult('getLaunchedToken', b.at(-2).returnData)[0];
  if (lc(l.creatorFeeRecipient) !== lc(sack) || lc(l.pairToken) !== lc(nv) || l.buybackEnabled) throw new Error('The dry run did not register the NVDA pair and the Sack. Nothing was sent.');
  const gas = (BigInt(a.gasUsed) * 13n) / 10n + 100_000n, gasCost = gas * (feeData.maxFeePerGas || feeData.gasPrice || 0n);
  if (eth < fee + gasCost) throw new Error(`This wallet needs about ${ethers.formatEther(fee + gasCost)} ETH (Pons fee plus gas) and holds ${ethers.formatEther(eth)}.`);
  return {
    name: LAUNCH.name, symbol: SYMBOL, pair: nv, sack: params.creatorFeeRecipient, taxPct: pct, buyback: false, devBuy: ethers.formatEther(buy), devTokens: ethers.formatUnits(BigInt(b.at(-1).returnData), 18),
    feeEth: ethers.formatEther(fee), gasEth: ethers.formatEther(gasCost), needsApprove,
    approveTx: { to: nv, value: '0x0', data: approveData }, tx: { to: FACTORY, value: hex(fee), data, gas: hex(gas) },
  };
}
/** After the launch: read the token address from the receipt and post it on the site. */
export async function ownerLaunched(hashRaw) {
  const hash = lc(String(hashRaw || '').trim()); if (!/^0x[0-9a-f]{64}$/.test(hash)) throw new Error('That is not a transaction hash.');
  const rc = await again(() => provider.getTransactionReceipt(hash), 3); if (!rc) throw new Error('Transaction not found yet. Checking again in a few seconds.');
  if (rc.status !== 1) throw new Error('The launch failed on chain. No token was made; only gas was used.');
  if (!ownerWallets().includes(lc(rc.from)) || lc(rc.to) !== lc(FACTORY)) throw new Error('That transaction is not a Pons launch from the owner wallet.');
  const e = rc.logs.filter((g) => lc(g.address) === lc(FACTORY)).map((g) => { try { return LAUNCH_I.parseLog(g); } catch { return null; } }).find((x) => x?.name === 'TokenLaunchedInstant');
  if (!e) throw new Error('No new token in that transaction.');
  const ca = ethers.getAddress(e.args.token), cur = tokenConfig().ca;
  if (cur && !sameCa(cur, ca)) throw new Error(`Another CA is already posted (${cur}).`);
  const r = await saveToken({ ca }); log('ok', `Launched ${ca} (${hash})`);
  return { ca, warn: r.warn };
}

// ---------------------------------------------------------------- buy back and burn
/** The dev burn: every token the owner's wallet holds, sent to 0x…dEaD with one transfer. */
export async function ownerDevBurnTx(wallet) {
  const cfg = tokenConfig(); if (!ethers.isAddress(cfg.ca)) throw new Error('Post the CA first.');
  if (!isAddr(wallet)) throw new Error('Connect the owner wallet first.');
  const token = ethers.getAddress(cfg.ca), from = ethers.getAddress(wallet);
  const bal = await again(() => new ethers.Contract(token, ERC20, provider).balanceOf(from));
  if (!bal) throw new Error(`This wallet holds 0 ${SYMBOL}. Switch to the wallet that made the dev buy, or use Buy back and burn with dollars instead.`);
  const data = new ethers.Interface(ERC20).encodeFunctionData('transfer', [DEAD, bal]);
  let gas; try { gas = hex(((await provider.estimateGas({ from, to: token, data })) * 13n) / 10n); } catch { /* wallet estimates */ }
  return { symbol: SYMBOL, amount: ethers.formatUnits(bal, 18), tx: { to: token, value: '0x0', data, ...(gas ? { gas } : {}) } };
}
// ---------------------------------------------------------------- buy back and burn, paid in dollars (USDG) from the connected wallet
const NVDA = '0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec';
const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';                 // 6 decimals, 1 USDG = $1
const USDG_POOL = process.env.USDG_POOL || '0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3';   // deepest USDG/NVDA pool (Uniswap v3, 0.05%)
const COAL = JSON.parse(fs.readFileSync(new URL('../contracts/SantaCoal.json', import.meta.url)));
const coalAddr = () => (ethers.isAddress(process.env.SANTA_COAL || '') ? ethers.getAddress(process.env.SANTA_COAL) : '');
const ALLOW = ['function allowance(address,address) view returns (uint256)'];
/** What the connected owner wallet holds: dollars, SANTA and gas. */
export async function ownerBalances(wallet) {
  const ca = tokenConfig().ca, bal = (t) => again(() => new ethers.Contract(t, ERC20, provider).balanceOf(wallet), 3);
  const [usdg, nvda, eth, santa] = await Promise.all([bal(USDG), bal(NVDA), again(() => provider.getBalance(wallet), 3), ca ? bal(ca) : 0n]);
  return { wallet: ethers.getAddress(wallet), usdg: ethers.formatUnits(usdg, 6), nvda: ethers.formatEther(nvda), eth: ethers.formatEther(eth), santa: ethers.formatUnits(santa, 18) };
}
/** Dry-runs approve + coalWith() from the owner's wallet (USDG -> NVDA -> SANTA -> 0x…dEaD) and returns the transactions for the wallet to sign. */
export async function ownerBuyQuote(usdRaw, wallet) {
  const cfg = tokenConfig(); if (!ethers.isAddress(cfg.ca)) throw new Error('Post the CA first.');
  if (!isAddr(wallet)) throw new Error('Connect the owner wallet first.');
  const usd = usdIn(usdRaw); if (usd > MAX_USD) throw new Error(`At most $${MAX_USD} per buyback.`);
  const amount = ethers.parseUnits(usd.toFixed(2), 6), from = ethers.getAddress(wallet), token = ethers.getAddress(cfg.ca);
  if (amount <= 0n) throw new Error('The smallest buyback is $0.01.');
  const l = await again(() => launchOf(token)); if (!l) throw new Error('The Pons v3 factory has no launch for this CA.');
  if (lc(l.pairToken) !== lc(NVDA)) throw new Error('This launch is not paired with NVDA.');
  const bal = await again(() => new ethers.Contract(USDG, ERC20, provider).balanceOf(from));
  if (bal < amount) throw new Error(`This wallet holds $${Number(ethers.formatUnits(bal, 6)).toFixed(2)} in USDG, less than $${usd.toFixed(2)}. Add USDG on Robinhood Chain or type a smaller amount.`);
  const live = coalAddr(), calls = []; let coal = live;
  if (!coal) {                                                              // not deployed yet: deploy it inside the dry run so the preview still works
    coal = ethers.getCreateAddress({ from, nonce: await again(() => provider.getTransactionCount(from)) });
    calls.push({ from, data: COAL.bytecode + coder.encode(['address'], [POOL_MANAGER]).slice(2), gas: hex(15_000_000) });
  }
  const allowance = live ? await again(() => new ethers.Contract(USDG, ALLOW, provider).allowance(from, coal)) : 0n;
  const key = [l.key.currency0, l.key.currency1, l.key.fee, l.key.tickSpacing, l.key.hooks];
  const I = new ethers.Interface(COAL.abi), E = new ethers.Interface(ERC20.concat(['function approve(address,uint256) returns (bool)']));
  const data = (min) => I.encodeFunctionData('coalWith', [USDG_POOL, key, NVDA, USDG, amount, min]);
  const approveData = E.encodeFunctionData('approve', [coal, amount]);
  calls.push({ from, to: USDG, data: approveData }, { from, to: coal, data: data(0n), gas: hex(3_000_000) });
  const r = await again(() => provider.send('eth_simulateV1', [{ blockStateCalls: [{ stateOverrides: { [from]: { balance: hex(10n ** 18n) } }, calls }] }, 'latest']));
  const c = r?.[0]?.calls?.at(-1);
  if (!c || c.status !== '0x1') throw new Error('The buy would fail right now' + (c?.error?.message ? ': ' + String(c.error.message).slice(0, 140) : '.') + ' Try a smaller amount.');
  const toDead = (c.logs || []).filter((g) => lc(g.address) === lc(token) && g.topics[0] === TRANSFER && isDead(g.topics[2])).reduce((a, g) => a + BigInt(g.data), 0n);
  const burned = BigInt(c.returnData); if (!burned || !toDead) throw new Error('The dry run burned nothing.');
  const nvda = (c.logs || []).filter((g) => lc(g.address) === lc(NVDA) && g.topics[0] === TRANSFER && lc('0x' + g.topics[2].slice(26)) === lc(coal)).reduce((a, g) => a + BigInt(g.data), 0n);
  const min = (burned * (BPS - SLIPPAGE_BPS)) / BPS, gas = hex((BigInt(c.gasUsed) * 13n) / 10n + 60_000n);
  return {
    usd, balanceUsd: Number(ethers.formatUnits(bal, 6)), nvda: ethers.formatUnits(nvda, 18), tokens: ethers.formatUnits(burned, 18), symbol: SYMBOL, slippagePct: Number(SLIPPAGE_BPS) / 100,
    route: 'USDG → NVDA → SANTA → 0x…dEaD', checked: true, ready: !!live, needsApprove: allowance < amount,
    ...(live ? { approveTx: { to: USDG, value: '0x0', data: approveData }, tx: { to: coal, value: '0x0', data: data(min), gas } } : {}),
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
  if (rc.status !== 1) throw new Error('That transaction failed on chain. Nothing was burned and your dollars stayed in the wallet (only gas was used).');
  let amount = 0n;
  for (const g of rc.logs) if (lc(g.address) === lc(cfg.ca) && g.topics[0] === TRANSFER && g.topics.length === 3 && isDead(g.topics[2])) amount += BigInt(g.data);
  if (!amount) throw new Error(`No ${SYMBOL} went to 0x…dEaD in that transaction.`);
  const tx = await again(() => provider.getTransaction(hash));
  if (!ownerWallets().includes(lc(tx.from))) throw new Error('That transaction was not sent by the owner wallet.');
  const viaCoal = coalAddr() && lc(tx.to) === lc(coalAddr());
  const kind = viaCoal ? 'buyback' : 'devburn';
  const spent = (t) => rc.logs.filter((g) => lc(g.address) === lc(t) && g.topics[0] === TRANSFER).reduce((a, g) => a + (lc('0x' + g.topics[1].slice(26)) === lc(tx.from) ? BigInt(g.data) : 0n) - (lc('0x' + g.topics[2].slice(26)) === lc(tx.from) ? BigInt(g.data) : 0n), 0n);
  const usdg = viaCoal ? spent(USDG) : 0n, spentNvda = viaCoal ? spent(NVDA) : 0n;
  const e = record({ kind, status: 'done', wallet: lc(tx.from), burned: ethers.formatUnits(amount, 18), burnTx: hash, ...(kind === 'buyback' ? { usd: +Number(ethers.formatUnits(usdg, 6)).toFixed(2), ...(spentNvda > 0n ? { spentNvda: ethers.formatUnits(spentNvda, 18) } : {}) } : {}) });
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
    explorer: EXPLORER, maxUsd: MAX_USD, owner: ownerWallets()[0] || null,
    totals: totalsFor(cfg.ca), logs: logs.slice(0, 40), history: history().filter((h) => sameCa(h.ca, cfg.ca)).slice(0, 30),
  };
}
