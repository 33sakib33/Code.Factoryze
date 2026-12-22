import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { contestAttemptSchema, type ContestAttempt, type LabFile } from '@factoryze/protocol';
import { captureLabFiles, materializeLabFiles } from './lab-files.ts';

/** Which workspaces belong to a contest. Kept beside the usage database so that schema stays unchanged. */
export class ContestAttemptStore {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly file: string;
  constructor(file: string) { this.file = file; }
  async all(): Promise<Record<string, ContestAttempt>> {
    await this.queue;
    return this.read();
  }
  add(workspace: string, attempt: ContestAttempt): Promise<void> {
    const next = this.queue.then(async () => {
      const attempts = { ...await this.read(), [workspace]: contestAttemptSchema.parse(attempt) }, staging = `${this.file}.${process.pid}.tmp`;
      await writeFile(staging, JSON.stringify({ schema: 'contest-attempts@1', attempts }), { mode: 0o600 });
      await rename(staging, this.file);
    });
    this.queue = next.catch(() => undefined);
    return next;
  }
  private async read(): Promise<Record<string, ContestAttempt>> {
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8'));
      if (data?.schema !== 'contest-attempts@1' || !data.attempts || typeof data.attempts !== 'object') return {};
      return Object.fromEntries(Object.entries(data.attempts).flatMap(([workspace, value]) => { const parsed = contestAttemptSchema.safeParse(value); return parsed.success ? [[workspace, parsed.data]] : []; }));
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; return {}; }
  }
}

// The service's own limits. Checking here names the file instead of failing after an upload.
const limits = { files: 200, fileBytes: 512 * 1024, totalBytes: 1536 * 1024 };
export function contestFiles(workspace: string): LabFile[] {
  const files = captureLabFiles(workspace); let total = 0;
  if (!files.length) throw new Error('There are no files to submit.');
  if (files.length > limits.files) throw new Error(`A submission can hold ${limits.files} files, and this folder has ${files.length}. Remove files you do not need.`);
  for (const file of files) {
    const bytes = Buffer.byteLength(file.data, 'base64'); total += bytes;
    if (bytes > limits.fileBytes) throw new Error(`${file.path} is larger than 512 KB. Remove it, then submit again.`);
  }
  if (total > limits.totalBytes) throw new Error('These files are larger than 1.5 MB together. Remove files you do not need, then submit again.');
  return files;
}
/** Puts the starter files back. The player's own version moves to a backup folder that is never submitted. */
export async function restoreStarter(workspace: string, starter: LabFile[], now = new Date()): Promise<string> {
  const name = `.factoryze-backup-${now.toISOString().replace(/[:.]/g, '-')}`, backup = join(workspace, name);
  await mkdir(backup);
  for (const file of captureLabFiles(workspace)) {
    const target = join(backup, ...file.path.split('/'));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, Buffer.from(file.data, 'base64'), { mode: 0o600 });
    await rm(join(workspace, ...file.path.split('/')));
  }
  materializeLabFiles(workspace, starter);
  return name;
}
