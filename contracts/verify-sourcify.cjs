// Verifies a deployed SantaCoal on Sourcify (Robinhood Chain 4663): node verify-sourcify.cjs <address>
const fs = require('fs'), path = require('path');
const addr = process.argv[2]; if (!/^0x[0-9a-fA-F]{40}$/.test(addr || '')) { console.error('usage: node verify-sourcify.cjs <SantaCoal address>'); process.exit(1); }
(async () => {
  const fd = new FormData();
  fd.append('address', addr); fd.append('chain', '4663');
  fd.append('files', new Blob([fs.readFileSync(path.join(__dirname, 'SantaCoal.metadata.json'))]), 'metadata.json');
  fd.append('files', new Blob([fs.readFileSync(path.join(__dirname, 'SantaCoal.sol'))]), 'SantaCoal.sol');
  const r = await fetch('https://sourcify.dev/server/verify', { method: 'POST', body: fd });
  console.log(r.status, (await r.text()).slice(0, 600));
  console.log('check: https://repo.sourcify.dev/4663/' + addr);
})();
