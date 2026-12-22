import { BaseWidget } from '@theia/core/lib/browser/widgets/widget';
import type { PracticeWorkspace } from '@factoryze/protocol';
import { button, el, icon } from './dom';
import { tokens } from './flow-model';
import { problemState } from './contest-model';
import type { ContestSession } from './contest-session';

export type BriefContestActions = { openProblem(letter: string): void; openContest(): void; restore(): void };

/** The task brief, pinned above the file tree in the Explorer. */
export class FactoryzeBriefWidget extends BaseWidget {
  static readonly ID = 'factoryze-brief';
  constructor() {
    super();
    this.id = FactoryzeBriefWidget.ID;
    this.title.label = 'Task';
    this.title.caption = 'Task brief';
    this.addClass('fz-brief');
  }
  /** The contest around this problem: its other problems, what the server counted, and the way to the standings. */
  private readonly contest = el('section', { class: 'fz-brief-contest', hidden: true, aria: { label: 'Contest' } });
  private drawn = '';
  displayContest(session: ContestSession, actions: BriefContestActions): void {
    const view = session.view, here = session.attempt.letter, mine = view?.player?.problems.find(problem => problem.letter === here);
    const next = el('div', {}, el('h3', { text: session.attempt.title }),
      ...(view?.contest.problems.length ? [el('div', { class: 'fz-brief-problems', role: 'group', aria: { label: 'Problems' } }, ...view.contest.problems.map(problem => {
        const state = problemState(view, problem.letter), label = `${problem.letter}. ${problem.title}. ${state.label}`;
        const chip = el('button', { type: 'button', class: `fz-ct-letter fz-ct-is-${state.kind}`, title: label, aria: { label, ...(problem.letter === here ? { current: 'true' } : {}) }, on: { click: () => { if (problem.letter !== here) actions.openProblem(problem.letter); } } }, state.kind === 'solved' ? icon('check') : problem.letter);
        if (session.phase !== 'live' && problem.letter !== here) chip.disabled = true;
        return chip;
      }))] : []),
      ...(mine ? [el('p', { text: problemState(view!, here).label })] : []),
      el('div', { class: 'fz-actions' }, button('Standings', () => actions.openContest(), { small: true }), ...(session.phase === 'live' && !mine?.solved ? [button('Restore starter files', () => actions.restore(), { kind: 'link' })] : [])));
    if (next.innerHTML === this.drawn) return;
    this.drawn = next.innerHTML;
    this.contest.hidden = false; this.contest.replaceChildren(...Array.from(next.childNodes));
  }
  display(context: PracticeWorkspace | null, python?: string): void {
    if (!context) { this.node.replaceChildren(el('p', { class: 'fz-muted', text: 'This folder isn\'t a Factoryze attempt.' })); return; }
    const { task } = context;
    this.node.replaceChildren(this.contest, el('p', { text: task.brief }), el('dl', {},
      el('dt', { text: 'Time' }), el('dd', { text: `About ${task.timeHintMinutes ?? 30} minutes` }),
      el('dt', { text: 'Budget' }), el('dd', { text: `${tokens(context.budgetTokens ?? 100000)} tokens` }),
      el('dt', { text: 'Python' }), el('dd', { text: python ? `${python} in .venv` : `${task.minimumPython} or newer, in .venv` }),
      ...(task.recommendedKnowledge?.length ? [el('dt', { text: 'Helpful background' }), el('dd', { text: task.recommendedKnowledge.join(' · ') })] : [])));
  }
}
