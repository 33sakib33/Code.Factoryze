import type { ContestSubmission, PracticeWorkspace } from '@factoryze/protocol';
import type { TaskService } from '../common/task-service';
import { steps } from './dialogs';
import { button, el, errorText, icon, modal } from './dom';
import { nextProblem, plural, verdictCopy } from './contest-model';
import type { ContestSession } from './contest-session';
import { tokens } from './flow-model';

/** Downloads a problem and prepares its folder, then opens it. */
export function openProblemDialog(service: Pick<TaskService, 'startContestProblem'>, contest: string, letter: string, open: (workspace: string) => Promise<void>): void {
  const m = modal(`Problem ${letter}`, { closable: false }), progress = steps(['Getting the files and preparing Python', 'Opening the editor']);
  const cancel = (event: Event) => event.preventDefault();
  m.dialog.addEventListener('cancel', cancel);
  const run = async (): Promise<void> => {
    m.body.replaceChildren(progress.list); m.foot.replaceChildren(); progress.items[0]!.set('doing');
    try {
      const result: PracticeWorkspace = await service.startContestProblem(contest, letter);
      progress.items[0]!.set('done'); progress.items[1]!.set('doing');
      await open(result.workspace); m.close();
    } catch (error) {
      progress.items[0]!.set('failed');
      m.dialog.removeEventListener('cancel', cancel);
      m.body.append(el('p', { class: 'fz-error', role: 'alert', text: errorText(error) }));
      m.foot.replaceChildren(button('Close', () => m.close()), button('Try again', () => void run(), { kind: 'primary' }));
    }
  };
  void run();
}

export type SubmitActions = { save(): Promise<void>; standings(): void; openProblem(letter: string): void; notify(submission: ContestSubmission): void };

/** Confirm, send, wait, verdict: one dialog. Closing it while the judge works turns the verdict into a notification. */
export function submitContestDialog(session: ContestSession, workspace: string, service: Pick<TaskService, 'submitContestProblem'>, actions: SubmitActions): void {
  const letter = session.attempt.letter, rules = session.view?.contest.rules ?? { wrongTokens: 1000, maxSubmissions: 20 };
  const mine = session.view?.player?.problems.find(problem => problem.letter === letter);
  const m = modal(`Submit problem ${letter}?`);
  let open = true;
  void m.closed.then(() => { open = false; });
  const standings = () => button('Standings', () => { m.close(); actions.standings(); });
  const say = (title: string, text: string): void => {
    m.dialog.querySelector('h2')!.textContent = title;
    m.body.replaceChildren(el('p', { text }));
    m.foot.replaceChildren(standings(), button('Close', () => m.close(), { kind: 'primary' }));
  };
  if (session.phase !== 'live') { say('The contest is over', 'Submissions are closed. What you solved in time stands.'); return; }
  if (mine?.solved) { say(`Problem ${letter} is already solved`, 'Your first accepted submission counts. Nothing you do here changes your result.'); return; }
  // The server's own count, asked for again: the last reading can be older than the latest prompt.
  const used = el('dd', { text: `${mine?.submissions ?? 0} of ${rules.maxSubmissions} used` }), spent = el('dd', { text: 'Counting…' });
  void session.refresh().catch(() => undefined).then(() => {
    const now = session.view?.player?.problems.find(problem => problem.letter === letter);
    used.textContent = `${now?.submissions ?? 0} of ${rules.maxSubmissions} used`; spent.textContent = tokens(now?.tokens ?? 0);
  });
  m.body.append(el('p', { text: 'The contest server runs the hidden checks on your files.' }),
    el('dl', { class: 'fz-facts' }, el('dt', { text: 'Submissions' }), used,
      el('dt', { text: 'Tokens so far' }), spent,
      el('dt', { text: 'Wrong try' }), el('dd', { text: `Adds ${tokens(rules.wrongTokens)} tokens if you solve it later` })));
  const go = button('Submit', () => void send(), { kind: 'primary' });
  m.foot.append(button('Cancel', () => m.close()), go);
  go.focus();

  async function send(): Promise<void> {
    const progress = steps(['Sending your files', 'Running the hidden checks']), note = el('p', { class: 'fz-help', role: 'status' });
    m.dialog.querySelector('h2')!.textContent = `Problem ${letter}`;
    m.body.replaceChildren(progress.list, note); m.foot.replaceChildren(); progress.items[0]!.set('doing');
    let submission: ContestSubmission;
    try { await actions.save(); submission = await service.submitContestProblem(workspace); }
    catch (error) {
      progress.items[0]!.set('failed');
      m.body.append(el('p', { class: 'fz-error', role: 'alert', text: errorText(error) }));
      m.foot.replaceChildren(button('Close', () => m.close()), button('Try again', () => void send(), { kind: 'primary' }));
      return;
    }
    progress.items[0]!.set('done'); progress.items[1]!.set('doing');
    m.foot.replaceChildren(button('Keep working', () => m.close(), { title: 'The verdict will appear as a notification.' }));
    void session.refresh().catch(() => undefined);
    submission = await session.verdict(submission, online => { note.textContent = online ? '' : 'Judging is paused right now. Your submission is saved with its time, and the verdict will follow.'; });
    if (open) verdict(submission); else actions.notify(submission);
  }

  function verdict(submission: ContestSubmission): void {
    const copy = verdictCopy(submission, rules.wrongTokens), view = session.view, you = view?.standings.you, next = view && nextProblem(view, letter);
    m.dialog.querySelector('h2')!.textContent = copy.title;
    m.body.replaceChildren(el('div', { class: `fz-ct-verdict fz-ct-${copy.kind}`, role: 'status' }, icon(copy.kind === 'pass' ? 'pass-filled' : copy.kind === 'fail' ? 'error' : 'info'),
      el('div', {}, el('p', { text: copy.text }),
        copy.kind === 'pass' && you ? el('p', {}, 'You are ', el('strong', { text: `rank ${you.rank}` }), ` of ${plural(view!.standings.players ?? view!.standings.rows.length, 'player')}.`) : null,
        copy.kind === 'pass' && view && !next ? el('p', { text: 'You solved every problem.' }) : null)));
    if (copy.kind !== 'pass') { m.foot.replaceChildren(standings(), button('Keep working', () => m.close(), { kind: 'primary' })); }
    else m.foot.replaceChildren(...(next ? [standings(), button(`Next: ${next.letter}. ${next.title}`, () => { m.close(); actions.openProblem(next.letter); }, { kind: 'primary' })]
      : [button('Close', () => m.close()), button('Standings', () => { m.close(); actions.standings(); }, { kind: 'primary' })]));
    m.foot.querySelector<HTMLButtonElement>('.fz-primary')?.focus();
  }
}

export function restoreStarterDialog(run: () => Promise<string>): void {
  const m = modal('Restore the starter files?');
  const go = button('Restore starter files', () => void (async () => {
    go.disabled = true;
    try { const folder = await run(); m.body.replaceChildren(el('p', { role: 'status', text: `The starter files are back. Your version is in ${folder}.` })); m.foot.replaceChildren(button('Close', () => m.close(), { kind: 'primary' })); }
    catch (error) { go.disabled = false; m.body.querySelector('.fz-error')?.remove(); m.body.append(el('p', { class: 'fz-error', role: 'alert', text: errorText(error) })); }
  })(), { kind: 'primary' });
  m.body.append(el('p', { text: 'Your current files move to a backup folder inside this attempt. Tokens and wrong tries stay counted.' }));
  m.foot.append(button('Cancel', () => m.close()), go);
}
