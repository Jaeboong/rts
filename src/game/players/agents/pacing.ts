export interface Pacing {
  /** Shortest gap between two requests, in game ticks. */
  readonly minGapTicks: number;
  /** A request goes out after this many ticks even when nothing changed. */
  readonly heartbeatTicks: number;
}

// Decides when an agent is worth calling again: at once the first time, when
// its situation signature changes (after a short gap), or on a slow heartbeat.
export class Pacer {
  private readonly pacing: Pacing;
  private lastTick: number | null = null;
  private lastSignature = '';

  constructor(pacing: Pacing) {
    this.pacing = pacing;
  }

  shouldFire(tick: number, signature: string): boolean {
    if (this.lastTick === null) return true;
    const elapsed = tick - this.lastTick;
    if (elapsed < this.pacing.minGapTicks) return false;
    if (signature !== this.lastSignature) return true;
    return elapsed >= this.pacing.heartbeatTicks;
  }

  markFired(tick: number, signature: string): void {
    this.lastTick = tick;
    this.lastSignature = signature;
  }
}
