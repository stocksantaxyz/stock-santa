// Verifies the deployed contracts on Sourcify (Robinhood Chain 4663): node verify-sourcify.cjs SantaSack <address>
const fs = require('fs'), path = require('path'); const [name, addr] = process.argv.slice(2);
if (!/^Santa(Sack|Coal)$/.test(name || '') || !/^0x[0-9a-fA-F]{40}$/.test(addr || '')) { console.error('usage: node verify-sourcify.cjs <SantaSack|SantaCoal> <address>'); process.exit(1); }
(async () => {
  const body = { stdJsonInput: JSON.parse(fs.readFileSync(path.join(__dirname, name + '.standard-input.json'))), compilerVersion: '0.8.26+commit.8a97fa7a', contractIdentifier: `${name}.sol:${name}` };
  const r = await (await fetch('https://sourcify.dev/server/v2/verify/4663/' + addr, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json(); console.log(r);
  for (let i = 0; r.verificationId && i < 15; i++) { await new Promise((s) => setTimeout(s, 3000)); const j = await (await fetch('https://sourcify.dev/server/v2/verify/' + r.verificationId)).json(); if (j.isJobCompleted) { console.log(j.contract || j.error); break; } }
})();
