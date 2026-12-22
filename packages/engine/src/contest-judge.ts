import { contestJudgeJobSchema, contestVerdictSchema, type ContestJudgeJob, type ContestVerdict, type LabFile, type TaskPack } from '@factoryze/protocol';
import type { LabGradeVerdict } from './lab-artifacts.ts';

/** The service's private judge listener. Only this process holds the hidden checks while it grades. */
export class ContestJudgeRequestError extends Error {
  readonly status: number;
  constructor(status: number) { super('Contest judge request failed'); this.status = status; }
}
export type ContestJudgeRequest = (path: string, body: unknown) => Promise<unknown>;

const replyLimit = 8 * 1024 * 1024;
export function createContestJudgeClient(baseURL: string, token: string, fetcher: typeof fetch = fetch): ContestJudgeRequest {
  const url = new URL(baseURL);
  if (url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname) || !/^[a-f0-9]{64}$/.test(token) ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) throw Error('Invalid contest judge configuration');
  return async (path, body) => {
    if (!/^\/judge\/(lease|[a-f0-9]{24}\/(heartbeat|finish))$/.test(path)) throw Error('Invalid contest judge path');
    const reply = await fetcher(new URL(path, url), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    if (!reply.ok) { await reply.body?.cancel(); throw new ContestJudgeRequestError(reply.status); }
    const reader = reply.body?.getReader(); if (!reader) throw Error('Missing contest judge reply');
    const chunks: Uint8Array[] = []; let size = 0;
    try { for (;;) { const next = await reader.read(); if (next.done) break; size += next.value.byteLength; if (size > replyLimit) throw Error('Contest judge reply exceeded its limit'); chunks.push(next.value); } }
    finally { await reader.cancel().catch(() => {}); }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  };
}
export async function leaseContestJob(request: ContestJudgeRequest, workerId: string): Promise<ContestJudgeJob | null> {
  const reply = await request('/judge/lease', { workerId }) as { job?: unknown } | null;
  return reply?.job ? contestJudgeJobSchema.parse(reply.job) : null;
}

export type ContestGrader = (snapshot: { task: TaskPack; files: LabFile[]; hidden: LabFile[] }) => Promise<LabGradeVerdict>;

/**
 * Grades one leased submission and reports it once. A grader failure is reported as a failure, never as a wrong answer.
 * A lost lease means another judge owns the submission now, so nothing is reported.
 */
export async function runContestJob(options: { job: ContestJudgeJob; request: ContestJudgeRequest; grade: ContestGrader; heartbeatMs?: number; retryMs?: number }): Promise<'finished' | 'lost'> {
  const { job, request } = options, base = `/judge/${job.submissionId}`, identity = { leaseToken: job.leaseToken };
  let lost = false, done = false, timer: ReturnType<typeof setTimeout> | undefined, beating: Promise<void> = Promise.resolve();
  const beat = async () => {
    // One dropped heartbeat is survivable: the lease outlives several. Only the server's refusal means it is gone.
    try { await request(`${base}/heartbeat`, identity); } catch (error) { if (error instanceof ContestJudgeRequestError && error.status === 409) lost = true; }
    if (!done && !lost) schedule();
  };
  const schedule = () => { timer = setTimeout(() => { beating = beat(); }, options.heartbeatMs ?? 5000); };
  schedule();
  let verdict: ContestVerdict | undefined, fault: unknown;
  try {
    // The grader reads only the Python version from the manifest; the server keeps the real one.
    const task: TaskPack = { schema: 1, id: 'contest-submission', title: 'Contest submission', brief: 'Contest submission', minimumPython: job.minimumPython };
    const result = await options.grade({ task, files: job.files, hidden: job.hidden });
    if (!result.provenance || !result.checks) throw Error('The grader reported no image or checks');
    verdict = contestVerdictSchema.parse({ passed: result.passed, total: result.total, image: result.provenance.image, python: result.provenance.python,
      checks: result.checks.map(check => ({ name: check.name, passed: check.passed, ...(!check.passed && check.message ? { message: check.message.slice(0, 200) } : {}) })) });
  } catch (error) { fault = error; }
  finally { done = true; clearTimeout(timer); await beating; }
  if (lost) return 'lost';
  const body = verdict ? { ...identity, verdict } : { ...identity, failure: 'The judge could not run this submission.' };
  for (let attempt = 0; ; attempt++) {
    try { await request(`${base}/finish`, body); break; }
    catch (error) {
      if (error instanceof ContestJudgeRequestError && error.status === 409) return 'lost';
      if (attempt >= 3 || (error instanceof ContestJudgeRequestError && error.status < 500)) throw error;
      await new Promise(resolve => setTimeout(resolve, options.retryMs ?? 1000));
    }
  }
  if (fault) throw fault;
  return 'finished';
}
