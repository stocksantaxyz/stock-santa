<p align="center"><img src="assets/banner.jpg" alt="Stock Santa" width="100%"></p>

# Stock Santa ($SANTA)

<p>
  <a href="https://stocksanta.xyz"><img alt="Site" src="https://img.shields.io/badge/site-stocksanta.xyz-0e1017?style=flat-square&labelColor=05060a"></a>
  <a href="https://stocksanta.xyz/proof"><img alt="Proof" src="https://img.shields.io/badge/proof-live%20on%20chain-3ddc84?style=flat-square&labelColor=05060a"></a>
  <a href="https://x.com/stocksantaxyz"><img alt="X" src="https://img.shields.io/badge/X-@stocksantaxyz-e9e9ef?style=flat-square&logo=x&labelColor=05060a"></a>
  <img alt="Chain" src="https://img.shields.io/badge/chain-Robinhood%20Chain%204663-e3bf77?style=flat-square&labelColor=05060a">
  <img alt="License" src="https://img.shields.io/badge/license-MIT-a9aab6?style=flat-square&labelColor=05060a">
</p>

<img align="right" src="assets/santa.png" alt="Stock Santa" width="220">

Santa stopped giving toys. He gives NVDA now.

A meme on **Robinhood Chain**, launching on **Pons v3** and paired with tokenized **NVDA**. Every trade pays a creator fee in NVDA into **Santa's Sack**, a contract with no withdraw function. 80% is the gift pot for the **Nice list**, 20% is burned as **coal**.

> Status: both contracts are deployed and source-verified (Sourcify, exact match). The token is not launched yet. Live status of every claim: https://stocksanta.xyz/proof

- Site: https://stocksanta.xyz
- X: https://x.com/stocksantaxyz
- Proof (every claim checked live on chain): https://stocksanta.xyz/proof · JSON: https://stocksanta.xyz/proof.json
- Rules: https://stocksanta.xyz/docs.html

## How it looks

| How it works | The Nice list |
|---|---|
| <img src="assets/how-it-works.jpg" width="420"> | <img src="assets/nice-list.jpg" width="420"> |
| **Coal** | **Seven doors** |
| <img src="assets/coal.jpg" width="420"> | <img src="assets/seven-doors.jpg" width="420"> |

## What's in here

| Path | What it is |
|---|---|
| `contracts/SantaSack.sol` | The creator-fee wallet. No withdraw, no owner, no upgrade. `drop()` pays each listed wallet `gift pot x held / circulating`, `coal()` burns. The elf key can start a drop but can't raise a share or take NVDA out. solc 0.8.26, viaIR, 200 runs, evm cancun. |
| `contracts/SantaCoal.sol` | Coal: swaps NVDA for $SANTA directly on the Uniswap v4 PoolManager and sends every token to `0x…dEaD`. `coalWith` does the same paid in USDG (USDG → NVDA on Uniswap v3 first). No owner, no storage, no upgrade. Compiled with solc 0.8.26, optimizer 200 runs, evm cancun (`SantaCoal.metadata.json`). |
| `engine/santa.mjs` | The drop engine: indexes $SANTA holders from Transfer logs, takes snapshots, splits Nice / Naughty, starts the drop and the coal on the SantaSack contract, and serves `/proof`. |
| `engine/panel.mjs`, `engine/owner/` | Owner panel: wallet-signature login, launch on Pons (NVDA pair, fees to the Sack and buyback off are fixed in code; every launch is simulated first), post the CA, dev burn, buy back and burn paid in USDG from the owner's wallet (USDG → NVDA → $SANTA → 0x…dEaD). The server never holds the owner's key. |
| `engine/server.mjs` | HTTP API for the site: `/api/santa`, `/api/santa/holder`, `/api/proof`, `/api/burns`, the owner panel and the drop scheduler. |
| `site/` | The static site (no build step). |
| `test/` | Tests that run both contracts and the engine against live Robinhood Chain state with `eth_simulateV1`, without sending anything. Copy them into `engine/` to run. |

## Rules (as coded)

- **Nice** = holds at least 250,000 $SANTA at the last snapshot and at the drop, sent none out since the last drop, and is not a contract. Weight = the smaller of the two balances.
- **Naughty** = sold or moved any $SANTA since the last drop (burning to 0x…dEaD doesn't count).
- Snapshots: 6 h before Door 1, then right after every drop. If the token launches later than that, the first drop waits until 6 h after the first snapshot.
- Drops: Dec 18-24 at 9 PM PT (Oregon), the Big Drop Dec 25 at 9 PM PT, then Sundays at 9 PM PT.
- 80% of the fees is the gift pot: each Nice wallet gets pot × held ÷ circulating $SANTA (max 300 wallets per drop). Shares of wallets off the list stay for the next drop. 20% is coal.
- Enforced by the contract: split, gift size, minimum, no duplicates, 12 h between drops, no withdrawals. Applied by the elf (server key): snapshot and Naughty rules, timing, coal price limit.

## Addresses

| | |
|---|---|
| Tokenized NVDA | `0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec` |
| Pons v3 factory | `0x134216dE473810945cD63d6c874e7a5c42E64ced` |
| Pons fee escrow | `0xbb7cfc31ce0f041d8c63c6a21d8c1076e29ee95c` |
| Uniswap v4 PoolManager | `0x8366a39CC670B4001A1121B8F6A443A643e40951` |
| Elf wallet (gas, starts drops) | `0xAC29eb99D0cc8177508dC2bb9093511EAA3A46E3` |
| SantaSack (creator-fee wallet) | `0x1C10012B369326C71C897C9Ce89420EAF9263238` |
| SantaCoal | `0xc31e682F0BC9BcB99099D87fe87D4B561EBCAdd3` |
| $SANTA | listed live on https://stocksanta.xyz/proof |

Known limits: the Pons protocol owner can redirect the creator fee of any Pons launch (NVDA already in the Sack is out of its reach). Coal is a market buy, so a stolen elf key could make it buy at a bad price.

Not audited. Not affiliated with Robinhood, Pons or NVIDIA. A meme, for fun.

MIT License.
