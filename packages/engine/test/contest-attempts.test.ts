import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ContestOpen } from '@factoryze/protocol';
import { contestFiles } from '../src/contest-attempts.ts';
import { SoloEngine } from '../src/solo.ts';
import { TrialProvider } from '../src/trial-provider.ts';

const file = (path: string, text: string) => ({ path, data: Buffer.from(text).toString('base64') });
const open = (letter = 'A', endsAt = '2030-01-01T02:00:00Z'): ContestOpen => ({ serverTime: '2030-01-01T00:10:00Z', letter,
  contest: { id: 'winter-round', title: 'Winter Round', startsAt: '2030-01-01T00:00:00Z', endsAt },
  task: { schema: 1, id: `contest-winter-round-${letter.toLowerCase()}`, title: 'Fix the total', brief: 'The total is wrong.', minimumPython: '3.11', budgetTokens: 5000 },
  files: [file('app.py', 'total = 1\n'), file('tests/test_public.py', 'def test_ok(): pass\n')] });
const settings = (authentication?: 'trial') => ({ provider: { baseURL: 'https://provider.invalid', apiKey: 'synthetic', api: 'openai-chat' as const, ...(authentication ? { authentication } : {}) },
  model: 'm', contextWindow: 8192, maxOutputTokens: 256, budget: { limit: 1000, weights: { input: 1, output: 1, cacheRead: 0.1, cacheWrite: 1 } } });

async function withEngine(run: (engine: SoloEngine, root: string, again: () => SoloEngine) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'factoryze-contest-')), options = { dataDir: join(root, 'data'), userId: 'player', preparePython: async () => {} };
  let engine = new SoloEngine(options);
  try { await run(engine, root, () => engine = new SoloEngine(options)); } finally { await engine.close(); rmSync(root, { recursive: true, force: true }); }
}

test('a contest problem has one workspace, which survives a restart and keeps the player\'s files', () => withEngine(async (engine, root, again) => {
  const places = join(root, 'workspaces'), first = await engine.startContestProblem(open(), places);
  writeFileSync(join(first.workspace, 'app.py'), 'total = 2\n');
  await engine.close(); engine = again();
  // The organizer moved the end, so the saved times follow.
  const second = await engine.startContestProblem(open('A', '2030-01-01T03:00:00Z'), places);
  assert.equal(second.workspace, first.workspace);
  assert.equal(readFileSync(join(second.workspace, 'app.py'), 'utf8'), 'total = 2\n');
  assert.equal((await engine.contestAttempt(first.workspace))?.endsAt, '2030-01-01T03:00:00.000Z');
  const other = await engine.startContestProblem(open('B'), places);
  assert.notEqual(other.workspace, first.workspace);
  const listed = await engine.listAttempts(places, 1000);
  assert.deepEqual(listed.map(attempt => attempt.contest?.letter).sort(), ['A', 'B']);
}));

test('contest problems keep the contest\'s budget, judge and token counting', () => withEngine(async (engine, root) => {
  const { workspace } = await engine.startContestProblem(open(), join(root, 'workspaces'));
  await assert.rejects(engine.setTaskBudget(workspace, 90_000), /contest sets this budget/);
  await assert.rejects(engine.submitTask(root, workspace), /judged by the contest server/);
  await assert.rejects(engine.openGateway(workspace, undefined, settings()), /Factoryze credits/);
}));

test('restoring the starter files keeps the player\'s version in a folder that is never submitted', () => withEngine(async (engine, root) => {
  const { workspace } = await engine.startContestProblem(open(), join(root, 'workspaces'));
  writeFileSync(join(workspace, 'app.py'), 'broken'); writeFileSync(join(workspace, 'extra.py'), 'mine');
  const folder = await engine.resetContestProblem(workspace, open());
  assert.equal(readFileSync(join(workspace, 'app.py'), 'utf8'), 'total = 1\n'); assert.equal(existsSync(join(workspace, 'extra.py')), false);
  assert.equal(readFileSync(join(workspace, folder, 'app.py'), 'utf8'), 'broken'); assert.equal(readFileSync(join(workspace, folder, 'extra.py'), 'utf8'), 'mine');
  assert.deepEqual((await engine.contestFiles(workspace)).map(item => item.path).sort(), ['app.py', 'tests/test_public.py']);
  await assert.rejects(engine.resetContestProblem(workspace, open('B')), /not part of that contest problem/);
}));

test('a submission that is too large names the reason before anything is sent', () => {
  const root = mkdtempSync(join(tmpdir(), 'factoryze-contest-size-'));
  try {
    assert.throws(() => contestFiles(root), /no files/);
    writeFileSync(join(root, 'big.txt'), 'x'.repeat(513 * 1024)); assert.throws(() => contestFiles(root), /big\.txt is larger than 512 KB/);
    rmSync(join(root, 'big.txt')); for (let i = 0; i < 4; i++) writeFileSync(join(root, `part${i}.txt`), 'x'.repeat(500 * 1024));
    assert.throws(() => contestFiles(root), /larger than 1\.5 MB/); assert.equal(readdirSync(root).length, 4);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the gateway\'s contest refusals reach the agent as their own reasons', async () => {
  for (const [status, code] of [[402, 'contest_budget_exhausted'], [403, 'contest_not_open'], [403, 'contest_not_joined']] as const) {
    const provider = new TrialProvider({ baseURL: 'https://trial.example/api/gateway/v1', model: 'm', outputParameter: 'max_tokens', authorize: async () => 'synthetic' },
      async () => new Response(JSON.stringify({ error: { code, message: 'private' } }), { status }));
    assert.equal((await provider.send({ method: 'POST', path: '/v1/chat/completions', body: '{}' })).failureCode, code);
  }
});
