import assert from 'node:assert/strict';
import test from 'node:test';
import type { AttemptSummary, ContestRow, ContestSubmission, ContestSummary, ContestView } from '@factoryze/protocol';
import { boardRows, ContestClock, contestTime, countdown, currentAttempts, duration, groupContests, homeContest, nextProblem, phaseOf, problemState, shortTokens, verdictCopy } from '../src/browser/contest-model.ts';
import { ContestSession } from '../src/browser/contest-session.ts';
import { WorkbenchMetrics } from '../src/browser/workbench-metrics.ts';

const T = Date.parse('2030-01-01T00:00:00Z'), H = 3_600_000, iso = (ms: number) => new Date(ms).toISOString();
const contest = (id: string, start: number, end: number, over: Partial<ContestSummary> = {}): ContestSummary => ({ id, title: id, description: '', startsAt: iso(T + start), endsAt: iso(T + end), phase: 'upcoming', problemCount: 2, players: 0, access: 'open', ...over });
const submission = (state: ContestSubmission['state'], over: Partial<ContestSubmission> = {}): ContestSubmission => ({ id: 'a'.repeat(24), letter: 'A', number: 1, state, submittedAt: iso(T), tokens: 1200, ...over });
type Mine = NonNullable<ContestView['player']>['problems'][number];
const mine = (letter: string, over: Partial<Mine> = {}): Mine => ({ letter, solved: false, pending: false, wrong: 0, submissions: 0, tokens: 0, ...over });
const view = (problems: Mine[] = [], serverTime = iso(T + H)): ContestView => ({ serverTime,
  contest: { ...contest('round', 0, 2 * H, { phase: 'live' }), final: false, rules: { wrongTokens: 1000, maxSubmissions: 20 },
    problems: ['A', 'B', 'C'].map(letter => ({ letter, title: letter, brief: '', topics: [], budgetTokens: 1000, timeHintMinutes: 5, wasPublic: false, solved: 0, tried: 0 })) },
  player: { joined: true, removed: false, name: 'Maya', problems, submissions: [] }, standings: { phase: 'live', final: false, waiting: 0, problems: ['A', 'B', 'C'], rows: [] } });

test('countdowns follow the service clock, not this computer', () => {
  const clock = new ContestClock(() => T - 10 * H);
  clock.sync(iso(T)); assert.equal(clock.now(), T); clock.sync('not a date'); assert.equal(clock.now(), T);
  assert.equal(countdown(2 * 86_400_000 + 4 * H + 61_000), '2d 04:01:01'); assert.equal(countdown(900), '00:00:01'); assert.equal(countdown(-5), '00:00:00');
});
test('the phase turns over on time, before the next reply', () => {
  const round = contest('round', 0, H);
  assert.deepEqual([T - 1, T, T + H - 1, T + H].map(now => phaseOf(round, now)), ['upcoming', 'live', 'live', 'ended']);
  assert.equal(phaseOf({ ...round, phase: 'cancelled' }, T), 'cancelled');
});
test('times and tokens are short and exact', () => {
  assert.equal(duration(contest('x', 0, 90 * 60_000)), '1 h 30 min'); assert.equal(duration(contest('x', 0, 24 * H)), '1 day');
  assert.equal(contestTime(42 * 60 + 59), '0:42'); assert.deepEqual([999, 1000, 1336, 30_000].map(shortTokens), ['999', '1k', '1.3k', '30k']);
});
test('Home shows the contest that matters now', () => {
  const live = contest('live', -H, H), mineLive = contest('mine', -H, 3 * H, { joined: true }), soon = contest('soon', H, 2 * H), far = contest('far', 200 * H, 201 * H), past = contest('past', -3 * H, -2 * H);
  assert.equal(homeContest([past, far, soon, live, mineLive], T)?.id, 'mine'); assert.equal(homeContest([past, soon, live], T)?.id, 'live');
  assert.equal(homeContest([past, far, soon], T)?.id, 'soon'); assert.equal(homeContest([past, far], T), undefined);
  assert.deepEqual(Object.values(groupContests([past, soon, far, live], T)).map(group => group.map(item => item.id)), [['live'], ['soon', 'far'], ['past']]);
});
test('problem states and the next problem follow the server\'s record', () => {
  const state = view([mine('A', { solved: true, tokens: 336 }), mine('B', { wrong: 2 }), mine('C', { pending: true, wrong: 1 })]);
  assert.deepEqual(['A', 'B', 'C', 'D'].map(letter => problemState(state, letter).kind), ['solved', 'wrong', 'judging', 'new']);
  assert.equal(problemState(state, 'A').label, 'Solved, 336 tokens'); assert.equal(problemState(state, 'B').label, '2 wrong tries');
  assert.equal(nextProblem(state, 'B')?.letter, 'C'); assert.equal(nextProblem(view([mine('B', { solved: true })]), 'C')?.letter, 'A');
  assert.equal(nextProblem(view(['A', 'B', 'C'].map(letter => mine(letter, { solved: true }))), 'A'), undefined);
});
test('verdicts say what happened and what it costs', () => {
  assert.equal(verdictCopy(submission('accepted'), 1000).kind, 'pass');
  assert.match(verdictCopy(submission('rejected', { passed: 5, total: 9 }), 1000).title, /5 of 9/); assert.match(verdictCopy(submission('rejected'), 1000).text, /1,000 tokens/);
  assert.match(verdictCopy(submission('error'), 1000).text, /costs you nothing/); assert.equal(verdictCopy(submission('queued'), 1000).kind, 'none');
});
test('a player far down the standings still sees their own row', () => {
  const row = (rank: number): ContestRow => ({ rank, name: `p${rank}`, solved: 0, tokens: 0, seconds: 0, cells: [] }), rows = [1, 2, 3].map(row);
  assert.deepEqual(boardRows(rows, row(9), 2).map(item => item.rank), [1, 2, 9]); assert.equal(boardRows(rows, row(2), 2).length, 2);
});
test('contest problems leave Continue when the contest ends', () => {
  const attempt = (endsAt?: string) => ({ workspace: endsAt ?? 'practice', ...(endsAt ? { contest: { id: 'round', title: 'Round', letter: 'A', startsAt: iso(T), endsAt } } : {}) }) as unknown as AttemptSummary;
  assert.deepEqual(currentAttempts([attempt(), attempt(iso(T + H)), attempt(iso(T - H))], T).map(item => item.workspace), ['practice', iso(T + H)]);
});
test('the title bar counts down and says when the contest is over', () => {
  const metrics = new WorkbenchMetrics(); let left = 90_000, over = false;
  metrics.setContest({ title: 'Round', letter: 'A', remaining: () => left, over: () => over });
  assert.equal(metrics.elapsed(), '00:01:30'); left = 0; over = true; assert.equal(metrics.elapsed(), 'Ended');
});
test('a verdict survives a dropped connection, and the view is read again after it', async () => {
  const attempt = { id: 'round', title: 'Round', letter: 'A', startsAt: iso(T), endsAt: iso(T + 2 * H) }; let polls = 0, views = 0, solved = false;
  const session = new ContestSession(attempt, { contest: async () => { views++; const answer = view([mine('A', { solved })]); await new Promise(resolve => setTimeout(resolve, 5)); return answer; },
    contestSubmission: async () => { if (++polls === 1) throw new Error('offline'); if (polls === 3) solved = true; return { submission: submission(polls === 3 ? 'accepted' : 'judging'), judgeOnline: true }; } });
  void session.refresh();
  assert.equal((await session.verdict(submission('queued'), undefined, 1)).state, 'accepted');
  assert.equal(polls, 3); assert.equal(views, 2); assert.equal(session.phase, 'live');
  assert.equal(problemState(session.view!, 'A').kind, 'solved');
  session.stop();
});
