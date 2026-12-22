import assert from 'node:assert/strict';
import test from 'node:test';
import { TrialClient, TrialError } from '@factoryze/engine/trial-client';

const token = 't'.repeat(43), at = '2030-01-01T00:00:00Z', files = [{ path: 'app.py', data: 'eA==' }];
const submission = { id: 'a'.repeat(24), letter: 'A', number: 1, state: 'queued', submittedAt: at, tokens: 0 };
function client(answer: (path: string, call: number) => { status?: number; body: unknown }) {
  const sent: { path: string; auth?: string; body?: any }[] = [];
  const fetcher = (async (url: string | URL, init: RequestInit = {}) => {
    const path = new URL(String(url)).pathname; sent.push({ path, auth: (init.headers as Record<string, string> | undefined)?.Authorization, ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const reply = answer(path, sent.length); return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { sent, client: new TrialClient('https://trial.example', fetcher) };
}

test('contests can be browsed signed out, and a service without them is not an error', async () => {
  const open = client(() => ({ body: { serverTime: at, contests: [] } }));
  assert.deepEqual((await open.client.contests())?.contests, []); assert.equal(open.sent[0]!.path, '/api/contests'); assert.equal(open.sent[0]!.auth, undefined);
  await open.client.contests(token); assert.equal(open.sent[1]!.path, '/api/desktop/contests');
  assert.equal(await client(() => ({ status: 404, body: { error: { code: 'not_found' } } })).client.contests(token), null);
  await assert.rejects(client(() => ({ status: 503, body: { error: { code: 'service_unavailable' } } })).client.contests(token), TrialError);
});
test('a submission is retried with the same id, so an outage never sends it twice', async () => {
  const flaky = client((_path, call) => call < 3 ? { status: 503, body: { error: { code: 'service_unavailable' } } } : { body: { submission } });
  assert.equal((await flaky.client.submitContest(token, 'winter-round', 'A', { requestId: 'request-0001', files }, 1)).id, submission.id);
  assert.deepEqual(flaky.sent.map(item => item.body.requestId), Array(3).fill('request-0001')); assert.equal(flaky.sent[0]!.path, '/api/desktop/contests/winter-round/problems/A/submit');
  const refused = client(() => ({ status: 409, body: { error: { code: 'contest_agent_running' } } }));
  await assert.rejects(refused.client.submitContest(token, 'winter-round', 'A', { requestId: 'request-0001', files }, 1), /agent is still working/); assert.equal(refused.sent.length, 1);
});
test('ids from a reply or a link never change the address', async () => {
  const none = client(() => ({ body: {} }));
  await assert.rejects(none.client.contest('../admin', token)); await assert.rejects(none.client.openContestProblem(token, 'winter-round', 'A/../B')); await assert.rejects(none.client.contestSubmission(token, 'winter-round', 'x'));
  assert.equal(none.sent.length, 0);
});
