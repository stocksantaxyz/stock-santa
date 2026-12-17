(() => {
  const CFG = window.SANTA || {};
  const EXP = CFG.explorer || 'https://robinhoodchain.blockscout.com';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v, d = 4) => { const n = Number(v || 0); return n.toLocaleString('en-US', { maximumFractionDigits: n >= 1000 ? 0 : d, minimumFractionDigits: 0 }); };
  const short = (a) => (a && a.length > 12 ? a.slice(0, 6) + '…' + a.slice(-4) : a || '');
  const toast = (t) => { const el = $('toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('show'), 1800); };
  const addr = (a) => `${EXP}/address/${a}`;
  const txl = (h, label) => (h ? `<a href="${EXP}/tx/${esc(h)}" target="_blank" rel="noopener">${esc(label || short(h))}</a>` : '');

  // ---------------------------------------------------------------- night sky: twinkling stars + slow snow on top of the photo
  const cv = $('sky'), cx = cv.getContext('2d'); let W = 0, H = 0, stars = [], snow = [];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  function size() {
    const dpr = Math.min(devicePixelRatio || 1, 2); W = innerWidth; H = innerHeight;
    cv.width = W * dpr; cv.height = H * dpr; cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    stars = Array.from({ length: Math.round((W * H) / 9000) }, () => ({ x: Math.random() * W, y: Math.random() * H * 0.7, r: Math.random() * 1.1 + 0.2, p: Math.random() * 6.28, s: 0.4 + Math.random() * 1.4 }));
    snow = Array.from({ length: Math.round(W / 14) }, () => ({ x: Math.random() * W, y: Math.random() * H, r: Math.random() * 1.8 + 0.4, v: 0.25 + Math.random() * 0.7, w: Math.random() * 6.28 }));
  }
  let shoot = null, nextShoot = performance.now() + 4000;
  function frame(t) {
    cx.clearRect(0, 0, W, H);
    if (!shoot && t > nextShoot && (document.getElementById('scroller').scrollTop || 0) < innerHeight * 0.5) shoot = { x: W * (0.15 + Math.random() * 0.5), y: H * (0.05 + Math.random() * 0.2), t };
    if (shoot) {
      const k = (t - shoot.t) / 900; if (k >= 1) { shoot = null; nextShoot = t + 7000 + Math.random() * 6000; }
      else { const x = shoot.x + k * 260, y = shoot.y + k * 110, g = cx.createLinearGradient(x - 90, y - 38, x, y);
        g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(255,255,255,' + (0.85 * (1 - k)).toFixed(2) + ')');
        cx.strokeStyle = g; cx.lineWidth = 1.4; cx.beginPath(); cx.moveTo(x - 90, y - 38); cx.lineTo(x, y); cx.stroke(); }
    }
    for (const s of stars) { const a = 0.25 + 0.55 * (0.5 + 0.5 * Math.sin(t / 1000 * s.s + s.p)); cx.globalAlpha = a; cx.fillStyle = '#fff'; cx.beginPath(); cx.arc(s.x, s.y, s.r, 0, 6.283); cx.fill(); }
    cx.globalAlpha = 0.55;
    for (const f of snow) { f.y += f.v; f.x += Math.sin(t / 1600 + f.w) * 0.3; if (f.y > H + 4) { f.y = -4; f.x = Math.random() * W; } cx.beginPath(); cx.arc(f.x, f.y, f.r, 0, 6.283); cx.fill(); }
    cx.globalAlpha = 1;
    if (!reduce) requestAnimationFrame(frame);
  }
  size(); addEventListener('resize', size); requestAnimationFrame(frame);

  // ---------------------------------------------------------------- slides: rail, dots, menu, reveal
  const slides = [...document.querySelectorAll('.slide')], sc = $('scroller'), dots = $('dots');
  slides.forEach((s, i) => { const a = document.createElement('a'); a.href = '#' + s.id; a.setAttribute('aria-label', 'Slide ' + (i + 1)); dots.appendChild(a); });
  const setActive = (i) => {
    $('railNow').textContent = String(i + 1).padStart(2, '0'); $('railFill').style.height = ((i + 1) / slides.length) * 100 + '%';
    [...dots.children].forEach((d, k) => d.classList.toggle('on', k === i));
    document.querySelectorAll('.menu a').forEach((m) => m.classList.toggle('on', m.getAttribute('href') === '#' + slides[i].id));
  };
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); if (e.intersectionRatio > 0.5) setActive(slides.indexOf(e.target)); } }), { root: sc, threshold: [0.2, 0.55] });
  slides.forEach((s) => io.observe(s)); slides[0].classList.add('in'); setActive(0);
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#"]'); if (!a) return;
    const t = document.querySelector(a.getAttribute('href')); if (!t) return;
    e.preventDefault(); t.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth' }); document.querySelector('.menu').classList.remove('open');
  });
  $('burger').addEventListener('click', () => document.querySelector('.menu').classList.toggle('open'));
  addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp'].includes(e.key) || e.target.tagName === 'INPUT') return;
    const cur = slides.findIndex((s) => Math.abs(s.getBoundingClientRect().top) < innerHeight / 2);
    const n = Math.max(0, Math.min(slides.length - 1, cur + (/Down/.test(e.key) ? 1 : -1))); e.preventDefault(); slides[n].scrollIntoView({ behavior: 'smooth' });
  });

  // ---------------------------------------------------------------- CA + buy
  let CA = CFG.ca || '';
  function applyCa() {
    const buy = $('buyBtn');
    if (CA) {
      $('caText').textContent = short(CA); buy.textContent = 'Buy $SANTA'; buy.href = 'https://ponsfamily.com/launchpad/' + CA; buy.target = '_blank'; buy.rel = 'noopener'; buy.removeAttribute('aria-disabled');
      $('fToken').textContent = short(CA); $('fToken').href = addr(CA);
    } else { buy.setAttribute('aria-disabled', 'true'); buy.removeAttribute('target'); }
  }
  $('caBtn').addEventListener('click', async () => { if (!CA) return toast('CA is posted at launch'); try { await navigator.clipboard.writeText(CA); toast('CA copied'); } catch { prompt('CA', CA); } });
  if (CFG.xUrl && /^https:\/\/(x|twitter)\.com\/[A-Za-z0-9_]{2,}/.test(CFG.xUrl)) { $('xLink').href = CFG.xUrl; $('soc').hidden = false; $('xTop').href = CFG.xUrl; }
  applyCa();

  // ---------------------------------------------------------------- live data from the engine
  let NEXT = null;
  const tick = () => {
    if (!NEXT) return;
    let s = Math.max(0, Math.floor((Date.parse(NEXT.at) - Date.now()) / 1000));
    const d = Math.floor(s / 86400); s %= 86400; const h = Math.floor(s / 3600); s %= 3600; const m = Math.floor(s / 60); s %= 60;
    $('nextClock').textContent = (d ? d + 'd ' : '') + [h, m, s].map((x) => String(x).padStart(2, '0')).join(':');
  };
  setInterval(tick, 1000);
  const wib = (iso) => new Date(iso).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).replace(',', ' ·') + ' PT';

  function countTo(el, to) {
    const from = Number(el.dataset.v || 0); el.dataset.v = to;
    if (reduce || from === to) { el.textContent = num(to, 4); return; }
    const t0 = performance.now(), dur = 1200, big = el.closest('.big');
    if (big && to > from) { big.classList.add('bump'); setTimeout(() => big.classList.remove('bump'), 1400); }
    const step = (t) => { const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3); el.textContent = num(from + (to - from) * e, 4); if (k < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  function render(v) {
    if (v.ca && !CA) { CA = v.ca; applyCa(); }
    NEXT = v.next; if (NEXT) { $('nextLabel').textContent = NEXT.label; tick(); }
    if (v.snapAt) $('snapAt').textContent = wib(v.snapAt);
    if (v.minHold) $('minHold').textContent = num(v.minHold, 0);
    const sk = v.sack || {};
    countTo($('sackNvda'), Number(sk.nvda || 0)); $('sackClaim').textContent = num(Number(sk.claimable || 0) + Number(sk.atPons || 0), 4) + ' NVDA';
    if (sk.address) { $('sackLink').textContent = short(sk.address); $('sackLink').href = addr(sk.address); $('fSack').textContent = short(sk.address); $('fSack').href = addr(sk.address); }
    if (v.nvda) { $('fNvda').textContent = 'NVDA ' + short(v.nvda); $('fNvda').href = addr(v.nvda); }
    if (v.coalContract) { $('fCoal').textContent = short(v.coalContract); $('fCoal').href = addr(v.coalContract); }
    const drops = v.drops || [];
    $('giftedTotal').textContent = num(drops.reduce((a, d) => a + Number(d.giftPot || 0), 0), 4) + ' NVDA';
    $('coalTotal').textContent = num(drops.reduce((a, d) => a + Number(d.coal?.burned || 0), 0), 0) + ' $SANTA';
    // calendar
    const done = new Set(drops.map((d) => d.label));
    $('calendar').innerHTML = (v.schedule || []).slice(0, 8).map((s, i) => {
      const big = /Big/.test(s.label), cls = [done.has(s.label) ? 'done' : '', NEXT && NEXT.label === s.label ? 'cur' : '', big ? 'big' : ''].join(' ');
      return `<li class="${cls}"><b>${big ? 'Big Drop' : 'Door ' + (i + 1)}</b>${esc(wib(s.at))}</li>`;
    }).join('');
    if (v.schedule && v.schedule[0]) $('firstDoor').textContent = wib(v.schedule[0].at);
    // lists
    $('niceCount').textContent = v.niceCount ?? 0; $('naughtyCount').textContent = v.naughtyCount ?? 0;
    $('niceList').innerHTML = (v.nice || []).map((h) => `<li><span>${esc(h.a)}</span><span>${num(h.santa, 0)}</span></li>`).join('') || '<li class="empty">Opens at launch</li>';
    $('naughtyList').innerHTML = (v.naughty || []).map((h) => `<li><span>${esc(h.a)}</span><span>sold or moved</span></li>`).join('') || '<li class="empty">Nobody yet. Keep it that way.</li>';
    // gift log
    if (drops.length) $('log').innerHTML = drops.map((d, i) => `
      <div class="card drop" style="--i:${i}"><div class="no">${String(d.n).padStart(2, '0')}</div>
        <h3>${esc(d.label)} · ${esc(wib(d.at))}</h3>
        <div class="amt">${num(d.giftPot, 4)}<small>NVDA GIFTED</small></div>
        <p>${d.gifts} Nice wallets got NVDA · ${d.naughty} on the Naughty list · coal burned ${num(d.coal?.burned || 0, 0)} $SANTA ${d.coal?.tx ? '(' + txl(d.coal.tx, 'coal tx') + ')' : ''} ${d.claimTx ? '· ' + txl(d.claimTx, 'claim tx') : ''}<br>
        ${(d.top || []).map((g) => `${esc(g.a)} ${num(g.nvda, 6)} ${g.tx ? txl(g.tx, '↗') : ''}`).join(' · ')}</p></div>`).join('');
  }
  async function load() {
    try { const r = await fetch('/api/santa', { cache: 'no-store' }); if (r.ok) render(await r.json()); } catch { /* engine offline: the page still works */ }
  }
  async function loadBurns() {
    try { const r = await fetch('/api/burns', { cache: 'no-store' }); if (!r.ok) return; const b = await r.json(); const dev = (b.burns || []).filter((x) => x.kind === 'devburn');
      if (dev.length) { const x = dev[dev.length - 1]; $('fDev').textContent = num(b.totals.devBurned, 0) + ' burned ↗'; $('fDev').href = EXP + '/tx/' + x.burnTx; } } catch { /* no burns yet */ }
  }
  load(); loadBurns(); setInterval(load, 30_000);



  // ---------------------------------------------------------------- candlestick chart behind Santa (drawn once, animated by CSS)
  (function drawCandles() {
    const svg = $('candles'); if (!svg) return;
    const W = 460, H = 340, n = 18, gap = W / (n + 1), bw = Math.max(8, gap * 0.52);
    // a rising chart with a few red candles, deterministic so it looks the same for everyone
    let seed = 7; const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
    const bars = []; let p = 250;
    for (let i = 0; i < n; i++) {
      const down = i === 4 || i === 9 || i === 13;
      const o = p, c = down ? p + 14 + rnd() * 16 : p - (12 + rnd() * 20);
      const hi = Math.min(o, c) - (6 + rnd() * 14), lo = Math.max(o, c) + (6 + rnd() * 12);
      bars.push({ o, c, hi, lo, down }); p = c;
    }
    const ns = 'http://www.w3.org/2000/svg', el = (t, a) => { const e = document.createElementNS(ns, t); for (const k in a) e.setAttribute(k, a[k]); return e; };
    const grid = el('g', { class: 'grid' }); for (let y = 60; y < H; y += 70) grid.appendChild(el('line', { x1: 0, x2: W, y1: y, y2: y })); svg.appendChild(grid);
    let ma = '';
    bars.forEach((b, i) => {
      const x = gap * (i + 1), top = Math.min(b.o, b.c), h = Math.max(4, Math.abs(b.c - b.o));
      const g = el('g', { class: 'c ' + (b.down ? 'dn' : 'up') + (i === n - 1 ? ' live' : ''), style: '--i:' + i });
      g.appendChild(el('line', { x1: x, x2: x, y1: b.hi, y2: b.lo, 'stroke-width': 2 }));
      g.appendChild(el('rect', { x: x - bw / 2, y: top, width: bw, height: h, rx: 2 }));
      svg.appendChild(g);
      const m = bars.slice(Math.max(0, i - 3), i + 1).reduce((a, k) => a + k.c, 0) / Math.min(i + 1, 4);
      ma += (i ? ' L' : 'M') + x.toFixed(1) + ' ' + (m + 18).toFixed(1);
    });
    svg.appendChild(el('path', { class: 'ma', d: ma }));
    const last = bars[n - 1], ly = last.c;
    svg.appendChild(el('line', { class: 'pline', x1: 0, x2: W, y1: ly, y2: ly }));
  })();

  // ---------------------------------------------------------------- Santa (slide 03): follows the pointer a little, reacts to the checker
  const fig = $('santaFig'), mv = $('santaMove'), bubble = $('bubble');
  const say = (t) => { bubble.textContent = t; bubble.classList.remove('say'); void bubble.offsetWidth; bubble.classList.add('say'); };
  const react = (k, t) => { fig.classList.remove('nice', 'naughty'); void fig.offsetWidth; if (k) fig.classList.add(k); say(t); };
  if (!reduce && matchMedia('(pointer:fine)').matches) {
    $('list').addEventListener('pointermove', (e) => {
      const r = fig.getBoundingClientRect();
      const x = (e.clientX - (r.left + r.width / 2)) / innerWidth, y = (e.clientY - (r.top + r.height / 2)) / innerHeight;
      mv.style.transform = 'translate(' + (x * 18).toFixed(1) + 'px,' + (y * 10).toFixed(1) + 'px) rotate(' + (x * 3).toFixed(2) + 'deg)';
    });
    $('list').addEventListener('pointerleave', () => { mv.style.transform = ''; });
  }

  // ---------------------------------------------------------------- naughty or nice checker
  $('checker').addEventListener('submit', async (e) => {
    e.preventDefault(); const a = $('addr').value.trim(), out = $('verdict');
    if (!/^0x[0-9a-fA-F]{40}$/.test(a)) { out.textContent = 'That does not look like a wallet address.'; return; }
    out.textContent = 'Santa is checking his list…'; react('', 'Hm. Checking twice…');
    try {
      const r = await fetch('/api/santa/holder?address=' + a); const j = await r.json(); if (!r.ok) throw new Error(j.error || 'error');
      if (j.list === 'nice') react('nice', 'Nice. You get NVDA tonight.');
      else if (j.list === 'naughty') react('naughty', 'Naughty. Coal for you.');
      else react('', 'Not on my list yet.');
      if (j.list === 'nice') out.innerHTML = `<b class="nice">Nice.</b> You hold ${num(j.santa, 0)} $SANTA and you're #${j.rank} on the list. Don't sell before the next drop.`;
      else if (j.list === 'naughty') out.innerHTML = `<b class="naughty">Naughty.</b> This wallet sold or moved $SANTA since the last drop. You're back on the list for the one after.`;
      else out.innerHTML = `Not on the list yet. Hold at least ${num(j.minHold, 0)} $SANTA to make it.`;
    } catch { out.textContent = 'The list opens at launch.'; react('', 'List opens at launch. Patience.'); }
  });
})();
