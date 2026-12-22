import assert from 'node:assert/strict';
import test from 'node:test';
import { contestVerdictSchema, type ContestJudgeJob } from '@factoryze/protocol';
import { ContestJudgeRequestError, createContestJudgeClient, leaseContestJob, runContestJob, type ContestGrader } from '../src/contest-judge.ts';

const file = (path: string, text: string) => ({ path, data: Buffer.from(text).toString('base64') });
const job: ContestJudgeJob = { submissionId: 'a'.repeat(24), leaseToken: 'lease-token-for-tests', minimumPython: '3.11', files: [file('app.py', 'x = 1')], hidden: [file('test_app.py', 'def test_x(): pass')] };
const provenance = { executor: 'docker' as const, image: `sha256:${'b'.repeat(64)}`, runner: 'factoryze-hidden-v1' as const, python: '3.11.9', checkTimeoutMs: 1, runTimeoutMs: 1 };
const grade = (async () => ({ passed: 1, total: 2, provenance, checks: [{ name: 'test_a', passed: true, message: 'ignored' }, { name: 'test_b', passed: false, message: 'm'.repeat(500) }] })) as unknown as ContestGrader;
type Sent = { path: string; body: any };

test('a judged submission is reported once with its checks and the image that ran them', async () => {
  const sent: Sent[] = [];
  assert.equal(await runContestJob({ job, grade, request: async (path, body) => { sent.push({ path, body }); return {}; } }), 'finished');
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.path, `/judge/${job.submissionId}/finish`);
  assert.equal(sent[0]!.body.leaseToken, job.leaseToken);
  const verdict = contestVerdictSchema.parse(sent[0]!.body.verdict);
  assert.deepEqual([verdict.passed, verdict.total, verdict.image, verdict.python], [1, 2, provenance.image, '3.11.9']);
  assert.equal(verdict.checks[0]!.message, undefined); assert.equal(verdict.checks[1]!.message?.length, 200);
});

test('a grader that breaks is reported as a failure, never as a wrong answer', async () => {
  const sent: Sent[] = [];
  await assert.rejects(runContestJob({ job, grade: async () => { throw new Error('docker is gone at /private/path'); }, request: async (path, body) => { sent.push({ path, body }); return {}; } }), /docker is gone/);
  assert.equal(sent[0]!.body.verdict, undefined); assert.equal(sent[0]!.body.failure, 'The judge could not run this submission.');
  // Totals that do not match the checks are a judge fault too.
  const odd: Sent[] = [];
  await assert.rejects(runContestJob({ job, grade: (async () => ({ passed: 2, total: 2, provenance, checks: [{ name: 'test_a', passed: false }] })) as unknown as ContestGrader, request: async (path, body) => { odd.push({ path, body }); return {}; } }));
  assert.ok(odd[0]!.body.failure);
});

test('losing the lease stops the report, and a dropped heartbeat does not', async () => {
  const paths: string[] = [], slow: ContestGrader = async snapshot => { await new Promise(resolve => setTimeout(resolve, 40)); return grade(snapshot); };
  assert.equal(await runContestJob({ job, grade: slow, heartbeatMs: 5, request: async path => { paths.push(path); throw new ContestJudgeRequestError(409); } }), 'lost');
  assert.ok(paths.every(path => path.endsWith('/heartbeat')));
  let beats = 0;
  assert.equal(await runContestJob({ job, grade: slow, heartbeatMs: 5, request: async path => { if (path.endsWith('/heartbeat') && beats++ === 0) throw new Error('offline'); return {}; } }), 'finished');
  assert.ok(beats > 1);
});

test('the report is repeated through a short outage and refused reports are not', async () => {
  let calls = 0;
  assert.equal(await runContestJob({ job, grade, retryMs: 1, request: async () => { if (++calls < 3) throw new ContestJudgeRequestError(503); return {}; } }), 'finished');
  assert.equal(calls, 3); calls = 0;
  await assert.rejects(runContestJob({ job, grade, retryMs: 1, request: async () => { calls++; throw new ContestJudgeRequestError(400); } }));
  assert.equal(calls, 1);
});

test('the judge client talks only to its private routes, over loopback or HTTPS', async () => {
  const token = 'c'.repeat(64), seen: { url: string; auth: string }[] = [];
  const fetcher = (async (url: URL, init: RequestInit) => { seen.push({ url: String(url), auth: (init.headers as Record<string, string>).Authorization! }); return new Response(JSON.stringify({ job: null })); }) as unknown as typeof fetch;
  const request = createContestJudgeClient('http://127.0.0.1:8093', token, fetcher);
  assert.equal(await leaseContestJob(request, 'judge-1'), null);
  assert.deepEqual(seen, [{ url: 'http://127.0.0.1:8093/judge/lease', auth: `Bearer ${token}` }]);
  await assert.rejects(request('/api/admin/contests', {}), /path/);
  assert.throws(() => createContestJudgeClient('http://contests.example', token), /configuration/);
  assert.throws(() => createContestJudgeClient('https://contests.example', 'short'), /configuration/);
});
