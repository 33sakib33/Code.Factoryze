import type { AttemptSummary, ContestPhase, ContestProblem, ContestRow, ContestSubmission, ContestSummary, ContestView } from '@factoryze/protocol';
import { tokens } from './flow-model.ts';

/** The service owns the clock. Countdowns run on its time, so a wrong clock on this computer changes nothing. */
export class ContestClock {
  private offset = 0;
  private readonly local: () => number;
  constructor(local: () => number = Date.now) { this.local = local; }
  sync(serverTime: string): void { const at = Date.parse(serverTime); if (Number.isFinite(at)) this.offset = at - this.local(); }
  now(): number { return this.local() + this.offset; }
}

type Timed = { phase: ContestPhase; startsAt: string; endsAt: string };
/** The phase right now, which can be ahead of the last reply. */
export const phaseOf = (contest: Timed, now: number): ContestPhase =>
  contest.phase === 'cancelled' ? 'cancelled' : now < Date.parse(contest.startsAt) ? 'upcoming' : now < Date.parse(contest.endsAt) ? 'live' : 'ended';
export const phaseLabel: Record<ContestPhase, string> = { upcoming: 'Upcoming', live: 'Live', ended: 'Ended', cancelled: 'Cancelled' };

const pad = (value: number): string => String(value).padStart(2, '0');
/** 2d 04:13:22, or 04:13:22 on the last day. */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000)), days = Math.floor(s / 86_400);
  return `${days ? `${days}d ` : ''}${pad(Math.floor(s / 3600) % 24)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}
/** 0:42 is 42 minutes into the contest. */
export const contestTime = (seconds: number): string => `${Math.floor(seconds / 3600)}:${pad(Math.floor(seconds / 60) % 60)}`;
export function duration(contest: Pick<Timed, 'startsAt' | 'endsAt'>): string {
  const minutes = Math.round((Date.parse(contest.endsAt) - Date.parse(contest.startsAt)) / 60_000);
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes / 60) % 24, rest = minutes % 60;
  return [days && `${days} ${days === 1 ? 'day' : 'days'}`, hours && `${hours} h`, rest && `${rest} min`].filter(Boolean).join(' ');
}
export const startLabel = (iso: string): string => new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
export const shortTokens = (n: number): string => n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`;

/** Live first and ending soonest, then the next to start, then the latest to end. */
export function groupContests(contests: readonly ContestSummary[], now: number): { live: ContestSummary[]; upcoming: ContestSummary[]; past: ContestSummary[] } {
  const by = (phases: ContestPhase[]) => contests.filter(contest => phases.includes(phaseOf(contest, now)));
  return { live: by(['live']).sort((a, b) => Date.parse(a.endsAt) - Date.parse(b.endsAt)),
    upcoming: by(['upcoming']).sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt)),
    past: by(['ended', 'cancelled']).sort((a, b) => Date.parse(b.endsAt) - Date.parse(a.endsAt)) };
}
/** The one contest worth showing on Home: a live one you joined, any live one, or one that starts within a week. */
export function homeContest(contests: readonly ContestSummary[], now: number): ContestSummary | undefined {
  const { live, upcoming } = groupContests(contests, now), soon = upcoming.filter(contest => Date.parse(contest.startsAt) - now < 7 * 86_400_000);
  return live.find(contest => contest.joined) ?? live[0] ?? soon.find(contest => contest.joined) ?? soon[0];
}

export type ProblemState = { kind: 'new' | 'open' | 'judging' | 'wrong' | 'solved'; label: string };
export function problemState(view: Pick<ContestView, 'player'>, letter: string): ProblemState {
  const mine = view.player?.problems.find(problem => problem.letter === letter);
  if (!mine) return { kind: 'new', label: 'Not opened' };
  if (mine.solved) return { kind: 'solved', label: `Solved, ${tokens(mine.tokens)} tokens` };
  if (mine.pending) return { kind: 'judging', label: 'Being judged' };
  if (mine.wrong) return { kind: 'wrong', label: plural(mine.wrong, 'wrong try', 'wrong tries') };
  return { kind: 'open', label: mine.tokens ? `Opened, ${tokens(mine.tokens)} tokens` : 'Opened' };
}
/** The next unsolved problem after this one, wrapping round to the start. */
export function nextProblem(view: Pick<ContestView, 'contest' | 'player'>, letter: string): ContestProblem | undefined {
  const problems = view.contest.problems, at = problems.findIndex(problem => problem.letter === letter);
  return [...problems.slice(at + 1), ...problems.slice(0, Math.max(0, at))].find(problem => problem.letter !== letter && problemState(view, problem.letter).kind !== 'solved');
}
export const isJudged = (submission: Pick<ContestSubmission, 'state'>): boolean => !['queued', 'judging'].includes(submission.state);

/** Everything the verdict dialog and the notification say, so both always agree. */
export function verdictCopy(submission: ContestSubmission, wrongTokens: number): { title: string; text: string; kind: 'pass' | 'fail' | 'none' } {
  if (submission.state === 'accepted') return { kind: 'pass', title: `Problem ${submission.letter} solved`, text: `Every hidden check passed. ${tokens(submission.tokens)} tokens counted.` };
  if (submission.state === 'rejected') return { kind: 'fail', title: `${submission.passed ?? 0} of ${submission.total ?? 0} hidden checks passed`,
    text: `If you solve this problem later, this try adds ${tokens(wrongTokens)} tokens. The check names are shown after the contest.` };
  if (submission.state === 'error') return { kind: 'none', title: 'This submission could not be judged', text: 'It costs you nothing. Submit again.' };
  return { kind: 'none', title: 'Waiting for the judge', text: 'You can close this and keep working. The verdict will appear when it is ready.' };
}
/** The first rows, and always the player's own row even when it is further down. */
export function boardRows(rows: readonly ContestRow[], you: ContestRow | null | undefined, limit = 100): ContestRow[] {
  const shown = rows.slice(0, limit);
  return you && !shown.some(row => row.name === you.name) ? [...shown, you] : shown;
}
/** Contest problems leave Continue when their contest is over. The contest page still lists them. */
export function currentAttempts(attempts: readonly AttemptSummary[], now = Date.now()): AttemptSummary[] {
  return attempts.filter(attempt => !attempt.contest || Date.parse(attempt.contest.endsAt) > now);
}
