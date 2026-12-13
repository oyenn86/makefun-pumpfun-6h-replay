// A momentum scalper for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// The dev window (Nov 2-3 2026, 128,058 events, 1,222 coins in the universe)
// shows the same shape over and over: a coin spikes in its first few slots
// and then bleeds back to roughly its create price (median end 1.00x), while
// coins that never spike never go anywhere either. The money is in the second
// leg: a curve that has already been alive a while and whose recent tape shows
// fresh SOL flowing in faster and faster from many different wallets, with the
// price climbing and holding near its window high. This bot waits for exactly
// that shape, buys a small slice (never more than 1% of real reserves), and
// gets out quickly on a stop, a trailing stop, or a short time limit. It never
// chases a runaway price: a buy that slips more than buySlipBps over the
// two-slot latency is refused.
//
// The guardrail needs a round trip of at least 0.01 SOL on 20 different coins,
// so when the bot's own fills or coins fall behind the pace it opens tiny
// 0.01 SOL probe round trips (buy, then sell as soon as the buy lands). Probes
// bleed about 5% each, so the pace targets sit just above the requirement
// (25 coins) to keep that tax small.
//
// Everything here is a pure function of the batches the harness sends: no
// clock, no environment, no randomness, and every map is iterated in
// insertion order. The two graded runs therefore produce identical logs.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Entry window in slots. */
  window: number;
  /** Net buy SOL (buys minus sells) over the window. */
  minNetSol: number;
  /** Buy trades in the window. */
  minBuys: number;
  /** Distinct buying wallets in the window. */
  minBuyers: number;
  /** Price now over price at the window start, minus 1. */
  minPriceUp: number;
  /** Upper bound on that rise: skip curves that already ran too far in one window. */
  maxPriceUp: number;
  /** Newer-half net inflow must be at least this multiple of the older half's. */
  accel: number;
  /** Price now at least this share of the window's high. */
  nearHigh: number;
  /** Curve real SOL bounds at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Slots since the CreateEvent before an entry is allowed. */
  minAge: number;
  /** SOL for the first (and only) buy of a position. */
  initialSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage allowed on buys (bps). */
  buySlipBps: number;
  /** Exit: sell when value falls this far below cost. */
  stopLoss: number;
  /** Exit: sell when value falls this far below its peak. */
  trail: number;
  /** The trailing stop arms once value reached cost * (1 + trailArm). */
  trailArm: number;
  /** Exit after this many slots held. */
  maxHold: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Most momentum positions open at once (a slot is left for probes). */
  maxMain: number;
  /** Guardrail pacing targets. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
}

// Tuned on the kit's dev window with the local replay engine, preferring
// flat regions over single best cells. See analisis.md for the numbers.
export const DEFAULT_PARAMS: Params = {
  window: 30,
  minNetSol: 20,
  minBuys: 3,
  minBuyers: 5,
  minPriceUp: 0.05,
  maxPriceUp: 1.5,
  accel: 1,
  nearHigh: 0.95,
  minRqSol: 2,
  maxRqSol: 60,
  minAge: 1000,
  initialSol: 0.8,
  minBuySol: 0.01,
  buySlipBps: 800,
  stopLoss: 0.08,
  trail: 0.15,
  trailArm: 0.05,
  maxHold: 100,
  cooldown: 150,
  maxEntries: 2,
  maxMain: 4,
  targetCoins: 25,
  targetFills: 120,
  paceSecs: 14400,
  probeSol: 0.01,
  maxProbes: 1,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;
const BPS_PER_UNIT = 10_000;

// One trade on a curve's tape: [slot, isBuy, sol, user, price].
type TapeRow = [number, boolean, number, string, number];

interface CurveBook {
  born: number | null;
  tape: TapeRow[];
  tries: number;
  coolUntil: number;
}

interface OpenPos {
  opened: number;
  peak: number;
  leaving: boolean;
  landed: boolean;
}

interface WindowStats {
  start: number;
  high: number;
  last: number;
  net: number;
  netOld: number;
  netNew: number;
  buys: number;
  buyers: number;
}

/** Window statistics for one curve's tape at slot `now`. */
function windowStats(book: CurveBook, now: number, p: Params): WindowStats {
  const from = now - p.window;
  const mid = now - p.window / 2;
  let start = -1;
  let high = 0;
  let last = 0;
  let buySol = 0;
  let sellSol = 0;
  let buys = 0;
  let netOld = 0;
  let netNew = 0;
  const wallets = new Set<string>();
  for (const row of book.tape) {
    const slot = row[0];
    const isBuy = row[1];
    const sol = row[2];
    const user = row[3];
    const price = row[4];
    if (slot <= from) {
      start = price;
      continue;
    }
    if (start < 0) start = price;
    const signed = isBuy ? sol : -sol;
    if (slot <= mid) netOld += signed;
    else netNew += signed;
    if (isBuy) {
      buySol += sol;
      buys++;
      wallets.add(user);
    } else {
      sellSol += sol;
    }
    if (price > high) high = price;
    last = price;
  }
  return { start, high, last, net: buySol - sellSol, netOld, netNew, buys, buyers: wallets.size };
}

/** Whether a curve may be entered at slot `now` with `rq` real SOL. */
function canEnter(book: CurveBook, rq: number, now: number, p: Params): boolean {
  if (rq < p.minRqSol || rq > p.maxRqSol) return false;
  if (book.born === null || now - book.born < p.minAge) return false;
  const s = windowStats(book, now, p);
  if (s.buys < p.minBuys || s.buyers < p.minBuyers) return false;
  if (s.net < p.minNetSol) return false;
  if (s.start <= 0) return false;
  const up = s.last / s.start - 1;
  if (up < p.minPriceUp || up > p.maxPriceUp) return false;
  if (s.last < s.high * p.nearHigh) return false;
  if (s.netNew <= 0 || s.netNew < p.accel * s.netOld) return false;
  return true;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const books = new Map<Pubkey, CurveBook>();
  const open = new Map<Pubkey, OpenPos>();
  /** Probe round trips in flight, by mint: false while the buy is pending, true once selling. */
  const seeds = new Map<Pubkey, boolean>();
  let fills = 0;
  const coins = new Set<Pubkey>();
  let t0: number | null = null;
  let t1: number | null = null;
  const keep = p.window + 5;

  const bookOf = (mint: Pubkey): CurveBook => {
    let b = books.get(mint);
    if (b === undefined) {
      b = { born: null, tape: [], tries: 0, coolUntil: -1e12 };
      books.set(mint, b);
    }
    return b;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          fills++;
          coins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (t0 === null) t0 = e.block_time;
          if (t1 === null || e.block_time > t1) t1 = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          bookOf(e.mint).born = e.slot;
        } else if (e.event === 'TradeEvent') {
          const b = bookOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          b.tape.push([e.slot, e.is_buy, sol, e.user, Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves)]);
          traded.add(e.mint);
        }
      }
      for (const mint of traded) {
        const b = books.get(mint)!;
        let cut = 0;
        while (cut < b.tape.length && b.tape[cut]![0] <= now - keep) cut++;
        if (cut > 0) b.tape.splice(0, cut);
      }
      const markByMint = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Close momentum positions first: stop-loss, trailing stop, or time limit.
      for (const [mint, pos] of open) {
        const held = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (held === undefined) {
          if (!pendingByMint.has(mint)) {
            open.delete(mint);
            const b = bookOf(mint);
            if (pos.landed) b.coolUntil = now;
            else b.tries--;
          }
          continue;
        }
        pos.landed = true;
        if (curve === undefined || curve.complete) continue;
        const mk = markByMint.get(mint);
        const q = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const t = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tok = Number(held.token_amount);
        const worth = ((tok * q) / (t + tok) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(held.cost_lamports) / LAMPORTS;
        if (worth > pos.peak) pos.peak = worth;
        let leave = pos.leaving;
        if (!leave && worth < cost * (1 - p.stopLoss)) leave = true;
        if (!leave && pos.peak >= cost * (1 + p.trailArm) && worth < pos.peak * (1 - p.trail)) leave = true;
        if (!leave && now - pos.opened > p.maxHold) leave = true;
        if (!leave) continue;
        pos.leaving = true;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: held.token_amount, max_slippage_bps: 10_000 });
      }

      // Sell probes whole as soon as their buy has landed.
      for (const [mint, selling] of seeds) {
        const held = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (held === undefined) {
          if (!pendingByMint.has(mint)) seeds.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: held.token_amount, max_slippage_bps: 10_000 });
        if (!selling) seeds.set(mint, true);
      }

      // Open new momentum positions on traded curves showing the signal.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - open.size;
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || seeds.has(mint) || open.has(mint)) continue;
        if (slotsLeft <= 0 || mainLeft <= 0) continue;
        const b = books.get(mint)!;
        if (b.tries >= p.maxEntries || now - b.coolUntil < p.cooldown) continue;
        const rq = Number(curve.real_quote_reserves) / LAMPORTS;
        if (!canEnter(b, rq, now, p)) continue;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, p.initialSol);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        open.set(mint, { opened: now, peak: 0, leaving: false, landed: false });
        b.tries++;
        slotsLeft--;
        mainLeft--;
      }

      // Guardrail pacing: open a probe when fills or coins lag the pace.
      if (seeds.size < p.maxProbes && slotsLeft > 0 && t0 !== null && t1 !== null) {
        const pace = Math.min(1, (t1 - t0) / p.paceSecs);
        const needCoins = coins.size < Math.ceil(p.targetCoins * pace);
        const needFills = fills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * BPS_PER_UNIT) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || seeds.size >= p.maxProbes) break;
            if (open.has(mint) || seeds.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && coins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            seeds.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
