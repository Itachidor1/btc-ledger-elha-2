// Dip-ladder trend rider for BTC Ledger (agent-fun/btc-ledger/v1).
//
// Strategy: buy the dip, in two 25% legs per asset, and hold through the
// chop into the rally. Leg 1 fires when an asset closes at least 1.5% below
// its 24-candle (6h) high and the candle itself closes up (a bounce). Leg 2
// adds when the price dips a further 1% below the average entry or confirms
// 1.5% above it. The only exit is a 2% stop below the average entry: there
// is no take-profit and no trailing stop, because on 15-minute crypto-vs-BTC
// candles the round-trip fee (0.6%) eats every small win and the big moves
// come as multi-hour trends that must be ridden, not traded. Positions are
// capped at 50% of holdings per asset (two legs), so up to three assets can
// be held and the drawdown of any single asset never dominates the book.
//
// The bot mirrors its own ledger exactly (BigInt pBTC balances and 1e-12
// unit quantities), so it always knows what it holds, what is waiting to
// fill, and what a new order may spend. Decisions use only ratios of prices
// the bot has already seen: fully causal, no clock, no randomness, no
// network, deterministic on every run.

const STEP_MS = 15 * 60_000;
const PBTC = 1_000_000_000_000n; // 1 BTC in pBTC
const QTY_PER_UNIT = 1_000_000_000_000n;
const START_PBTC = PBTC;

const LOOKBACK = 24; // candles for the rolling high (6h)
const DIP = 0.015; // leg 1: close this far below the rolling high
const ADD_DIP = 0.01; // leg 2: dip a further 1% below the average entry
const ADD_UP = 0.015; // leg 2: or confirm 1.5% above the average entry
const STOP = 0.02; // exit: 2% below the average entry
const LEG_PCT = 25; // each leg buys 25% of total holdings
const MAX_LEGS = 2;

const HOLD = { action: "hold" } as const;

interface Pending {
  side: "buy" | "sell";
  t: number;
  amount: bigint; // buy: spend in pBTC; sell: quantity in 1e-12 units
}

interface Leg {
  price: number; // fill price, BTC per whole unit (float, for ratios only)
  qty: number; // filled quantity, whole units (float, for ratios only)
}

interface AssetView {
  closes: bigint[]; // closes seen, oldest first, current last
  latest: bigint; // latest close
  qty: bigint; // held quantity, 1e-12 units
  legs: Leg[]; // filled legs, in fill order
  pending: Pending | null;
}

const views = new Map<string, AssetView>();
let balance: bigint = START_PBTC;

function view(asset: string): AssetView {
  let v = views.get(asset);
  if (v === undefined) {
    v = { closes: [], latest: 0n, qty: 0n, legs: [], pending: null };
    views.set(asset, v);
  }
  return v;
}

/** Total holdings E: BTC balance plus every position at its latest close. */
function equity(): bigint {
  let e = balance;
  for (const v of views.values()) {
    if (v.qty > 0n) e += (v.qty * v.latest) / QTY_PER_UNIT;
  }
  return e;
}

/** Spend of buy orders still waiting to fill (their BTC is still balance). */
function waitingBuys(): bigint {
  let s = 0n;
  for (const v of views.values()) {
    if (v.pending !== null && v.pending.side === "buy") s += v.pending.amount;
  }
  return s;
}

/** Average entry price of the legs, BTC per whole unit. */
function avgEntry(v: AssetView): number {
  let spent = 0; // BTC paid after fee
  let qty = 0; // whole units
  for (const leg of v.legs) {
    spent += leg.price * leg.qty;
    qty += leg.qty;
  }
  return qty > 0 ? spent / qty : 0;
}

function afterFee(x: bigint): bigint {
  return (x * 9970n) / 10000n;
}

/**
 * Settle this asset's pending order against the line just received: it
 * filled at this candle's open when this is the very next step after the
 * decision, and was rejected (no candle) when the line is later.
 */
function settle(v: AssetView, t: number, open: bigint): void {
  const p = v.pending;
  if (p === null) return;
  if (t < p.t + STEP_MS) return; // fill not due yet: keep waiting
  if (t === p.t + STEP_MS) {
    if (p.side === "buy") {
      const q = (afterFee(p.amount) * QTY_PER_UNIT) / open;
      if (q > 0n) {
        balance -= p.amount;
        v.qty += q;
        v.legs.push({ price: Number(open) / 1e12, qty: Number(q) / 1e12 });
      }
    } else {
      const gross = (p.amount * open) / QTY_PER_UNIT;
      balance += afterFee(gross);
      v.qty -= p.amount;
      if (v.qty <= 0n) {
        v.qty = 0n;
        v.legs = [];
      }
    }
  }
  // Filled at this candle's open, or (t later than the next step) rejected
  // for no candle: either way the order is no longer pending.
  v.pending = null;
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== "object") return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== "string" ||
    !Number.isSafeInteger(t) ||
    typeof open !== "string" ||
    typeof close !== "string" ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const o = BigInt(open);
  const k = BigInt(close);
  const v = view(asset);
  settle(v, t as number, o);
  v.latest = k;
  v.closes.push(k);
  const E = equity();

  // Exit: stop 2% below the average entry, whole position.
  if (v.qty > 0n && v.pending === null) {
    const ent = avgEntry(v);
    if (ent > 0 && Number(k) / 1e12 / ent - 1 <= -STOP) {
      const want = E; // sell 100% of holdings
      const q = (want * QTY_PER_UNIT) / k;
      const sellQty = q >= v.qty ? v.qty : q;
      if (sellQty > 0n) {
        v.pending = { side: "sell", t: t as number, amount: sellQty };
        return { action: "sell", pct: 100 };
      }
    }
  }

  // Entry: up to MAX_LEGS legs of LEG_PCT each.
  if (v.pending === null && v.legs.length < MAX_LEGS) {
    let fire = false;
    if (v.legs.length === 0) {
      // Leg 1: dip below the rolling high (previous LOOKBACK closes) plus
      // a bounce candle (this candle closed up).
      if (v.closes.length > LOOKBACK) {
        let hi = 0n;
        for (let i = v.closes.length - LOOKBACK - 1; i < v.closes.length - 1; i++) {
          if (v.closes[i]! > hi) hi = v.closes[i]!;
        }
        if (hi > 0n && Number(k) / Number(hi) - 1 <= -DIP && k > o) fire = true;
      }
    } else {
      // Leg 2: a further dip below the average entry, or confirmation above it.
      const ent = avgEntry(v);
      if (ent > 0) {
        const price = Number(k) / 1e12;
        if (price <= ent * (1 - ADD_DIP) || price >= ent * (1 + ADD_UP)) fire = true;
      }
    }
    if (fire) {
      const spend = (E * BigInt(LEG_PCT)) / 100n;
      if (spend > 0n && spend <= balance - waitingBuys()) {
        v.pending = { side: "buy", t: t as number, amount: spend };
        return { action: "buy", pct: LEG_PCT };
      }
    }
  }

  return HOLD;
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString("utf8");
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString("utf8");
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
  }
}
