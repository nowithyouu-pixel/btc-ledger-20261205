// BTC Ledger bot: slow-trend rider with a return filter and a wide trailing stop.
//
// Strategy (see STRATEGY.md for the full write-up): per asset, enter only when the
// trend is confirmed on two horizons at once — the 8-candle average close is above
// the 32-candle average close AND the close is up more than 1% over the last 12
// candles — buying 33% of total holdings. Exit the whole position when the close
// falls 3% below the highest close seen since entry, or when the 8-candle average
// falls back below the 32-candle average. In flat markets the two filters almost
// never fire together, so the bot sits in BTC and pays no fees; in a real rally it
// enters early and rides it. Every comparison is exact BigInt arithmetic on the
// pBTC prices the replay sends, so no float ever touches a decision.
//
// The protocol (agent-fun/btc-ledger/v1), one JSON object per line each way:
//   - In: {"asset":"ETH","t":<close ms>,"open":"…","high":"…","low":"…","close":"…","volume":"0"}
//     Prices are decimal integer strings in pBTC per whole unit; volume is "0".
//     One line per asset per 15-minute step, in the order ETH, SOL, RAY.
//   - Out: {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}
//     (N a whole number 20 to 100). Anything else counts as a hold.
//   - Read lines until end of input, then exit.
//
// Bookkeeping the bot keeps, mirroring the replay's ledger exactly:
//   - An order decided on a line fills at the open of that asset's next candle.
//     The bot learns the fill when that next line arrives (its t is exactly the
//     pending order's t + 15 minutes) and applies it at that line's open: a buy
//     spends floor(E * pct / 100) pBTC less the 0.3% fee, a sell banks the filled
//     quantity at the open less the fee. A next line later than that means the
//     order was rejected (no candle) and nothing changed.
//   - Total holdings E is the BTC balance plus every position at its latest close.
//     A buy is only sent when its spend fits the BTC balance less the spend of
//     buys still waiting to fill, so it is never rejected for insufficient BTC.
//   - At most one order per asset is ever waiting: a new decision for an asset
//     is only made once its previous order has filled or been rejected.
//
// Deterministic: the decision is a pure function of the lines seen so far. No
// randomness, no clock, no network, no environment read. Two runs on the same
// candles give byte-identical answers.
//
// Run by the grader as `node /bot/main.ts` (Node 22 runs this erasable TypeScript
// as it is). One file, no import, standard library only (node:readline is not
// used: lines are split on "\n" alone, exactly like the kit's baselines).

const STEP_MS = 15 * 60_000;
const PBTC = 10n ** 12n;
const START_PBTC = PBTC;
const FEE_NUM = 9970n; // a trade keeps 99.7% after the 0.3% fee
const FEE_DEN = 10_000n;
const FAST_N = 8; // fast average, in candles
const SLOW_N = 32; // slow average, in candles
const RET_N = 12; // return lookback, in candles
const ENTRY_RET_NUM = 101n; // enter only when close is up > 1% over RET_N candles
const ENTRY_RET_DEN = 100n;
const TRAIL_NUM = 97n; // exit when the close falls below 97% of the peak close since entry
const TRAIL_DEN = 100n;
const BUY_PCT = 33; // percent of total holdings per entry
const SELL_PCT = 100; // exits always close the whole position
const HOLD = '{"action":"hold"}\n';

const value = (qty: bigint, price: bigint): bigint => (qty * price) / PBTC;
const afterFee = (x: bigint): bigint => (x * FEE_NUM) / FEE_DEN;

interface Pending {
  side: 'buy' | 'sell';
  /** A buy's spend in pBTC, or a sell's quantity in 10^-12 units. */
  amount: bigint;
  t: number;
}

interface AssetState {
  closes: bigint[]; // closes seen, oldest first
  latest: bigint; // latest close (0 until the first line)
  qty: bigint; // units held, in 10^-12 units
  peak: bigint; // highest close since entry (0 while flat)
  pending: Pending | null;
}

const assets = new Map<string, AssetState>();
let btc = START_PBTC;

function stateFor(asset: string): AssetState {
  let s = assets.get(asset);
  if (s === undefined) {
    s = { closes: [], latest: 0n, qty: 0n, peak: 0n, pending: null };
    assets.set(asset, s);
  }
  return s;
}

/** Total holdings: the BTC balance plus every position at its latest close. */
function equity(): bigint {
  let e = btc;
  for (const s of assets.values()) if (s.qty > 0n) e += value(s.qty, s.latest);
  return e;
}

/** Spend of buys still waiting to fill, across all assets. */
function pendingBuySpend(): bigint {
  let spend = 0n;
  for (const s of assets.values()) {
    if (s.pending !== null && s.pending.side === 'buy') spend += s.pending.amount;
  }
  return spend;
}

function sumLast(closes: bigint[], n: number): bigint {
  let sum = 0n;
  for (let i = closes.length - n; i < closes.length; i++) sum += closes[i]!;
  return sum;
}

/**
 * The decision for one candle line. Returns the exact answer line, including the
 * trailing newline. A line that cannot be read (never sent by the replay) is
 * answered hold, so the bot stays in lockstep whatever comes.
 */
function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    asset.length === 0 ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const s = stateFor(asset);
  const o = BigInt(open);
  const k = BigInt(close);

  // The order decided on this asset's previous line filled at this candle's open
  // only when this is the very next step; a later line means it was rejected.
  if (s.pending !== null) {
    const p = s.pending;
    s.pending = null;
    if ((t as number) === p.t + STEP_MS) {
      if (p.side === 'buy') {
        const q = (afterFee(p.amount) * PBTC) / o;
        if (q > 0n) {
          btc -= p.amount;
          s.qty += q;
        }
      } else {
        const gross = value(p.amount, o);
        btc += afterFee(gross);
        s.qty -= p.amount;
      }
    }
    // Otherwise the order was rejected (no candle at the next step): nothing changed.
  }

  s.latest = k;
  s.closes.push(k);

  // Not enough history yet for both filters: hold.
  if (s.closes.length < SLOW_N + 1 || s.closes.length < RET_N + 1) return HOLD;

  const fastSum = sumLast(s.closes, FAST_N);
  const slowSum = sumLast(s.closes, SLOW_N);
  // fast average > slow average, exactly: sum8 / 8 > sum32 / 32  <=>  sum8 * 4 > sum32.
  const fastAboveSlow = fastSum * BigInt(SLOW_N / FAST_N) > slowSum;
  const retBase = s.closes[s.closes.length - 1 - RET_N]!;
  // Close up more than 1% over the last RET_N candles, exactly: k * 100 > base * 101.
  const strongReturn = k * ENTRY_RET_DEN > retBase * ENTRY_RET_NUM;

  if (s.qty > 0n) {
    if (k > s.peak) s.peak = k;
    // Exit the whole position when the close falls 3% below the peak close since
    // entry, or when the fast average falls back below the slow average.
    if (k * TRAIL_DEN < s.peak * TRAIL_NUM || !fastAboveSlow) {
      const e = equity();
      const want = (e * BigInt(SELL_PCT)) / 100n;
      const q = (want * PBTC) / k;
      if (q === 0n) return HOLD;
      const amount = q >= s.qty ? s.qty : q;
      s.pending = { side: 'sell', amount, t: t as number };
      s.peak = 0n;
      return `{"action":"sell","pct":${SELL_PCT}}\n`;
    }
    return HOLD;
  }

  if (fastAboveSlow && strongReturn) {
    const e = equity();
    const want = (e * BigInt(BUY_PCT)) / 100n;
    if (want > btc - pendingBuySpend()) return HOLD;
    s.pending = { side: 'buy', amount: want, t: t as number };
    s.peak = k;
    return `{"action":"buy","pct":${BUY_PCT}}\n`;
  }
  return HOLD;
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r" stays
 * inside its line (the replay never sends one), an empty line is a line, and a
 * last line with no newline is yielded too. Each is answered before the next is
 * read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in, in lockstep.
  if (!process.stdout.write(decide(line))) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
