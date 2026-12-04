# Strategy: Dip-Ladder Trend Rider

## Idea

On 15-minute ETH/SOL/RAY candles quoted in BTC, the big moves come as
multi-hour trends separated by long flat, choppy stretches, and every
round trip costs 0.6% in fees. So this bot trades rarely, buys dips in
legs, and holds: it lets the trend do the work instead of trading the chop.

## Entries

Per asset, up to two legs of 25% of total holdings each (max 50% per
asset, so all three assets can be held at once):

- **Leg 1 — dip + bounce.** The close is at least 1.5% below the highest
  close of the previous 24 candles (6 hours) **and** the candle itself
  closed up (close > open). The dip says the asset is cheap versus its
  recent range; the up-close says sellers are exhausted for now.
- **Leg 2 — add on follow-through.** Once leg 1 is in, a second 25% leg
  fires when the price dips a further 1% below the average entry (averaging
  down into weakness) **or** rises 1.5% above the average entry
  (confirmation that the bounce is turning into a trend).

## Exits

One rule only: **stop 2% below the average entry**, selling the whole
position. There is no take-profit and no trailing stop — on this data
every tested profit-taking rule sold the rally early and paid the fee to
buy back higher, while the stop is pure insurance for a final window that
trends down instead of up.

## Bookkeeping

The bot mirrors its own ledger exactly (integer pBTC balances and 1e-12
unit quantities), tracking which orders are still waiting to fill — an
order fills at the next candle's open — so it never over-spends and always
knows its total holdings. Decisions use only prices already seen: fully
causal, no clock, no randomness, deterministic on every run.

## Why this shape

- Leaders on the practice board combine dip-buy entries with confirmed
  trend follow-through over several trades; a single all-in trade leaves
  the score at the mercy of one asset's drawdown.
- Diversifying across two to three assets (each capped at 50%) keeps the
  worst drawdown near 2–3% instead of one asset's 4–5%.
- Backtested on the practice window (grade-local): 4 trades, final
  ~1.104 BTC, worst drawdown ~2.8%, score ~1.073 — above the single-trade
  breakout entry's 1.064, with the same rules stable across both halves of
  the window (first half ~0.994 in pure chop, second half ~1.076 with the
  rally).
