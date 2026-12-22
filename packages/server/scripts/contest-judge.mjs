// Private judge for online contests. Leases submissions from the backend's loopback judge listener and grades them in Docker.
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { DockerExecutor, DockerExecutionError } from '@factoryze/engine/docker-executor';
import { createDockerGrader } from '@factoryze/engine/docker-grader';
import { createContestJudgeClient, ContestJudgeRequestError, leaseContestJob, runContestJob } from '@factoryze/engine/contest-judge';
import { claimServerLock } from '../src/server-lock.ts';
import { workerToken, writeWorkerHealth } from '../../engine/src/worker-runtime.ts';

const controller = new AbortController(), stop = () => controller.abort();
process.on('SIGTERM', stop); process.on('SIGINT', stop);
const healthFile = process.env.FACTORYZE_CONTEST_JUDGE_HEALTH_FILE;
let release, step = 'FACTORYZE_CONTEST_JUDGE=1 is required';
try {
  if (process.env.FACTORYZE_CONTEST_JUDGE !== '1' || process.argv.length !== 2) throw Error();
  step = 'FACTORYZE_CONTEST_JUDGE_STATE must be an absolute folder';
  const state = process.env.FACTORYZE_CONTEST_JUDGE_STATE;
  if (!state || !isAbsolute(state)) throw Error();
  step = 'check FACTORYZE_CONTEST_JUDGE_URL and FACTORYZE_CONTEST_JUDGE_TOKEN (or _FILE)';
  const request = createContestJudgeClient(process.env.FACTORYZE_CONTEST_JUDGE_URL ?? '', workerToken(process.env, 'FACTORYZE_CONTEST_JUDGE_TOKEN'));
  step = 'another judge already uses this state folder';
  mkdirSync(state, { recursive: true, mode: 0o700 }); const root = realpathSync.native(state); release = claimServerLock(root);
  step = 'Docker or FACTORYZE_CONTEST_JUDGE_IMAGE (sha256:…) is not ready';
  const executor = new DockerExecutor({ image: process.env.FACTORYZE_CONTEST_JUDGE_IMAGE, docker: process.env.FACTORYZE_DOCKER_COMMAND,
    owner: 'contest-' + createHash('sha256').update(root).digest('hex').slice(0, 40) });
  const health = await executor.initialize(), grader = createDockerGrader(executor, { python: health.python });
  const grade = snapshot => grader({ id: 'contest', lab: 'contest', member: 'contest', ...snapshot });
  const workerId = 'judge-' + randomUUID();
  step = 'the backend refused the judge token';
  process.stderr.write('Contest judge ready.\n');
  while (!controller.signal.aborted) {
    try {
      const job = await leaseContestJob(request, workerId);
      writeWorkerHealth(healthFile, true);
      if (job) { await runContestJob({ job, request, grade }); continue; }
    } catch (error) {
      if (error instanceof ContestJudgeRequestError && [400, 401, 403].includes(error.status)) throw error;
      // A cleanup failure ends this process. The next start removes only the containers it owns.
      if (error instanceof DockerExecutionError && error.kind === 'cleanup') { step = 'a container could not be removed'; throw error; }
      process.stderr.write('Contest judge step failed. No verdict was recorded; the submission stays in the queue.\n');
    }
    await sleep(1500, undefined, { signal: controller.signal }).catch(() => {});
  }
} catch { process.stderr.write(`Contest judge stopped: ${step}.\n`); process.exitCode = 1; }
finally { try { writeWorkerHealth(healthFile, false); } finally { release?.(); } }
