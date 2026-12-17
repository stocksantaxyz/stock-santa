// SantaSack on real chain state (nothing is sent): the contract is placed at the fee wallet of a live NVDA-paired Pons token.
// node test-sack.mjs <token> [wallets]
import { ethers } from 'ethers'; import fs from 'node:fs';
const p = new ethers.JsonRpcProvider('https://rpc.mainnet.chain.robinhood.com', 4663, { staticNetwork: true, cacheTimeout: -1, batchMaxCount: 1 });
const TOK = ethers.getAddress(process.argv[2]), N300 = +(process.argv[3] || 300), NV = '0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC', PM = '0x8366a39CC670B4001A1121B8F6A443A643e40951', DEAD = '0x000000000000000000000000000000000000dEaD';
const J = (n) => JSON.parse(fs.readFileSync(new URL(`../contracts/${n}.json`, import.meta.url))), SC = J('SantaCoal'), SS = J('SantaSack'), abi = ethers.AbiCoder.defaultAbiCoder();
const F = new ethers.Contract('0x134216dE473810945cD63d6c874e7a5c42E64ced', ['function getLaunchedToken(address) view returns (tuple(address token, address curve, address deployer, address creatorFeeRecipient, address pairToken, uint256 graduationThreshold, uint24 poolFee, int24 tickSpacing, uint16 creatorTaxBps, bool buybackEnabled, uint8 phase, uint256 sweptQuote, uint256 sweptTokens, uint256 sweptAt, bool exists))'], p);
const A = (s) => ethers.getAddress('0x' + ethers.id(s).slice(-40)), pad = (n) => ethers.zeroPadValue(ethers.toBeHex(n), 32), ELF = A('elf'), COAL = '0x00000000000000000000000000000000C0a1c0a1'.toLowerCase();
const sim = async (calls, st) => { for (let i = 1; ; i++) { try { return (await Promise.race([p.send('eth_simulateV1', [{ blockStateCalls: [{ stateOverrides: st.ov, calls }] }, 'latest']), new Promise((_, n) => setTimeout(() => n(new Error('rpc silent')), 5000))]))[0].calls; } catch (e) { if (i > 4) throw e; await new Promise((r) => setTimeout(r, 1200 * i)); } } };
const run0 = async (data) => (await sim([{ from: ELF, data, gas: '0x1c9c380' }], { ov: { [ELF]: { balance: pad(10n ** 18n).replace(/^0x0+/, '0x') } } }))[0].returnData;
const SACK = (await F.getLaunchedToken(TOK)).creatorFeeRecipient;
const [coalCode, sackCode] = await Promise.all([run0(SC.bytecode + abi.encode(['address'], [PM]).slice(2)), run0(SS.bytecode + abi.encode(['address'], [COAL]).slice(2))]);
const E = new ethers.Interface(['function balanceOf(address) view returns(uint256)', 'function transfer(address,uint256)']), I = new ethers.Interface(SS.abi);
async function slotter(t, holder, want) { for (const b of [...Array(16).keys()].map(BigInt).concat([0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00n, 51n, 101n])) { const f = (a) => ethers.keccak256(abi.encode(['address', 'uint256'], [a, b])); if (BigInt(await p.getStorage(t, f(holder))) === want) return f; } throw new Error('slot ' + t); }
const bal = (t, a) => p.call({ to: t, data: E.encodeFunctionData('balanceOf', [a]) }).then(BigInt);
const tf = await slotter(TOK, PM, await bal(TOK, PM)); const WH = '0x62AB521f71431f78ac374CdbadC6cda3c8916b6C', nb = await bal(NV, WH);
const M = 10n ** 18n, people = [...Array(N300)].map((_, i) => A('p' + i)).sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)), held = people.map((_, i) => BigInt(300_000 + i * 1000) * M), sum = held.reduce((a, b) => a + b, 0n), outside = sum;   // half of circulating is not on the list
const POT = 10n * M;                                                                              // 10 NVDA arrives as fees
const base = (elfCode) => ({ ov: {
  [ELF]: { balance: '0xde0b6b3a7640000', ...(elfCode ? { code: elfCode } : {}) }, [A('x')]: { balance: '0xde0b6b3a7640000' }, [WH]: { balance: '0xde0b6b3a7640000' },
  [COAL]: { code: coalCode }, [SACK]: { code: sackCode, stateDiff: { [pad(0)]: pad(ELF) } },
  [TOK]: { stateDiff: { ...Object.fromEntries(people.map((a, i) => [tf(a), pad(held[i])])), [tf(A('naughty'))]: pad(outside), [tf(PM)]: pad(10n ** 27n - sum - outside) } } } });
const c = (fn, a = [], from = ELF, gas = '0x3938700') => ({ from, to: SACK, data: I.encodeFunctionData(fn, a), gas }), b = (t, a) => ({ from: A('x'), to: t, data: E.encodeFunctionData('balanceOf', [a]) });
const fund = { from: WH, to: NV, data: E.encodeFunctionData('transfer', [SACK, POT]) }, set = c('setToken', [TOK]);
const ok = (x, m, e = '') => console.log(x ? 'PASS' : 'FAIL', m, e), B = (r) => BigInt(r.returnData), S = (r) => r.status === '0x1', why = (r) => { try { return abi.decode(['string'], '0x' + r.returnData.slice(10))[0]; } catch { return r.error?.message || ''; } };
console.error('setup', Math.round(performance.now()));
let st = base();
const T = [
async () => { const r = await sim([fund, set, b(NV, SACK), c('drop', [people, held]), b(NV, people[0]), b(NV, people.at(-1)), c('giftPot'), c('coalPot'), b(TOK, DEAD), c('coal', [0n]), b(TOK, DEAD), b(NV, SACK), c('circulating'), b(NV, COAL)], st);
  ok(S(r[1]), 'accepts only its own Pons launch', why(r[1])); ok(S(r[3]), `drop to ${N300} wallets in one transaction`, 'gas ' + parseInt(r[3].gasUsed) + ' ' + why(r[3]));
  const got = B(r[5]), circ = B(r[12]); const total = B(r[6]) * 2n; ok(circ === sum * 2n, 'circulating = supply outside the pool');
  const pot = B(r[6]) + (r[3].logs || []).filter((g) => g.address.toLowerCase() === NV.toLowerCase() && g.topics[0] === ethers.id('Transfer(address,address,uint256)') && g.topics[1].slice(26).toLowerCase() === SACK.slice(2).toLowerCase()).reduce((a, g) => a + BigInt(g.data), 0n);
  ok(got === pot * held.at(-1) / circ, 'each gift = pot x holding / circulating', ethers.formatUnits(got, 18) + ' NVDA'); ok(B(r[6]) * 1000n / pot >= 499n && B(r[6]) * 1000n / pot <= 501n, 'shares of wallets off the list stay for the next drop', ethers.formatUnits(B(r[6]), 18));
  ok(pot * 1000n / (pot + B(r[7])) === 800n || pot * 1000n / (pot + B(r[7])) === 799n, 'split is 80/20'); ok(S(r[9]) && B(r[10]) - B(r[8]) === B(r[9]) && B(r[9]) > 0n, 'coal burns $SANTA', ethers.formatUnits(B(r[9]), 18)); ok(B(r[11]) === B(r[6]) && B(r[13]) === 0n, 'what is left in the sack = the gift pot'); },
async () => { const r = await sim([fund, set, c('drop', [people.slice(0, 5), held.slice(0, 5)], A('x')), c('coal', [0n], A('x')), c('setElf', [A('x')], A('x')), c('oldCoal', [0n], A('x')), b(NV, SACK)], { ov: { ...st.ov, [SACK]: { ...st.ov[SACK], stateDiff: { ...st.ov[SACK].stateDiff } } } });
  ok(!S(r[2]) && !S(r[3]) && !S(r[4]), 'a stranger can do nothing', why(r[2])); },
async () => { const r = await sim([fund, set, c('drop', [people.slice(0, 5), held.slice(0, 5).map((x) => x + 1n)]), c('drop', [[people[0], people[0]], [held[0], held[0]]]), c('drop', [[A('poor')], [250_000n * M]]), c('drop', [[people[0]], [1n]]), c('drop', [people.slice(0, 5), held.slice(0, 5)]), c('drop', [people.slice(0, 5), held.slice(0, 5)]), set], st);
  ok(!S(r[2]), 'cannot overstate a holding', why(r[2])); ok(!S(r[3]), 'nobody twice', why(r[3])); ok(!S(r[4]), 'an empty wallet cannot be paid', why(r[4])); ok(!S(r[5]), 'minimum 250,000 enforced', why(r[5])); ok(S(r[6]) && !S(r[7]), 'no second drop within 12 h', why(r[7])); ok(!S(r[8]), 'the token can never be changed', why(r[8])); },
async () => { const r = await sim([fund, set, c('drop', [people.slice(0, 5), held.slice(0, 5)])], base('0x6000')); ok(!S(r[2]), 'an elf with code is refused (flash-loan trick)', why(r[2])); },
async () => { const r = await sim([fund, set, c('drop', [[people[0]], [held[0]]]), b(NV, people[0]), c('giftPot')], st); const s = B(r[3]), pot = s + B(r[4]); ok(S(r[2]) && s === pot * held[0] / (sum * 2n), 'a crooked elf listing only itself still gets only its own share', (Number(s * 10000n / pot) / 100) + '% of the pot'); },
async () => { const o = base(); o.ov[people[1]] = { code: '0xef0100' + '11'.repeat(20) }; o.ov[people[2]] = { code: '0x6001' }; const r = await sim([fund, set, c('drop', [[people[1]], [held[1]]]), b(NV, people[1])], o), q = await sim([fund, set, c('drop', [[people[2]], [held[2]]])], o); ok(S(r[2]) && B(r[3]) > 0n, 'smart-account (EIP-7702) wallets get gifts'); ok(!S(q[2]), 'contracts do not', why(q[2])); },
async () => { const o = base(); const r = await sim([fund, set, c('oldCoal', [0n], A('x')), b(TOK, DEAD)], o); ok(S(r[2]) , 'elf gone (last drop long ago): anyone can burn up to 0.5 NVDA', why(r[2])); const old = pad(BigInt(Math.floor(Date.now() / 1000) - 20 * 86400)); for (const s of [6, 7, 8]) o.ov[SACK].stateDiff[pad(s)] = old; },
async () => { const other = (await F.getLaunchedToken(process.argv[4])).creatorFeeRecipient; if (other === SACK) throw new Error('pick a token with another fee wallet'); const o = base(); o.ov[SACK] = { code: sackCode, stateDiff: { [pad(0)]: pad(ELF) } }; const r = await sim([{ ...c('setToken', [process.argv[4] || '0x24b6cebda3461c3c4041a591a3bf5c6f147e7d91']) }, fund, c('fill', [], A('x')), c('giftPot')], o); ok(S(r[0]) === (other === SACK), "another project's token is refused", why(r[0])); ok(S(r[2]) && B(r[3]) > 0n, 'anyone can fill the sack from Pons'); },
];
for (const [i, f] of T.entries()) { const t = Date.now(); await Promise.race([f(), new Promise((_, n) => setTimeout(() => n(new Error('no answer in 30 s')), 30000))]).catch((e) => console.log('FAIL test', i, e.message.slice(0, 200))); console.error('  test', i, Date.now() - t, 'ms'); }
const fns = SS.abi.filter((x) => x.type === 'function' && !/view|pure/.test(x.stateMutability)).map((x) => x.name); console.log('functions that change anything:', fns.join(', '));
process.exit();
