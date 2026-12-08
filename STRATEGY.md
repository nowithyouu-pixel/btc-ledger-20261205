# Strategy

## The game

Start with 1 BTC of paper money. Trade ETH, SOL and RAY against BTC on
15-minute candles for 288 steps (3 days). Every trade pays 0.3% and must be at
least 20% of total holdings. Score = final BTC × (1 − worst drawdown), so a
strategy is judged as much on the depth of its equity dips as on its final
balance: a 5% gain with a 5% drawdown scores below just holding BTC.

## What the practice window showed

On the kit's practice window (1–4 Dec 2026) all three assets chopped sideways
for two days, then rallied +9–11% against BTC in the last 18 hours. The kit's
momentum baseline — buy 20% on every up candle, sell on every down candle —
scored 0.621 BTC: 440 trades, 21% drawdown, eaten by fees and whipsaw. A
plain buy-and-hold of one asset scored up to 1.069, but it rides every dip
with no protection and loses in a flat or falling window.

## The bot

Per asset, independently, with exact integer arithmetic on the pBTC prices:

- **Enter** only when the trend is confirmed on two horizons at once: the
  8-candle average close is above the 32-candle average close **and** the
  close is up more than 1% over the last 8 candles. Buy 33% of total
  holdings (so all three assets can be held at once).
- **Exit** the whole position when the close falls 4% below the highest close
  seen since entry (trailing stop), or when the 8-candle average falls back
  below the 32-candle average.
- **Otherwise hold BTC.** In flat markets the two entry filters almost never
  fire together, so the bot sits out the chop and pays no fees.

The wide 4% trailing stop is deliberate: 15-minute noise is ~0.3–0.5% per
candle, so a tight stop gets shaken out of every rally, while a 4% stop lets a
real trend run and still caps the damage when it turns. (Revision note: the
stop was widened from 3% to 4% and the return lookback shortened from 12 to 8
candles — the wider stop cut RAY whipsaw exits from 9 trades to 7, and the
shorter lookback catches the rally a little earlier. Both changes were graded
individually and together on the practice window; each of the rejected
alternatives — a 1.5% entry filter, 50% position size, 5% stop, 16-candle
lookback, 4-candle fast average, 24-candle slow average, 25% size, 0.5%
entry filter — scored below this combination or below the original.)

## Local results (kit practice window, `grade-local --driver process`)

| bot | score (BTC) | final (BTC) | worst drawdown | trades |
| --- | --- | --- | --- | --- |
| this bot | 1.046 | 1.067 | 1.95% | 9 |
| momentum baseline | 0.621 | 0.788 | 21.20% | 440 |
| buy-and-hold ETH | 1.069 | 1.089 | 1.81% | 1 |
| buy-and-hold 33/33/33 | 1.054 | 1.081 | 2.45% | 3 |

This bot gives up some of buy-and-hold's rally capture in exchange for
protection: on synthetic chop-only and decline-only windows built from the
same recordings it scores 0.98 / 0.98, where buy-and-hold scores 0.96 / 0.82.
The final window is unseen data, so the trade is robustness over the best
single-window number.

## Determinism

The decision is a pure function of the candle lines seen so far. No
randomness, no clock, no network, no environment read. Two runs on the same
candles give byte-identical answers. The bot keeps its own ledger (BTC
balance, quantities, pending orders) mirroring the replay's rules, so it
never sends an order it knows cannot fill.
