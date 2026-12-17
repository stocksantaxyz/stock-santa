// Stock Santa owner panel (browser). Talks to the injected wallet (window.ethereum) directly: no keys leave the wallet.
(() => {
  'use strict';
  const CHAIN = '0x1237'; // Robinhood Chain 4663
  const CHAIN_ADD = { chainId: CHAIN, chainName: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://rpc.mainnet.chain.robinhood.com'], blockExplorerUrls: ['https://robinhoodchain.blockscout.com'] };
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');
  const num = (v, d = 2) => { const n = Number(v); if (!isFinite(n)) return '—'; return n.toLocaleString('en-US', { maximumFractionDigits: n >= 1000 ? 0 : d }); };
  let KEY = sessionStorage.getItem('cd.key') || '';
  let WALLET = sessionStorage.getItem('cd.wallet') || '';
  let EXPLORER = 'https://robinhoodchain.blockscout.com';
  let SYM = 'SANTA';
  let pendingBuy = null, pendingDev = null, busy = false;

  function msg(el, text, kind = '') { const m = $(el); if (!text) { m.hidden = true; return; } m.className = 'msg' + (kind ? ' ' + kind : ''); m.innerHTML = text; m.hidden = false; }
  const txLink = (h) => `<a href="${EXPLORER}/tx/${h}" target="_blank" rel="noopener">${short(h)}</a>`;

  async function api(path, body) {
    const r = await fetch('/api/panel/' + path, { method: body ? 'POST' : 'GET', headers: Object.assign({ 'content-type': 'application/json' }, KEY ? { 'x-panel-key': KEY } : {}), body: body ? JSON.stringify(body) : undefined });
    let j = {}; try { j = await r.json(); } catch { /* empty */ }
    if (r.status === 401 && KEY) { signOut('Your session ended. Connect the wallet again.'); throw new Error('Your session ended. Connect the wallet again.'); }
    if (!r.ok) throw new Error(j.error || `Request failed (${r.status}).`);
    return j;
  }
  const eth = () => { if (!window.ethereum) throw new Error('No wallet found in this browser. Open this page in a browser with MetaMask, Rabby or another EVM wallet.'); return window.ethereum; };
  function walletError(e) {
    if (e && (e.code === 4001 || /reject|denied|cancel/i.test(e.message || ''))) return 'You cancelled it in the wallet. Nothing was sent.';
    if (e && /insufficient funds/i.test(e.message || '')) return 'This wallet does not have enough ETH on Robinhood Chain for this amount plus gas.';
    return esc((e && (e.data && e.data.message || e.message)) || String(e));
  }
  async function onChain() {
    const w = eth(); const cur = await w.request({ method: 'eth_chainId' });
    if (String(cur).toLowerCase() === CHAIN) return;
    try { await w.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: CHAIN }] }); }
    catch (e) { if (e && (e.code === 4902 || /unrecognized|not added|unknown chain/i.test(e.message || ''))) await w.request({ method: 'wallet_addEthereumChain', params: [CHAIN_ADD] }); else throw e; }
  }
  async function activeAccount() { const a = await eth().request({ method: 'eth_accounts' }); return (a && a[0]) || ''; }

  // ---------------------------------------------------------------- sign in
  async function connect() {
    if (busy) return; busy = true; $('connect').disabled = true; msg('gateErr', '');
    try {
      const accs = await eth().request({ method: 'eth_requestAccounts' });
      const wallet = accs && accs[0]; if (!wallet) throw new Error('The wallet returned no account.');
      $('connect').textContent = 'Sign the message in your wallet…';
      const n = await api('nonce', { wallet });
      const hexMsg = '0x' + Array.from(new TextEncoder().encode(n.message), (x) => x.toString(16).padStart(2, '0')).join('');
      const signature = await eth().request({ method: 'personal_sign', params: [hexMsg, wallet] });
      const v = await api('verify', { wallet, nonce: n.nonce, signature });
      KEY = v.token; WALLET = v.wallet; sessionStorage.setItem('cd.key', KEY); sessionStorage.setItem('cd.wallet', WALLET);
      showApp();
    } catch (e) { msg('gateErr', walletError(e), 'bad'); }
    finally { busy = false; $('connect').disabled = false; $('connect').textContent = 'Connect wallet'; }
  }
  function signOut(reason) {
    KEY = ''; WALLET = ''; sessionStorage.removeItem('cd.key'); sessionStorage.removeItem('cd.wallet');
    $('app').hidden = true; $('gate').hidden = false; $('who').hidden = true; $('signOut').hidden = true;
    if (reason) msg('gateErr', esc(reason), 'bad');
    loadOpen();
  }
  async function loadOpen() {
    try { const o = await api('open'); $('gateTxt').textContent = o.claimOpen ? 'No owner yet. The first wallet that connects and signs becomes the only owner of this panel. Connect the wallet you want to use.' : 'Connect the owner wallet and sign one message. Signing is free and sends nothing.'; } catch { /* keep default */ }
  }
  function showApp() {
    $('gate').hidden = true; $('app').hidden = false; $('who').hidden = false; $('signOut').hidden = false;
    $('whoTxt').textContent = short(WALLET); refresh();
  }

  // ---------------------------------------------------------------- status
  async function refresh() {
    try {
      const s = await api('status');
      EXPLORER = s.explorer || EXPLORER; SYM = 'SANTA';
      document.querySelectorAll('.sym').forEach((e) => { e.textContent = SYM; });
      const ca = s.config && s.config.ca;
      $('sCa').innerHTML = ca ? `<a class="ca" href="${EXPLORER}/token/${ca}" target="_blank" rel="noopener">${short(ca)}</a>` : 'not set';
      if (document.activeElement !== $('ca')) $('ca').value = ca || '';
      $('caState').textContent = ca ? (s.config.pool ? 'live on Pons v3 · paired with NVDA' : 'Pons launch not confirmed yet') : 'not posted';
      $('sBurned').textContent = num(s.totals.burned);
      $('devCheck').disabled = !ca; $('bbCheck').disabled = !ca; loadSack(); loadBal();
      const h = s.history || [];
      $('hist').innerHTML = h.length ? `<table><thead><tr><th>When</th><th>Type</th><th>Burned</th><th>Paid</th><th>Transaction</th></tr></thead><tbody>${h.map((x) => `<tr><td>${esc(new Date(x.t).toLocaleString())}</td><td>${x.kind === 'buyback' ? 'Buy back and burn' : 'Dev burn'}</td><td class="m">${num(x.burned)} ${esc(SYM)}</td><td class="m">${x.kind === 'buyback' ? (x.usd ? '$' + num(x.usd) : num(x.spentNvda || 0, 6) + ' NVDA') : '—'}</td><td class="m">${txLink(esc(x.burnTx))}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No burns yet for this CA.</div>';
      $('log').innerHTML = (s.logs || []).map((l) => `<div>${esc(new Date(l.t).toLocaleString())} · ${esc(l.text)}</div>`).join('') || '<div>Nothing yet.</div>';
      msg('topMsg', s.error ? esc(s.error) : '');
    } catch (e) { msg('topMsg', esc(e.message), 'bad'); }
  }

  // ---------------------------------------------------------------- post the CA
  $('caForm').addEventListener('submit', async (ev) => {
    ev.preventDefault(); const b = $('caSave'); b.disabled = true; msg('caMsg', 'Saving…');
    try {
      const r = await api('token', { ca: $('ca').value.trim() });
      pendingDev = null; $('devQuote').hidden = true; $('devBtn').disabled = true;
      msg('caMsg', r.warn ? esc(r.warn) : r.config.ca ? `Posted. <a href="/" target="_blank" rel="noopener">The site</a> now shows ${esc(short(r.config.ca))} and Buy opens Pons.` : 'CA removed from the site.', r.warn ? '' : 'ok');
      refresh();
    } catch (e) { msg('caMsg', esc(e.message), 'bad'); }
    finally { b.disabled = false; }
  });

  // ---------------------------------------------------------------- Santa's Sack
  const wib = (iso) => new Date(iso).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) + ' PT';
  async function loadSack() {
    try {
      const v = await api('sack'), sk = v.sack || {};
      $('sSack').textContent = num(sk.nvda || 0) + ' NVDA';
      $('sNext').textContent = v.next ? v.next.label.replace('Advent door', 'Door') + ' · ' + wib(v.next.at) : '—';
      $('engineMode').textContent = v.live ? 'LIVE' : 'dry-run mode';
      const sackLink = sk.address ? `<a href="${EXPLORER}/address/${esc(sk.address)}" target="_blank" rel="noopener">${short(sk.address)}</a>` : 'not deployed yet';
      $('feeWallet').textContent = sk.address || 'Not deployed yet. Do not launch before an address shows here.';
      $('sackQuote').innerHTML = `<div><span>Sack contract</span><b>${sackLink}</b></div><div><span>NVDA in the sack</span><b>${num(sk.nvda || 0)}</b></div><div><span>Waiting to claim at Pons</span><b>${num(sk.claimable || 0)}</b></div><div><span>Elf wallet (gas)</span><b>${sk.elf ? short(sk.elf) : '—'} · ${num(sk.eth || 0, 6)} ETH</b></div><div><span>Nice / Naughty now</span><b>${v.niceCount ?? 0} / ${v.naughtyCount ?? 0}</b></div><div><span>SantaCoal</span><b>${v.coalContract ? short(v.coalContract) : 'not deployed'}</b></div><div><span>Drops done</span><b>${(v.drops || []).length}</b></div><div><span>Last snapshot</span><b>${v.snapAt ? wib(v.snapAt) : '6 h before Door 1'}</b></div>`;
    } catch (e) { msg('sackMsg', esc(e.message), 'bad'); }
  }
  $('dryBtn').addEventListener('click', async () => {
    if (busy) return; busy = true; $('dryBtn').disabled = true; msg('sackMsg', 'Dry run: reading the sack and the lists, simulating the coal…');
    try {
      const r = await api('drop-dry', {});
      $('dryQuote').innerHTML = `<div><span>Total in the drop</span><b>${num(r.total)} NVDA</b></div><div><span>Gifts now</span><b>${num(r.giftPot)} NVDA to ${r.gifts.length} wallets</b></div><div><span>Stays for the next drop</span><b>${num(r.left || 0)} NVDA</b></div><div><span>Coal (20%)</span><b>${num(r.coalIn)} NVDA, about ${num((r.coal && r.coal.simulated) || 0)} SANTA burned</b></div><div><span>Nice / Naughty</span><b>${r.niceCount} / ${r.naughtyCount}</b></div>${r.coal && r.coal.note ? `<div><span>Note</span><b>${esc(r.coal.note)}</b></div>` : ''}`;
      $('dryQuote').hidden = false; msg('sackMsg', 'Preview only. Nothing was sent.', 'ok');
    } catch (e) { msg('sackMsg', esc(e.message), 'bad'); }
    finally { busy = false; $('dryBtn').disabled = false; }
  });
  $('dropBtn').addEventListener('click', async () => {
    if (busy) return;
    if ($('dropConfirm').value.trim() !== 'DROP') { msg('sackMsg', 'Type DROP to confirm.', 'bad'); return; }
    busy = true; $('dropBtn').disabled = true; msg('sackMsg', 'Running the drop…');
    try { const r = await api('drop-live', { confirm: 'DROP' }); msg('sackMsg', `Done. ${r.gifts.length} gifts sent, coal ${r.coal && r.coal.tx ? txLink(r.coal.tx) : 'skipped'}.`, 'ok'); loadSack(); }
    catch (e) { msg('sackMsg', esc(e.message), 'bad'); }
    finally { busy = false; $('dropBtn').disabled = false; $('dropConfirm').value = ''; }
  });

  // ---------------------------------------------------------------- buy back and burn (paid in USDG from the connected wallet)
  let pendingBB = null, balUsd = 0;
  async function loadBal() {
    try {
      const b = await api('owner-balances'); balUsd = Math.floor(Number(b.usdg) * 100) / 100;
      $('balUsd').textContent = '$' + num(balUsd); $('balEth').textContent = num(b.eth, 6); $('balSanta').textContent = num(b.santa);
    } catch { /* shown again on the next refresh */ }
  }
  $('bbChips').addEventListener('click', (e) => { const b = e.target.closest('button[data-n]'); if (!b) return; $('usd').value = b.dataset.n === 'max' ? balUsd : b.dataset.n; bbQuote(); });
  $('usd').addEventListener('input', () => { pendingBB = null; $('bbGo').disabled = true; $('bbQuote').hidden = true; });
  $('bbCheck').addEventListener('click', bbQuote);
  async function bbQuote() {
    pendingBB = null; $('bbGo').disabled = true; $('bbQuote').hidden = true; msg('bbMsg', 'Checking the pool and doing a dry run…');
    try {
      const q = await api('owner-quote', { usd: $('usd').value });
      pendingBB = q;
      $('bbQuote').innerHTML = `<div><span>You pay</span><b>$${num(q.usd)} USDG</b></div><div><span>Burned (about)</span><b>${num(q.tokens)} ${esc(q.symbol)}</b></div><div><span>Route</span><b>${esc(q.route)}</b></div><div><span>Max slippage</span><b>${num(q.slippagePct)}%</b></div><div><span>Steps</span><b>${q.needsApprove ? '2 (approve USDG, then buy and burn)' : '1 (buy and burn)'}</b></div><div><span>Dry run</span><b>passed</b></div>`;
      $('bbQuote').hidden = false; $('bbGo').disabled = !q.ready; if (!q.ready) pendingBB = null;
      msg('bbMsg', q.ready ? '' : 'Preview only: the SantaCoal contract is not deployed yet. The button opens as soon as it is.');
    } catch (e) { msg('bbMsg', esc(e.message), 'bad'); }
  }
  $('bbGo').addEventListener('click', async () => {
    if (!pendingBB || busy) return; busy = true; $('bbGo').disabled = true;
    try {
      await onChain();
      const acct = await activeAccount();
      if (acct.toLowerCase() !== WALLET.toLowerCase()) throw new Error(`Your wallet is on ${short(acct)}, not the owner wallet ${short(WALLET)}. Switch accounts in the wallet.`);
      if (pendingBB.needsApprove) {
        msg('bbMsg', 'Step 1 of 2: approve USDG for SantaCoal in your wallet…');
        const ah = await eth().request({ method: 'eth_sendTransaction', params: [Object.assign({ from: WALLET }, pendingBB.approveTx)] });
        msg('bbMsg', `Approval sent ${txLink(ah)}. Waiting for it to confirm…`);
        for (let i = 0; i < 40; i++) { const rc = await eth().request({ method: 'eth_getTransactionReceipt', params: [ah] }).catch(() => null); if (rc && rc.status) { if (rc.status !== '0x1') throw new Error('The approval failed on chain.'); break; } await new Promise((s) => setTimeout(s, 1500)); }
      }
      msg('bbMsg', (pendingBB.needsApprove ? 'Step 2 of 2: ' : '') + 'confirm the buy and burn in your wallet…');
      const hash = await eth().request({ method: 'eth_sendTransaction', params: [Object.assign({ from: WALLET }, pendingBB.tx)] });
      pendingBB = null; $('bbQuote').hidden = true;
      await recordHash(hash, 'bbMsg');
    } catch (e) { msg('bbMsg', walletError(e), 'bad'); $('bbGo').disabled = !pendingBB; }
    finally { busy = false; }
  });

  // ---------------------------------------------------------------- dev burn
  $('devCheck').addEventListener('click', async () => {
    pendingDev = null; $('devBtn').disabled = true; $('devQuote').hidden = true; msg('devMsg', 'Reading this wallet\'s balance…');
    try {
      const d = await api('owner-devburn', { wallet: WALLET });
      pendingDev = d;
      $('devQuote').innerHTML = `<div><span>This wallet holds</span><b>${num(d.amount)} ${esc(d.symbol)}</b></div><div><span>Goes to</span><b>0x…dEaD (all of it)</b></div>`;
      $('devQuote').hidden = false; $('devBtn').disabled = false; msg('devMsg', '');
    } catch (e) { msg('devMsg', esc(e.message), 'bad'); }
  });
  $('devBtn').addEventListener('click', async () => {
    if (!pendingDev || busy) return; busy = true; $('devBtn').disabled = true;
    try {
      await onChain();
      const acct = await activeAccount();
      if (acct.toLowerCase() !== WALLET.toLowerCase()) throw new Error(`Your wallet is on ${short(acct)}, not the owner wallet ${short(WALLET)}. Switch accounts in the wallet.`);
      msg('devMsg', `Confirm in your wallet: send ${num(pendingDev.amount)} ${esc(pendingDev.symbol)} to 0x…dEaD. This cannot be undone.`);
      const hash = await eth().request({ method: 'eth_sendTransaction', params: [Object.assign({ from: WALLET }, pendingDev.tx)] });
      pendingDev = null; $('devQuote').hidden = true;
      await recordHash(hash, 'devMsg');
    } catch (e) { msg('devMsg', walletError(e), 'bad'); $('devBtn').disabled = !pendingDev; }
    finally { busy = false; }
  });

  // ---------------------------------------------------------------- record (reads the receipt; retries while it confirms)
  async function recordHash(hash, box) {
    msg(box, `Sent ${txLink(hash)}. Waiting for it to confirm…`);
    for (let i = 0; i < 8; i++) {
      try {
        const r = await api('owner-record', { hash });
        msg(box, `Done. ${num(r.burned)} ${esc(SYM)} reached 0x…dEaD. ${txLink(hash)}`, 'ok'); refresh(); return;
      } catch (e) {
        if (/not found yet|busy/i.test(e.message) && i < 7) { await new Promise((s) => setTimeout(s, 4000)); continue; }
        msg(box, `${esc(e.message)} ${txLink(hash)}`, 'bad'); return;
      }
    }
  }
  $('recBtn').addEventListener('click', async () => { const h = $('recHash').value.trim(); if (!h) return; $('recBtn').disabled = true; await recordHash(h, 'recMsg'); $('recBtn').disabled = false; });
  $('refresh').addEventListener('click', refresh);
  $('connect').addEventListener('click', connect);
  $('signOut').addEventListener('click', () => signOut(''));
  if (window.ethereum && window.ethereum.on) window.ethereum.on('accountsChanged', (a) => { if (KEY && (!a || !a[0] || a[0].toLowerCase() !== WALLET.toLowerCase())) signOut('The wallet switched accounts. Connect the owner wallet again.'); });

  if (KEY && WALLET) showApp(); else loadOpen();
  setInterval(() => { if (KEY && !$('app').hidden && !busy) refresh(); }, 60000);
})();
