/** The parts of the Agent SDK's rate_limit_event payload (rate_limit_info) we read. */
export interface RateLimitInfo {
  status: string;
  resetsAt?: number;
  rateLimitType?: string;
  utilization?: number;
  unifiedWindows?: Record<string, { status?: string; utilization?: number; resetsAt?: number } | undefined>;
}

export interface Pause {
  /** When the window resets and work can go on. */
  until: Date;
  reason: string;
}

/**
 * Decides when jobs should stop starting new stages, from the rate-limit
 * status the Agent SDK reports on every call. My own Claude Code sessions
 * share the same plan, so jobs give way at the 5-hour warning instead of
 * running into the limit, and wait for the reset. Any rejected window pauses
 * too. A 7-day warning doesn't pause (that reset can be days away); it's left
 * to me.
 */
export class UsageGate {
  #pause: Pause | null = null;
  readonly #pauseAtFiveHourWarning: boolean;

  constructor(opts: { pauseAtFiveHourWarning?: boolean } = {}) {
    this.#pauseAtFiveHourWarning = opts.pauseAtFiveHourWarning ?? true;
  }

  /** Feed it every rate_limit_info the SDK sends. */
  observe(info: RateLimitInfo): void {
    const windows = Object.entries(info.unifiedWindows ?? {}).filter(
      (w): w is [string, NonNullable<(typeof w)[1]>] => !!w[1],
    );
    if (!windows.length && info.rateLimitType)
      windows.push([
        info.rateLimitType,
        {
          status: info.status,
          ...(info.resetsAt ? { resetsAt: info.resetsAt } : {}),
          ...(info.utilization !== undefined ? { utilization: info.utilization } : {}),
        },
      ]);
    for (const [name, w] of windows) {
      const limited =
        w.status === "rejected" ||
        (w.status === "allowed_warning" && name === "five_hour" && this.#pauseAtFiveHourWarning);
      if (!limited || !w.resetsAt) continue;
      const until = new Date(w.resetsAt * 1000);
      // Keep the latest reset if two windows are limited at once.
      if (!this.#pause || until > this.#pause.until) {
        const pct = w.utilization === undefined ? "" : ` at ${Math.round(w.utilization * 100)}%`;
        this.#pause = {
          until,
          reason: `${name.replace("_", "-")} window ${w.status === "rejected" ? "is used up" : `warning${pct}`}`,
        };
      }
    }
  }

  /** The pause in force at `now`, if any. Once the reset passes, it clears. */
  check(now: Date): Pause | null {
    if (this.#pause && now >= this.#pause.until) this.#pause = null;
    return this.#pause;
  }
}
