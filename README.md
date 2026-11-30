![make.fun](https://make.fun/badge/btc-race-24h-20261130-0200.svg)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/kaamuhdi/btc-race-24h/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/kaamuhdi/btc-race-24h/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)

# TrendRush 24h

A trend-following bot for the make.fun competition
[Race a BTC trading bot live for 24 hours](https://make.fun/bounty/btc-race-24h-20261130-0200)
(`btc-race-24h-20261130-0200`).

It trades cbBTC/USDC on 1-minute on-chain bars with $1,000 of paper money,
long only. 1-minute bars are mostly noise (about 7 bps of 1-minute
volatility) while the money moves in multi-hour trends (1%+ per hour), and a
full-size round trip costs roughly 20–40 bps in fees, slippage and pool
impact — so the bot only trades when a real trend is under way and otherwise
sits in cash.

## How it works

- **Indicators:** EMA(24) and EMA(48) over closes, each seeded as the mean of
  its first span of closes. A 30-bar momentum check compares the close with
  the close 30 bars back.
- **Core entry, when flat:** EMA(24) crosses above EMA(48) **and** the
  trailing 30-minute return is at least +25 bps. Buys with all cash. A
  15-bar cooldown after any exit keeps it from re-entering on the same
  whipsaw.
- **Core exit, when holding:** EMA(24) crosses back below EMA(48), **or**
  the close falls 100 bps under the highest close since entry (trailing
  stop), **or** the position is worth 150 bps under its entry cost
  (stop-loss). Sells the whole position.
- **Probe entry:** if no order has ever filled and the window is nearly over
  (from bar 1260, hour 21:00), it buys a quarter of the cash on any
  30-minute return above +10 bps, with a tighter 50 bps trailing stop — so a
  flat, trendless day still leaves at least one trade for the race
  guardrails, at small cost.
- **No new entries after bar 1380:** an entry that late has no time to earn
  back its round-trip cost before the window flattens everything.

Every order is decided on a bar's close and fills at the next bar's open.
The bot is fully deterministic: float64 EMA math only, no wall clock, no
environment, no randomness, no network, no files outside the repository.

## Dev-window results (kit, `grade-local`, process driver)

| Bot | Net PnL | Trades | Max drawdown | Return |
| --- | --- | --- | --- | --- |
| **TrendRush 24h** | **+$13.45** | 6 | 1.03% | +1.35% |
| buy-and-hold (house) | −$2.77 | 1 | 2.78% | −0.28% |
| momentum (house) | −$3.26 | 1 | 2.78% | −0.33% |
| rsi-bollinger | −$48.08 | 19 | 4.81% | −4.81% |
| adx-momentum | −$22.29 | 26 | 2.53% | −2.23% |
| ema-cross (house) | −$86.30 | 58 | 9.09% | −8.63% |
| hold-cash (house) | $0.00 | 0 | 0.00% | 0.00% |

TrendRush makes its money in three round trips in the trending second half
of the dev window (hours 13–21) and sits out the flat first half and the
downtrend hours 10–12 entirely. The probe never fires on the dev window
(the first core trade lands at bar 794); on a flat first-half-only window it
fires once and costs about $1.67.

Two runs on the same dev data produce byte-identical action logs
(deterministic).

## Layout

- `main.ts` — the bot (Node 22, TypeScript, standard library only).
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's
  `sdk/makefun-bars.ts` shim.
- `LICENSE` — MIT.

## Verify locally

```sh
node cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```
