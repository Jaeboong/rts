import type { Team } from '../types';
import type { World } from './world';

// Phase 68-C: per-team income visibility for the Commander prompt.
//
// Every tick we sample (world.resources[team], world.gas[team]) for both teams
// into a fixed-size ring buffer. `incomePerMin(tracker, team, resource)` then
// reports the change between the oldest sample in the buffer and the current
// total, scaled to per-minute. Computed on demand — no per-tick math beyond a
// couple of writes.
//
// Window = 200 ticks ≈ 10s at 20Hz. Short enough to react to a sudden gas
// drought (e.g. refinery dies), long enough to smooth out tick-by-tick gather
// jitter. Buffer wraps FIFO — index advances, oldest sample is overwritten.
//
// world.resources / world.gas only INCREASE from gather/refinery/passive
// stipend, but DECREASE on production spend. So per-min can be negative when
// spend > income — that's intentional and reported as is (Commander can read
// "income negative → buy time"). No clamp.

const TICKS_PER_SEC = 20;
export const INCOME_WINDOW_TICKS = 200;

const TEAMS_TRACKED: readonly Team[] = ['player', 'enemy'] as const;

export type IncomeResource = 'minerals' | 'gas';

interface RingBuffer {
  readonly samples: number[]; // length === capacity
  /** Number of valid samples written so far (clamped to capacity once full). */
  filled: number;
  /** Index where the NEXT write goes (oldest sample is `samples[head]` once full). */
  head: number;
}

export interface IncomeTracker {
  readonly capacity: number;
  readonly buffers: Record<Team, Record<IncomeResource, RingBuffer>>;
}

function makeBuffer(capacity: number): RingBuffer {
  return { samples: new Array<number>(capacity).fill(0), filled: 0, head: 0 };
}

export function createIncomeTracker(
  capacity: number = INCOME_WINDOW_TICKS,
): IncomeTracker {
  const buffers = {} as Record<Team, Record<IncomeResource, RingBuffer>>;
  // Allocate buffers for every Team key (player/enemy/neutral) so reads via
  // the Team union are always safe even though we only sample player/enemy.
  // Neutral has no economy — its buffers stay all-zero.
  const allTeams: readonly Team[] = ['player', 'enemy', 'neutral'];
  for (const team of allTeams) {
    buffers[team] = {
      minerals: makeBuffer(capacity),
      gas: makeBuffer(capacity),
    };
  }
  return { capacity, buffers };
}

/**
 * Push the current world.resources / world.gas totals into the tracker for
 * each tracked team. Cheap — one write per (team, resource) pair per call.
 * Wire this into simulate.ts at end-of-tick (or any point AFTER refinery /
 * passiveIncome / production have run for the current tick).
 */
export function recordSnapshot(world: World, tracker: IncomeTracker): void {
  for (const team of TEAMS_TRACKED) {
    pushSample(tracker.buffers[team].minerals, world.resources[team] ?? 0);
    pushSample(tracker.buffers[team].gas, world.gas[team] ?? 0);
  }
}

function pushSample(buf: RingBuffer, value: number): void {
  buf.samples[buf.head] = value;
  buf.head = (buf.head + 1) % buf.samples.length;
  if (buf.filled < buf.samples.length) buf.filled += 1;
}

/**
 * Per-minute estimate of income for `team` / `resource`, computed over the
 * filled portion of the ring buffer. Returns 0 when fewer than 2 samples
 * have been recorded (no delta possible). Negative results are valid —
 * a sustained net spend (production drains > gather gains) reports as
 * negative income, which the Commander prompt surfaces as is.
 */
export function incomePerMin(
  tracker: IncomeTracker,
  team: Team,
  resource: IncomeResource,
): number {
  const buf = tracker.buffers[team]?.[resource];
  if (buf === undefined) return 0;
  if (buf.filled < 2) return 0;
  const cap = buf.samples.length;
  // Newest sample sits at (head - 1) mod cap. Oldest sample sits at:
  //  - filled < cap → index 0 (we haven't wrapped yet)
  //  - filled === cap → head (the cell that's about to be overwritten)
  const newestIdx = (buf.head - 1 + cap) % cap;
  const oldestIdx = buf.filled < cap ? 0 : buf.head;
  const newest = buf.samples[newestIdx];
  const oldest = buf.samples[oldestIdx];
  const delta = newest - oldest;
  // Number of tick gaps between newest and oldest = filled - 1. Wall-clock
  // window in seconds = gaps / TICKS_PER_SEC. Multiply by 60 for per-min.
  const gaps = buf.filled - 1;
  const windowSeconds = gaps / TICKS_PER_SEC;
  if (windowSeconds <= 0) return 0;
  return (delta * 60) / windowSeconds;
}
