# SolSafe

Check the safety of a Solana token before you buy it. Paste a mint address and get a risk report in seconds: risk score, detected risks, mint/freeze authority, holder distribution, locked liquidity, and market data.

![SolSafe — full BONK report](screenshot.png)

Live: https://minaverse.github.io/solsafe/

## Features

- **Risk score** — RugCheck score (0 = lowest risk, 100 = highest) with Good / Warning / Danger levels, plus the raw score.
- **Detected risks** — every flag RugCheck found, shown next to the score, never a bare number.
- **Authorities** — mint authority and freeze authority status (renounced or still active).
- **Holder distribution** — donut chart of the top holders, with the full top-10 list behind a "Show more" button.
- **Liquidity** — locked/burned liquidity percentage, detected lockers (Raydium, Jupiter Lock, …), and total pool liquidity.
- **Market data** — price, market cap, FDV, 24h volume, main pair, and pair age from DexScreener.
- **Live price & price chart** — candle chart (1H / 4H / 1D) from GeckoTerminal with a live price that refreshes every 30 seconds. Tokens without a DEX pool show "chart not available" instead.
- **Result page** — every check opens on its own full page (shareable via `?mint=…`, browser back button works). Right under the token name there are quick links: Solscan, the token's X/Twitter (only when the pair lists one), and "Buy on DEX" (opens the main pair on DexScreener).
- **Collapsible sidebar** — on desktop the sidebar collapses to icons only (preference saved); on mobile it opens as an off-canvas drawer from a hamburger button.
- **Trending Tokens** — the Solana tokens with the most trading activity right now, with 1H / 6H / 24H filters; tap "Check" on any row to check that token. Trending is not a safety signal. Data: GeckoTerminal.
- **Settings** — language, light/dark theme, default chart timeframe, live-price auto-refresh on/off, and clear-history, all saved on your device.
- **Bilingual UI** — Indonesian and English, with a toggle (default: Indonesian).
- **Light & dark mode** — with a toggle, saved on your device.
- **Shareable results** — every check is reflected in the URL (`?mint=…`).
- **History** — your last 10 checks, stored locally in your browser.

## How to use

1. Open https://minaverse.github.io/solsafe/
2. Paste a Solana token mint address — or tap one of the trending-token chips under the input (top 3 trending tokens; SOL / BONK / JUP are shown as a fallback if trending data cannot load).
3. Read the report. Green does not mean "safe": it means RugCheck found few or no issues. Always do your own research.

## Data sources

| Source | Used for | Key needed |
| --- | --- | --- |
| [RugCheck API](https://api.rugcheck.xyz) | Risk score, risks, authorities, holders, locked liquidity | No |
| [DexScreener API](https://api.dexscreener.com) | Price, market cap, FDV, volume, pairs, live price | No |
| [GeckoTerminal API](https://api.geckoterminal.com) | Price-chart candles (OHLCV), trending pools | No |

All data is fetched directly from your browser. There is no backend, no account, no wallet connection, and no API key.

## Fail-closed

If an API fails, times out, or returns incomplete data, SolSafe shows "Incomplete data — check manually" instead of a green verdict. A safety verdict is never shown from partial data.

## Tech

- HTML + CSS + vanilla JavaScript — no framework, no build step.
- Chart library: [TradingView Lightweight Charts v4.2.3](https://github.com/tradingview/lightweight-charts) (Apache 2.0), vendored in `lib/` — no CDN dependency at runtime.
- Hosted free on GitHub Pages.

To run locally, serve the folder with any static server, for example:

```bash
python3 -m http.server 8000
```

then open http://localhost:8000/

## Disclaimer

SolSafe only shows public data from RugCheck, DexScreener, and GeckoTerminal as an early screening layer. Scores can change over time and do not guarantee that a token is safe. This is not financial advice — always do your own research.

## License

MIT — see [LICENSE](LICENSE).
