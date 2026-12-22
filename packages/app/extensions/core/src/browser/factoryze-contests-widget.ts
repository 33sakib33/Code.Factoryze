import { BaseWidget } from '@theia/core/lib/browser/widgets/widget';
import type { ContestPhase, ContestProblem, ContestRow, ContestSubmission, ContestSummary, ContestView } from '@factoryze/protocol';
import type { ContestReadiness, TaskService } from '../common/task-service';
import { button, el, errorText, icon } from './dom';
import { checkLabel, tokens } from './flow-model';
import { boardRows, contestTime, ContestClock, countdown, duration, groupContests, isJudged, nextProblem, phaseLabel, phaseOf, plural, problemState, shortTokens, startLabel } from './contest-model';

export type ContestActions = { back(): void; connect(purpose: 'signin' | 'agent'): void; openProblem(contest: string, letter: string): void };
type Tab = 'problems' | 'standings' | 'submissions';

/** Contests: the list, and one contest with its problems, standings and the player's own submissions. */
export class FactoryzeContestsWidget extends BaseWidget {
  static readonly ID = 'factoryze-contests';
  private readonly content = el('div', { class: 'fz-page-inner fz-contests' });
  private readonly live = el('p', { class: 'fz-visually-hidden', role: 'status' });
  private readonly clock = new ContestClock();
  private contest?: string;
  private list?: ContestSummary[] | null;
  private view?: ContestView;
  private ready?: ContestReadiness;
  private tab: Tab = 'problems';
  private error = '';
  private shown = '';
  private shownPhase?: ContestPhase;
  private generation = 0;
  private nextLoad = 0;
  private failures = 0;
  private renaming = false;
  /** Text typed into the join form survives the redraws that polling causes. */
  private draft = { name: '', code: '', error: '', busy: false };

  constructor(private readonly service: TaskService, private readonly actions: ContestActions) {
    super();
    this.id = FactoryzeContestsWidget.ID;
    this.title.label = 'Contests';
    this.title.closable = true;
    this.title.iconClass = 'codicon codicon-list-ordered';
    this.addClass('fz-page'); this.addClass('fz-contests-page');
    this.node.tabIndex = 0;
    this.node.append(this.content, this.live);
    // A redraw puts focus back by script, which would show the keyboard ring after a mouse click.
    this.node.addEventListener('pointerdown', () => this.addClass('fz-pointer'), true);
    this.node.addEventListener('keydown', () => this.removeClass('fz-pointer'), true);
    const timer = window.setInterval(() => this.tick(), 1000), settings = () => { if (this.node.offsetParent) void this.load(); else this.nextLoad = 0; };
    window.addEventListener('factoryze-settings-changed', settings);
    this.toDispose.push({ dispose: () => { window.clearInterval(timer); window.removeEventListener('factoryze-settings-changed', settings); } });
  }
  protected override onActivateRequest(): void { this.node.focus(); }

  showList(): void { this.contest = undefined; this.view = undefined; this.reset(); }
  showContest(id: string, tab: Tab = 'problems'): void {
    if (this.contest !== id) { this.view = undefined; this.draft = { name: '', code: '', error: '', busy: false }; this.renaming = false; }
    this.contest = id; this.tab = tab; this.reset();
  }
  private reset(): void { this.error = ''; this.shown = ''; this.shownPhase = undefined; this.failures = 0; this.node.scrollTop = 0; this.draw(); void this.load(); }

  /* ---------- Loading ---------- */
  async load(): Promise<void> {
    const generation = ++this.generation;
    // Set before the request, so the one-second tick never starts a second one.
    this.nextLoad = Date.now() + 30_000;
    try {
      if (this.contest) {
        const [view, ready] = await Promise.all([this.service.contest(this.contest), this.service.contestReadiness()]);
        if (generation !== this.generation) return;
        this.clock.sync(view.serverTime); this.view = view; this.ready = ready;
      } else {
        const reply = await this.service.contests();
        if (generation !== this.generation) return;
        if (reply) this.clock.sync(reply.serverTime);
        this.list = reply?.contests ?? null;
      }
      this.error = ''; this.failures = 0;
    } catch (error) {
      if (generation !== this.generation) return;
      this.failures++; this.error = errorText(error);
    }
    this.nextLoad = Date.now() + this.interval();
    this.draw();
  }
  private interval(): number {
    const phase = this.view && phaseOf(this.view.contest, this.clock.now());
    const judging = this.view?.player?.submissions.some(submission => !isJudged(submission));
    const base = judging ? 4000 : phase === 'live' || (phase === 'ended' && !this.view!.contest.final) ? 12_000 : 45_000;
    return base * Math.min(8, 2 ** this.failures);
  }
  private tick(): void {
    // No offsetParent means another page or tab is in front.
    if (!this.node.offsetParent) return;
    for (const node of this.content.querySelectorAll<HTMLElement>('[data-until]')) {
      const left = Number(node.dataset.until) - this.clock.now(), text = countdown(left);
      if (node.textContent !== text) node.textContent = text;
      node.classList.toggle('fz-ct-close', node.dataset.kind === 'live' && left < 5 * 60_000);
    }
    const phase = this.view && phaseOf(this.view.contest, this.clock.now());
    if (phase && this.shownPhase && phase !== this.shownPhase) {
      // The start and the end are said once, then the problems or the final standings are fetched.
      this.live.textContent = phase === 'live' ? 'The contest has started.' : phase === 'ended' ? 'The contest has ended.' : '';
      this.nextLoad = Math.min(this.nextLoad, Date.now() + 300 + Math.random() * 1200); this.draw();
    }
    if (!document.hidden && Date.now() >= this.nextLoad) void this.load();
  }

  /* ---------- Drawing ---------- */
  /** Redraws only when something changed, and puts the focus and the cursor back where they were. */
  private draw(): void {
    const next = el('div', {}, ...(this.contest ? this.contestPage() : this.listPage()));
    // The running clocks change every second and are updated in place.
    const key = next.innerHTML.replace(/(data-until=[^>]*>)[^<]*/g, '$1');
    if (key === this.shown) return;
    this.shown = key;
    const active = this.content.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
    const focus = active?.dataset.focus, range = active instanceof HTMLInputElement ? [active.selectionStart, active.selectionEnd] as const : undefined;
    this.content.replaceChildren(...Array.from(next.childNodes));
    if (!focus) return;
    const target = this.content.querySelector<HTMLElement>(`[data-focus="${focus}"]`);
    target?.focus({ preventScroll: true });
    if (target instanceof HTMLInputElement && range) target.setSelectionRange(range[0], range[1]);
  }
  private focusable<T extends HTMLElement>(node: T, id: string): T { node.dataset.focus = id; return node; }
  private back(label: string, action: () => void): HTMLElement { return this.focusable(button(label, action, { kind: 'quiet', icon: 'chevron-left', small: true }), 'back'); }
  private pill(phase: ContestPhase): HTMLElement { return el('span', { class: `fz-ct-pill fz-ct-${phase}`, text: phaseLabel[phase] }); }
  private timer(until: string, kind: 'live' | 'upcoming'): HTMLElement {
    return el('time', { class: 'fz-ct-clock', data: { until: String(Date.parse(until)), kind }, text: countdown(Date.parse(until) - this.clock.now()) });
  }

  private listPage(): HTMLElement[] {
    const head = [this.back('Home', this.actions.back), el('header', { class: 'fz-ct-head' }, el('div', {}, el('h1', { text: 'Contests' }), el('p', { class: 'fz-lead', text: 'Everyone gets the same problems at the same time. Solve the most with the fewest tokens.' })))];
    if (this.error && !this.list) return [...head, this.failure()];
    if (this.list === undefined) return [...head, el('p', { class: 'fz-muted', role: 'status', text: 'Loading contests…' })];
    if (this.list === null) return [...head, el('p', { class: 'fz-empty', text: 'This service does not run contests yet.' })];
    if (!this.list.length) return [...head, el('p', { class: 'fz-empty', text: 'No contests are planned yet. New ones appear here.' })];
    const groups = groupContests(this.list, this.clock.now());
    return [...head, ...([['Live now', groups.live], ['Upcoming', groups.upcoming], ['Past', groups.past]] as const).filter(([, rows]) => rows.length).map(([title, rows]) =>
      el('section', { aria: { label: title } }, el('div', { class: 'fz-section-head' }, el('h2', { text: title })), el('ul', { class: 'fz-ct-list' }, ...rows.map(row => this.listRow(row)))))];
  }
  private listRow(contest: ContestSummary): HTMLElement {
    const phase = phaseOf(contest, this.clock.now()), open = phase === 'live' || phase === 'upcoming';
    const label = phase === 'live' ? contest.joined ? 'Enter' : 'Join' : phase === 'upcoming' ? contest.joined ? 'View' : 'Join' : phase === 'ended' ? 'Results' : 'View';
    return el('li', { class: phase === 'live' ? 'fz-ct-live-row' : undefined },
      el('div', {}, el('h3', {}, contest.title, contest.joined && open ? el('span', { class: 'fz-hosted-tag', text: 'Joined' }) : null, contest.access === 'code' && open && !contest.joined ? el('span', { class: 'fz-hosted-tag', text: 'Needs a code' }) : null),
        el('p', { text: [startLabel(contest.startsAt), duration(contest), plural(contest.problemCount, 'problem'), plural(contest.players, 'player')].join(' · ') })),
      open ? el('div', { class: 'fz-ct-left' }, el('span', { text: phase === 'live' ? 'Ends in' : 'Starts in' }), this.timer(phase === 'live' ? contest.endsAt : contest.startsAt, phase)) : phase === 'cancelled' ? this.pill(phase) : null,
      this.focusable(button(label, () => this.showContest(contest.id, phase === 'ended' ? 'standings' : 'problems'), { kind: phase === 'live' ? 'primary' : undefined, aria: `${label}: ${contest.title}` }), `row-${contest.id}`));
  }
  private failure(): HTMLElement {
    return el('div', {}, el('p', { class: 'fz-error', role: 'alert', text: this.error }), this.focusable(button('Try again', () => { this.error = ''; this.shown = ''; this.draw(); void this.load(); }), 'retry'));
  }

  private contestPage(): HTMLElement[] {
    const back = this.back('All contests', () => this.showList()), view = this.view;
    if (!view) return [back, this.error ? this.failure() : el('p', { class: 'fz-muted', role: 'status', text: 'Loading the contest…' })];
    const { contest, player } = view, phase = phaseOf(contest, this.clock.now());
    this.shownPhase = phase;
    const clock = phase === 'live' || phase === 'upcoming' ? el('div', { class: 'fz-ct-left fz-ct-big' }, el('span', { text: phase === 'live' ? 'Ends in' : 'Starts in' }), this.timer(phase === 'live' ? contest.endsAt : contest.startsAt, phase))
      : phase === 'ended' ? el('div', { class: 'fz-ct-left' }, el('span', { text: contest.final ? 'Final results' : 'Judging the last submissions' })) : null;
    const tabs: [Tab, string][] = [['problems', 'Problems'], ['standings', 'Standings'], ...(player?.joined ? [['submissions', 'My submissions'] as [Tab, string]] : [])];
    if (!tabs.some(([id]) => id === this.tab)) this.tab = 'problems';
    const bar = el('div', { class: 'fz-ct-tabs', role: 'tablist', aria: { label: 'Contest sections' } }, ...tabs.map(([id, label], index) => {
      const tab = this.focusable(el('button', { type: 'button', role: 'tab', id: `fz-ct-tab-${id}`, class: 'fz-home-tab', text: label, aria: { selected: String(id === this.tab), controls: 'fz-ct-panel' } }), `tab-${id}`);
      tab.setAttribute('tabindex', id === this.tab ? '0' : '-1');
      tab.addEventListener('click', () => { this.tab = id; this.draw(); });
      tab.addEventListener('keydown', event => {
        const to = event.key === 'ArrowRight' ? tabs[(index + 1) % tabs.length] : event.key === 'ArrowLeft' ? tabs[(index + tabs.length - 1) % tabs.length] : undefined;
        if (!to) return;
        event.preventDefault(); this.tab = to[0]; this.draw(); this.content.querySelector<HTMLElement>(`[data-focus="tab-${to[0]}"]`)?.focus();
      });
      return tab;
    }));
    const panel = el('div', { id: 'fz-ct-panel', role: 'tabpanel', aria: { labelledby: `fz-ct-tab-${this.tab}` } },
      ...(this.tab === 'problems' ? this.problems(view, phase) : this.tab === 'standings' ? this.standings(view, phase) : this.submissions(view, phase)));
    return [back, el('header', { class: 'fz-ct-head' }, el('div', {}, this.pill(phase), el('h1', { text: contest.title }),
      el('p', { class: 'fz-lead', text: [startLabel(contest.startsAt), duration(contest), plural(contest.players, 'player')].join(' · ') }), contest.description ? el('p', { class: 'fz-ct-description', text: contest.description }) : null), clock),
      ...(this.error ? [el('p', { class: 'fz-callout', role: 'status', text: 'Could not refresh just now. Trying again.' })] : []),
      ...(phase === 'live' && contest.judgeOnline === false ? [el('p', { class: 'fz-callout', role: 'status', text: 'Judging is paused. You can still submit: your time is saved and the verdict will follow.' })] : []),
      ...this.you(view, phase), bar, panel,
      el('p', { class: 'fz-help fz-ct-rules', text: `Most problems solved wins, then fewest tokens. Each wrong try adds ${tokens(contest.rules.wrongTokens)} tokens once you solve the problem. ${contest.rules.maxSubmissions} submissions per problem.` })];
  }

  /** Three things to do before solving, in order, each with its own button. They fold into one line when done. */
  private you(view: ContestView, phase: ContestPhase): HTMLElement[] {
    const { contest, player } = view, signedIn = Boolean(player), joined = Boolean(player?.joined), agent = Boolean(this.ready?.agent), you = view.standings.you;
    if (player?.removed) return [el('p', { class: 'fz-callout', role: 'status', text: 'The organizer removed you from this contest.' })];
    if (phase === 'ended' && you && !you.solved) return [el('p', { class: 'fz-ct-line', text: 'You did not solve a problem this time.' })];
    if (phase === 'ended') return you ? [el('p', { class: 'fz-ct-line' }, 'You finished ', el('strong', { text: `${you.rank} of ${view.standings.players ?? view.standings.rows.length}` }), `, with ${plural(you.solved, 'problem')} solved.`)] : [];
    if (phase === 'cancelled') return [];
    if (joined && agent && !this.renaming) return [el('p', { class: 'fz-ct-line' }, 'Playing as ', el('strong', { text: player!.name }), `. Agent ready${this.ready?.model ? ` on ${this.ready.model}` : ''}.`,
      phase === 'live' && you?.solved ? ` Rank ${you.rank}.` : '', ' ', this.focusable(button('Change name', () => this.rename(), { kind: 'link' }), 'rename'),
      ...(phase === 'upcoming' ? [this.focusable(button('Leave', () => void this.act(() => this.service.leaveContest(contest.id)), { kind: 'link' }), 'leave')] : []))];
    const step = (n: number, done: boolean, current: boolean, title: string, ...rest: (HTMLElement | null)[]) => el('li', { class: done ? 'fz-ct-done' : current ? 'fz-ct-current' : undefined },
      el('span', { class: 'fz-ct-step', aria: { hidden: 'true' } }, done ? icon('check') : String(n)), el('div', { class: 'fz-ct-step-text' }, el('h3', {}, title, done ? el('span', { class: 'fz-visually-hidden', text: ', done' }) : null), ...rest));
    return [el('section', { class: 'fz-ct-ready', aria: { label: 'Get ready' } }, el('ol', {},
      step(1, signedIn, !signedIn, signedIn ? 'Signed in' : 'Sign in', signedIn ? null : this.focusable(button('Sign in', () => this.actions.connect('signin'), { kind: 'primary' }), 'signin')),
      step(2, joined && !this.renaming, signedIn && (!joined || this.renaming), joined && !this.renaming ? `Joined as ${player!.name}` : 'Pick a name and join',
        signedIn && (!joined || this.renaming) ? this.joinForm(view) : joined ? this.focusable(button('Change name', () => this.rename(), { kind: 'link' }), 'rename') : null),
      step(3, agent, joined && !agent && !this.renaming, agent ? `Agent ready${this.ready?.model ? ` on ${this.ready.model}` : ''}` : 'Turn on the agent',
        agent ? null : el('p', { class: 'fz-help', text: 'Contests count tokens on the server, so the agent runs on Factoryze credits. You can also solve by hand.' }),
        !agent && joined ? this.focusable(button('Choose a model', () => this.actions.connect('agent'), { kind: 'primary' }), 'agent') : null)))];
  }
  private rename(): void { this.renaming = true; this.draft = { name: this.view?.player?.name ?? '', code: '', error: '', busy: false }; this.draw(); this.content.querySelector<HTMLInputElement>('[data-focus="name"]')?.select(); }
  private joinForm(view: ContestView): HTMLElement {
    const draft = this.draft, joined = Boolean(view.player?.joined), form = el('form', { class: 'fz-ct-join' });
    const name = this.focusable(el('input', { class: 'fz-input', type: 'text', aria: { label: 'Name shown in the standings', ...(draft.error ? { invalid: 'true', describedby: 'fz-ct-join-error' } : {}) } }), 'name');
    name.value = draft.name || (view.player?.name ?? ''); name.placeholder = 'Name in the standings'; name.maxLength = 30; name.autocomplete = 'off'; name.disabled = draft.busy;
    name.addEventListener('input', () => { draft.name = name.value; });
    const code = this.focusable(el('input', { class: 'fz-input', type: 'text', aria: { label: 'Access code' } }), 'code');
    code.value = draft.code; code.placeholder = 'Access code'; code.maxLength = 60; code.autocomplete = 'off'; code.disabled = draft.busy;
    code.addEventListener('input', () => { draft.code = code.value; });
    const submit = this.focusable(button(draft.busy ? 'Saving…' : joined ? 'Save name' : 'Join', () => undefined, { kind: 'primary' }), 'join'); submit.disabled = draft.busy;
    // A real submit button, so Enter works from either field.
    submit.type = 'submit';
    form.noValidate = true;
    form.append(name, ...(view.contest.access === 'code' && !joined ? [code] : []), submit, ...(joined ? [this.focusable(button('Cancel', () => { this.renaming = false; this.draw(); }, { kind: 'quiet' }), 'cancel')] : []));
    if (draft.error) form.append(el('p', { class: 'fz-error', id: 'fz-ct-join-error', role: 'alert', text: draft.error }));
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (draft.busy) return;
      const value = name.value.trim(); draft.name = name.value;
      if ([...value].length < 2) { draft.error = 'Enter a name of at least 2 characters.'; this.draw(); return; }
      void this.act(() => this.service.joinContest(view.contest.id, value, code.value.trim()), joined ? 'Name changed.' : 'You joined the contest.');
    });
    return form;
  }
  private async act(run: () => Promise<ContestView>, done = ''): Promise<void> {
    const draft = this.draft; draft.busy = true; draft.error = ''; this.draw();
    try {
      const view = await run();
      ++this.generation; this.view = view; this.clock.sync(view.serverTime); this.renaming = false; this.live.textContent = done;
    } catch (error) { draft.error = errorText(error); }
    draft.busy = false; this.nextLoad = Date.now() + this.interval(); this.draw();
  }

  private problems(view: ContestView, phase: ContestPhase): HTMLElement[] {
    const { contest, player } = view;
    if (!contest.problems.length) {
      const label = phase === 'cancelled' ? 'Never opened' : phase === 'live' ? 'Opening…' : 'Opens at the start';
      return [el('ul', { class: 'fz-ct-problems' }, ...Array.from({ length: contest.problemCount }, (_, index) => el('li', { class: 'fz-ct-locked' }, el('span', { class: 'fz-ct-letter', text: String.fromCharCode(65 + index) }), el('div', {}, el('h3', { text: label })), icon('lock'))))];
    }
    const next = player?.joined && phase === 'live' ? nextProblem(view, '') : undefined;
    return [el('ul', { class: 'fz-ct-problems' }, ...contest.problems.map(problem => this.problem(view, problem, phase, next?.letter === problem.letter)))];
  }
  private problem(view: ContestView, problem: ContestProblem, phase: ContestPhase, next: boolean): HTMLElement {
    const state = problemState(view, problem.letter), playing = phase === 'live' && view.player?.joined;
    const action = playing ? state.kind === 'solved' ? 'Open' : state.kind === 'new' ? 'Solve' : 'Continue' : '';
    return el('li', { class: `fz-ct-is-${state.kind}` }, el('span', { class: 'fz-ct-letter' }, state.kind === 'solved' ? icon('check') : problem.letter),
      el('div', {}, el('h3', { text: state.kind === 'solved' ? `${problem.letter}. ${problem.title}` : problem.title }), el('p', { text: problem.brief }),
        el('div', { class: 'fz-task-meta fz-ct-meta' }, el('span', { text: `${shortTokens(problem.budgetTokens)} token budget`, title: `${tokens(problem.budgetTokens)} tokens` }),
          problem.timeHintMinutes ? el('span', { text: `About ${problem.timeHintMinutes} minutes` }) : null,
          el('span', { text: problem.tried ? `${problem.solved} of ${problem.tried} solved` : 'No tries yet' }),
          view.player?.joined && state.kind !== 'new' ? el('span', { class: `fz-state fz-ct-state-${state.kind}`, text: state.label }) : null,
          problem.wasPublic ? el('span', { text: 'Was already public' }) : null)),
      action ? this.focusable(button(action, () => this.actions.openProblem(view.contest.id, problem.letter), { kind: next ? 'primary' : undefined, aria: `${action} problem ${problem.letter}, ${problem.title}` }), `problem-${problem.letter}`) : null);
  }

  private standings(view: ContestView, phase: ContestPhase): HTMLElement[] {
    const board = view.standings, you = view.player?.joined ? board.you?.name ?? view.player.name : undefined;
    if (phase === 'upcoming') return [el('p', { class: 'fz-empty', text: 'Standings open at the start.' })];
    if (!board.rows.length) return [el('p', { class: 'fz-empty', text: phase === 'cancelled' ? 'This contest was cancelled.' : 'No players yet.' })];
    const row = (item: ContestRow) => el('tr', { class: item.name === you ? 'fz-ct-you' : undefined }, el('td', { class: 'fz-ct-rank', text: String(item.rank) }),
      el('th', {}, item.name, item.name === you ? el('span', { class: 'fz-hosted-tag', text: 'You' }) : null), el('td', { class: 'fz-num', text: String(item.solved) }),
      el('td', { class: 'fz-num', text: item.solved ? shortTokens(item.tokens) : '—', title: item.solved ? `${tokens(item.tokens)} tokens` : undefined }),
      ...board.problems.map(letter => {
        const cell = item.cells.find(value => value.letter === letter);
        if (!cell || (!cell.solved && !cell.wrong && !cell.pending)) return el('td', { class: 'fz-ct-cell' }, el('span', { class: 'fz-visually-hidden', text: 'Not tried' }));
        if (!cell.solved) return el('td', { class: 'fz-ct-cell', title: cell.pending ? 'Being judged' : plural(cell.wrong, 'wrong try', 'wrong tries') }, cell.pending ? '?' : `−${cell.wrong}`);
        return el('td', { class: `fz-ct-cell fz-ct-solved${cell.first ? ' fz-ct-first' : ''}`, title: `${tokens(cell.tokens)} tokens, ${contestTime(cell.seconds)} into the contest${cell.wrong ? `, ${plural(cell.wrong, 'wrong try', 'wrong tries')}` : ''}${cell.first ? '. First to solve it' : ''}` },
          el('strong', { text: shortTokens(cell.tokens) }), el('small', { text: contestTime(cell.seconds) + (cell.wrong ? ` −${cell.wrong}` : '') }));
      }));
    const rows = boardRows(board.rows, board.you), total = board.players ?? board.rows.length;
    return [el('p', { class: 'fz-help', text: board.final ? 'Final.' : phase === 'ended' ? `Not final yet: ${plural(board.waiting, 'submission')} still being judged.` : 'Live. Updates by itself.' }),
      el('div', { class: 'fz-table-wrap' }, el('table', { class: 'fz-results fz-ct-board' }, el('thead', {}, el('tr', {}, el('th', { text: '#' }), el('th', { text: 'Player' }), el('th', { class: 'fz-num', text: 'Solved' }), el('th', { class: 'fz-num', text: 'Tokens' }),
        ...board.problems.map(letter => el('th', { class: 'fz-ct-cell', text: letter })))), el('tbody', {}, ...rows.map(row)))),
      ...(rows.length < total ? [el('p', { class: 'fz-help', text: `Showing ${rows.length} of ${plural(total, 'player')}. The website has the full list.` })] : [])];
  }

  private submissions(view: ContestView, phase: ContestPhase): HTMLElement[] {
    const rows = view.player?.submissions ?? [];
    if (!rows.length) return [el('p', { class: 'fz-empty', text: 'Nothing submitted yet.' })];
    const verdict = (item: ContestSubmission): string => item.state === 'accepted' ? 'Solved' : item.state === 'rejected' ? `${item.passed} of ${item.total} checks` : item.state === 'error' ? 'Could not be judged. It costs you nothing.' : item.state === 'judging' ? 'Being judged' : 'In the queue';
    return [el('ul', { class: 'fz-ct-submissions' }, ...rows.map(item => el('li', {}, el('span', { class: 'fz-ct-letter', text: item.letter }),
      el('div', {}, el('strong', { class: `fz-ct-result-${item.state}`, text: verdict(item) }),
        el('p', { class: 'fz-help', text: `Submission ${item.number} · ${tokens(item.tokens)} tokens · ${contestTime(Math.max(0, (Date.parse(item.submittedAt) - Date.parse(view.contest.startsAt)) / 1000))}` }),
        phase === 'ended' && item.checks?.length ? el('ul', { class: 'fz-checks' }, ...item.checks.map(check => el('li', { class: check.passed ? 'fz-ok' : 'fz-bad' }, icon(check.passed ? 'check' : 'close'), el('span', { text: checkLabel(check.name) }, el('span', { class: 'fz-visually-hidden', text: check.passed ? ' passed' : ' failed' }))))) : null))))];
  }
}
