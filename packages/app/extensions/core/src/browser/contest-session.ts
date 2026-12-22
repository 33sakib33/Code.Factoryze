import type { ContestAttempt, ContestSubmission, ContestView } from '@factoryze/protocol';
import type { TaskService } from '../common/task-service';
import { ContestClock, isJudged, phaseOf } from './contest-model.ts';

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** The contest around the open attempt: its clock, the player's problems and the submission being judged. */
export class ContestSession {
  readonly clock = new ContestClock();
  view?: ContestView;
  private readonly listeners = new Set<() => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private loading?: Promise<void>;
  readonly attempt: ContestAttempt;
  private readonly service: Pick<TaskService, 'contest' | 'contestSubmission'>;
  private readonly everyMs: number;
  constructor(attempt: ContestAttempt, service: Pick<TaskService, 'contest' | 'contestSubmission'>, everyMs = 15_000) {
    this.attempt = attempt; this.service = service; this.everyMs = everyMs;
  }

  /** Until the first reply, and while offline, the times saved with the attempt keep the clock running. */
  private get times() { return this.view?.contest ?? { phase: 'live' as const, startsAt: this.attempt.startsAt, endsAt: this.attempt.endsAt }; }
  get phase() { return phaseOf(this.times, this.clock.now()); }
  get remaining(): number { return Math.max(0, Date.parse(this.times.endsAt) - this.clock.now()); }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  start(): void { void this.poll(); }
  stop(): void { this.stopped = true; clearTimeout(this.timer); this.listeners.clear(); }

  private async poll(): Promise<void> {
    await this.refresh().catch(() => undefined);
    // Once the results are final nothing changes any more.
    if (!this.stopped && !(this.view?.contest.final)) this.timer = setTimeout(() => void this.poll(), this.phase === 'ended' ? 30_000 : this.everyMs);
  }
  refresh(): Promise<void> {
    return this.loading ??= this.service.contest(this.attempt.id).then(view => {
      this.clock.sync(view.serverTime); this.view = view; this.emit();
    }).finally(() => { this.loading = undefined; });
  }
  /** Resolves with the verdict. A dropped connection never loses it: the service keeps the submission. */
  async verdict(submission: ContestSubmission, onWait?: (judgeOnline: boolean) => void, pollMs = 1500): Promise<ContestSubmission> {
    let current = submission;
    for (let tries = 0; !isJudged(current); tries++) {
      await wait(Math.min(pollMs * (tries < 20 ? 1 : 4), 10_000));
      if (this.stopped) return current;
      try { const reply = await this.service.contestSubmission(this.attempt.id, submission.id); current = reply.submission; onWait?.(reply.judgeOnline); }
      catch { /* Try again on the next round. */ }
    }
    // A refresh already on its way may have been answered before the verdict.
    await this.loading?.catch(() => undefined);
    await this.refresh().catch(() => undefined);
    return current;
  }
  private emit(): void { for (const listener of this.listeners) listener(); }
}
