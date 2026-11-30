// TrendRush 24h — a trend-following bot for the make.fun 24h cbBTC/USDC race.
//
// Idea: 1-minute cbBTC bars are mostly noise (about 7 bps of 1-minute
// volatility) while the money moves in multi-hour trends (1%+ per hour).
// A full-size round trip costs roughly 20-40 bps in fees, slippage and pool
// impact, so the bot only trades when a real trend is under way and otherwise
// sits in cash. It rides an EMA trend with a trailing stop, and it carries
// one small "probe" trade late in the window so a flat, trendless day still
// leaves it with at least one trade for the race guardrails.
//
// Rules (all evaluated on each bar's close; every order fills at the next
// bar's open, so the decision always lags the price by one minute):
//
//   - Indicators: EMA(24) and EMA(48) over closes, each seeded as the mean
//     of its first span of closes, then stepping 2 / (span + 1) toward each
//     new close. A 30-bar momentum check: the close against the close 30
//     bars back, compared exactly with integer cross-multiplication.
//   - Core entry, when flat: EMA(24) crosses above EMA(48) on this bar AND
//     the trailing 30-minute return is at least +25 bps. Buys with all cash.
//     A 15-bar cooldown after any exit keeps it from re-entering on the
//     same whipsaw.
//   - Core exit, when holding: EMA(24) crosses back below EMA(48), OR the
//     close falls 100 bps under the highest close since entry (trailing
//     stop), OR the position is worth 150 bps under its entry cost
//     (stop-loss). Sells the whole position.
//   - Probe entry, when flat and no order has ever filled: from bar 1260
//     (hour 21:00) on, if the trailing 30-minute return is above +10 bps,
//     buys with a quarter of the cash. Same exits, but with a tighter
//     50 bps trailing stop, so the probe costs little when the bounce fades.
//   - No new entries after bar 1380: an entry that late has no time to earn
//     back its round-trip cost before the window flattens everything.
//
// The bot is fully deterministic: float64 EMA math only, no wall clock, no
// environment, no randomness, no network, no files outside the repository.
// It never trades during a warm-up (it still feeds its indicators then).

import { runBars, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const FAST_SPAN = 24;
const SLOW_SPAN = 48;
const MOM_LOOKBACK = 30;
const MOM_ENTRY_BPS = 25n;
const MOM_PROBE_BPS = 10n;
const TRAIL_BPS = 100n;
const PROBE_TRAIL_BPS = 50n;
const STOP_BPS = 150n;
const COOLDOWN_BARS = 15;
const PROBE_BAR = 1260;
const NO_ENTRY_AFTER = 1380;
const MAX_SLIPPAGE_BPS = 200;

/** One EMA: the closes it has seen until it starts, then its value. */
interface Ema {
  span: number;
  warm: number[];
  value: number | null;
}

function stepEma(e: Ema, close: number): void {
  if (e.value !== null) {
    e.value += (2 / (e.span + 1)) * (close - e.value);
    return;
  }
  e.warm.push(close);
  if (e.warm.length === e.span) e.value = e.warm.reduce((a, x) => a + x, 0) / e.span;
}

const fast: Ema = { span: FAST_SPAN, warm: [], value: null };
const slow: Ema = { span: SLOW_SPAN, warm: [], value: null };
/** Closes in bar order, for the momentum lookback. */
const closes: bigint[] = [];
/** EMA(24) - EMA(48) after the previous bar, once both EMAs are set. */
let prevGap: number | null = null;
/** Highest close since the current position was entered (raw price units). */
let peakClose = 0n;
/** What the current position cost when it was entered (micro-USDC). */
let entryCost = 0n;
/** Whether the current position is the small late probe (tighter trail). */
let probePosition = false;
/** Seq of the bar on which the last exit was decided. */
let lastExitSeq = -1000000;
/** Orders that have filled so far (from the batches' fill reports). */
let filledOrders = 0;

await runBars({
  onBatch(state, batch) {
    for (const fill of batch.fills) {
      if (fill.status === 'filled') filledOrders++;
    }
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar !== undefined) {
      const c = Number(bar.c);
      stepEma(fast, c);
      stepEma(slow, c);
      closes.push(BigInt(bar.c));
    }
    if (state.warmingUp) return [];

    const held = state.positions.get(SYMBOL);
    const gapNow = fast.value !== null && slow.value !== null ? fast.value - slow.value : null;
    const gapPrev = prevGap;
    prevGap = gapNow;

    if (held !== undefined) {
      const close = state.close(SYMBOL)!;
      if (close > peakClose) peakClose = close;
      const value = state.value(SYMBOL, held.qty);
      const trail = probePosition ? PROBE_TRAIL_BPS : TRAIL_BPS;
      const trailHit = close * 10000n < peakClose * (10000n - trail);
      const stopHit = value * 10000n < entryCost * (10000n - STOP_BPS);
      const crossDown = gapPrev !== null && gapNow !== null && gapNow < 0 && gapPrev >= 0;
      if (trailHit || stopHit || crossDown) {
        lastExitSeq = state.seq;
        probePosition = false;
        entryCost = 0n;
        peakClose = 0n;
        const sell: SellInput = { side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [sell];
      }
      return [];
    }

    // Flat: look for an entry.
    if (gapNow === null || gapPrev === null) return [];
    if (state.seq > NO_ENTRY_AFTER) return [];
    if (state.seq - lastExitSeq < COOLDOWN_BARS) return [];
    if (closes.length <= MOM_LOOKBACK) return [];
    const close = closes[closes.length - 1]!;
    const then = closes[closes.length - 1 - MOM_LOOKBACK]!;
    const momUp = (n: bigint): boolean => close * 10000n >= then * (10000n + n);

    const crossUp = gapNow > 0 && gapPrev <= 0;
    if (crossUp && momUp(MOM_ENTRY_BPS)) {
      const room = state.weightRoom(SYMBOL);
      let amount = state.cash < room ? state.cash : room;
      if (amount < BigInt(state.hello.fees.min_notional_quote_units)) return [];
      entryCost = amount;
      peakClose = close;
      probePosition = false;
      const buy: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS };
      return [buy];
    }

    // Probe: no fill all day and the window is nearly over — take a small
    // position on any modest bounce so the entry still meets the guardrails.
    if (filledOrders === 0 && state.seq >= PROBE_BAR && close * 10000n > then * (10000n + MOM_PROBE_BPS)) {
      let amount = state.cash / 4n;
      const room = state.weightRoom(SYMBOL);
      if (amount > room) amount = room;
      if (amount < BigInt(state.hello.fees.min_notional_quote_units)) return [];
      entryCost = amount;
      peakClose = close;
      probePosition = true;
      const buy: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS };
      return [buy];
    }
    return [];
  },
});
