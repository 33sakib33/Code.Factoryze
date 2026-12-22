import { BaseWidget } from '@theia/core/lib/browser/widgets/widget';
import type { AttemptSummary, ContestSummary, ModelSettingsView, ReportSummary, TaskPack } from '@factoryze/protocol';
import type { PracticeTask, TaskTopicCount } from '../common/task-service';
import { isModelConfigured } from '@factoryze/protocol';
import type { TaskService } from '../common/task-service';
import { button, el, errorText, meter } from './dom';
import { continueAttempts, dateLabel, relativeTime, tokens } from './flow-model';
import { browseTasks, pageSize, topicFacets, topicLabel, untaggedTopic } from './task-browser';
import { starterPicks } from './first-run';
import { ContestClock, countdown, currentAttempts, duration, homeContest, phaseOf, plural, startLabel } from './contest-model';
import { homeRecord, latestResults, recordCellLabel, recordSummary, taskStatus } from './home-record';

export type HomeActions = {
  continueAttempt(attempt: AttemptSummary): void;
  start(task: TaskPack, attempts: AttemptSummary[]): void;
  importTask(zip: boolean): void;
  connect(): void;
  report(summary: ReportSummary): void;
  joinLab?():void;
  /** Opens the contest list, or one contest. */
  contests?(id?: string):void;
  /** Tells the title bar whether this service runs contests. */
  contestsKnown?(available: boolean):void;
};

/**
 * The first screen. Nothing opens until the student chooses an attempt or a task.
 * Tasks are on the left and the student's own progress (record, results, lab and import) stays in view on the right,
 * so nothing has to be found by scrolling. A window too narrow for two columns shows them as two tabs instead.
 */
export class FactoryzeHomeWidget extends BaseWidget {
  static readonly ID = 'factoryze-home';
  private readonly content = el('div', { class: 'fz-home-inner' });
  private generation = 0;
  private showAllAttempts = false;
  private showAllResults = false;
  private tab: 'tasks' | 'progress' = 'tasks';
  private taskQuery = '';
  private selectedTopic = '';
  private taskPage = 0;
  private hostedPage = 0;
  private hostedCursors = [''];
  private readonly contestClock = new ContestClock();
  private contests: ContestSummary[] | null = null;
  /** Filled when the service answers, so a slow or missing service never holds Home back. */
  private readonly contestSlot = el('div', { class: 'fz-home-contest', hidden: true });

  constructor(private readonly service: TaskService, private readonly actions: HomeActions) {
    super();
    this.id = FactoryzeHomeWidget.ID;
    this.title.label = 'Home';
    this.title.closable = false;
    this.addClass('fz-page');
    this.addClass('fz-home');
    this.node.tabIndex = 0;
    this.node.append(this.content);
    const refresh = () => { void this.refresh(); };
    window.addEventListener('factoryze-settings-changed', refresh);
    const contestTimer = window.setInterval(() => { if (this.node.offsetParent) this.renderContest(); }, 1000);
    this.toDispose.push({ dispose: () => { window.removeEventListener('factoryze-settings-changed', refresh); window.clearInterval(contestTimer); } });
  }

  protected override onActivateRequest(): void { this.tab = 'tasks'; this.node.focus(); void this.refresh(); }

  async refresh(): Promise<void> {
    const generation = ++this.generation;
    void this.loadContests();
    try {
      const [tasks, attempts, reports, settings, hostedTopics] = await Promise.all([this.service.localTasks(), this.service.attempts(), this.service.reports(),
        this.service.settings().catch(() => null), this.service.hostedTopics().catch(() => [])]);
      if (generation === this.generation) this.render(tasks, attempts, reports, settings, hostedTopics);
    } catch (error) {
      if (generation === this.generation) this.content.replaceChildren(el('p', { class: 'fz-error', role: 'alert', text: errorText(error) }),
        button('Try again', () => void this.refresh()));
    }
  }

  private async loadContests(): Promise<void> {
    if (!this.actions.contests) return;
    // Offline, keep what was shown: its times are still right.
    try { const reply = await this.service.contests(); if (reply) this.contestClock.sync(reply.serverTime); this.contests = reply?.contests ?? null; } catch { return; }
    this.actions.contestsKnown?.(this.contests !== null);
    this.renderContest();
  }
  private contestKey = '';
  private renderContest(): void {
    const contest = this.contests && homeContest(this.contests, this.contestClock.now()), phase = contest && phaseOf(contest, this.contestClock.now());
    const key = contest ? `${contest.id} ${phase} ${contest.joined} ${contest.players}` : '';
    if (key !== this.contestKey) {
      this.contestKey = key; this.contestSlot.hidden = !contest;
      const label = phase === 'live' ? contest!.joined ? 'Enter contest' : 'Join now' : contest?.joined ? 'View contest' : 'Join';
      this.contestSlot.replaceChildren(...(contest ? [el('div', {}, el('h2', {}, el('span', { class: `fz-ct-pill fz-ct-${phase}`, text: phase === 'live' ? 'Live' : 'Contest' }), contest.title, contest.joined ? el('span', { class: 'fz-hosted-tag', text: 'Joined' }) : null),
        el('p', { text: [phase === 'live' ? '' : startLabel(contest.startsAt), duration(contest), plural(contest.problemCount, 'problem'), plural(contest.players, 'player')].filter(Boolean).join(' · ') })),
        el('div', { class: 'fz-ct-left' }, el('span', { text: phase === 'live' ? 'Ends in' : 'Starts in' }), el('time', { class: 'fz-ct-clock' })),
        button(label, () => this.actions.contests!(contest.id), { kind: 'primary', aria: `${label}: ${contest.title}` })] : []));
    }
    if (contest) this.contestSlot.querySelector('time')!.textContent = countdown(Date.parse(phase === 'live' ? contest.endsAt : contest.startsAt) - this.contestClock.now());
  }

  private render(tasks: PracticeTask[], attempts: AttemptSummary[], reports: ReportSummary[], settings: ModelSettingsView | null, remoteTopics: TaskTopicCount[]): void {
    this.hostedPage = 0;
    this.hostedCursors = [''];
    const main: HTMLElement[] = [];
    const taskSearch = el('input', { type: 'search', aria: { label: 'Search practice tasks' } });
    const intro = el('header', { class: 'fz-home-intro' },
      el('div', {}, el('h1', { text: 'Find a task to practice' }),
        el('p', { text: 'Choose a problem, work on it in the editor, and submit to see your result.' })));

    // First run: three ways in, above the catalog, until the first result is submitted.
    const picks = starterPicks(tasks, reports);
    const starters = picks.length ? el('section', { class: 'fz-home-section fz-home-starters', aria: { label: 'Pick your first bug' } },
      el('div', { class: 'fz-section-head' }, el('div', {}, el('h2', { text: 'Pick your first bug' }),
        el('p', { class: 'fz-home-section-description', text: 'Fix it with the agent on a token budget. The fewer tokens you spend, the better.' }))),
      el('div', { class: 'fz-starter-grid' }, ...picks.map(({ task, recommended }) => el('article', { class: `fz-starter${recommended ? ' fz-starter-first' : ''}` },
        el('span', { class: 'fz-starter-tag', text: recommended ? 'Start here' : topicLabel(task.topics?.[0] ?? untaggedTopic) }),
        el('h3', { text: task.title }),
        el('p', { text: task.brief }),
        el('ul', { class: 'fz-starter-facts' },
          el('li', { text: `About ${task.timeHintMinutes ?? 30} minutes` }),
          el('li', { text: `${tokens(task.budgetTokens ?? settings?.budgetTokens ?? 100_000)} tokens` })),
        button('Start', () => this.actions.start(task, attempts), { kind: recommended ? 'primary' : undefined, aria: `Start with ${task.title}` }))))) : null;

    const resumable = currentAttempts(attempts), recent = continueAttempts(resumable, this.showAllAttempts ? 'all' : 3);
    if (recent.length) main.push(el('section', { class: 'fz-home-section fz-home-continue', aria: { label: 'Continue' } }, el('div', { class: 'fz-section-head' }, el('h2', { text: 'Continue' }),
      ...(resumable.length > 3 ? [button(this.showAllAttempts ? 'Show recent attempts' : 'Show all attempts', () => {
        this.showAllAttempts = !this.showAllAttempts;
        this.render(tasks, attempts, reports, settings, remoteTopics);
      }, { small: true })] : [])),
      el('div', { class: 'fz-continue-list' }, ...recent.map((attempt, index) => el('article', { class: `fz-continue${index ? ' fz-other' : ''}` },
        el('div', {}, el('h3', { text: attempt.title }),
          el('p', { text: attempt.contest ? `${attempt.contest.title}, problem ${attempt.contest.letter}. Last worked on ${relativeTime(attempt.lastActivityAt)}.` : `Attempt ${attempt.attempt}, started ${relativeTime(attempt.startedAt)}. ${attempt.latest
            ? `Last submitted ${relativeTime(attempt.latest.submittedAt)}: ${attempt.latest.passed} of ${attempt.latest.total} checks passed.`
            : `Last worked on ${relativeTime(attempt.lastActivityAt)}.`}` })),
        el('div', { class: 'fz-usage' }, meter([{ tokens: attempt.weighted, label: 'Used' }], attempt.budgetLimit, true),
          el('span', { text: `${tokens(attempt.weighted)} of ${tokens(attempt.budgetLimit)} tokens` })),
        button('Continue', () => this.actions.continueAttempt(attempt), { kind: index ? undefined : 'primary', aria: `Continue ${attempt.title}, attempt ${attempt.attempt}` }))))));

    taskSearch.placeholder = 'Search title, topic, or skill'; taskSearch.value = this.taskQuery;
    const topicCounts = new Map<string, number>();
    for (const facet of [...topicFacets(tasks), ...remoteTopics]) topicCounts.set(facet.id, (topicCounts.get(facet.id) ?? 0) + facet.count);
    const facets = [...topicCounts].map(([id, count]) => ({ id, count })).sort((a, b) =>
      a.id === untaggedTopic ? 1 : b.id === untaggedTopic ? -1 : b.count - a.count || a.id.localeCompare(b.id));
    if (this.selectedTopic && !facets.some(facet => facet.id === this.selectedTopic)) this.selectedTopic = '';
    const taskCount = el('p', { class: 'fz-home-section-description', role: 'status' });
    const taskList = el('ul', { class: 'fz-task-list' });
    const noMatches = el('p', { class: 'fz-empty' });
    const topicSelect = el('select', { aria: { label: 'Filter practice tasks by topic' } },
      el('option', { text: 'All topics' }), ...facets.map(facet => el('option', { text: `${topicLabel(facet.id)} (${facet.count})` })));
    topicSelect.options[0].value = '';
    facets.forEach((facet, index) => { topicSelect.options[index + 1].value = facet.id; });
    topicSelect.value = this.selectedTopic;
    const chips = el('div', { class: 'fz-topic-chips', role: 'group', aria: { label: 'Popular topics' } });
    const quickTopics = ['', ...facets.slice(0, 6).map(facet => facet.id)];
    for (const topic of quickTopics) {
      const count = facets.find(facet => facet.id === topic)?.count;
      const chip = el('button', { type: 'button', class: 'fz-topic-chip', text: topic ? `${topicLabel(topic)} ${count}` : 'All problems' });
      chip.dataset.topic = topic;
      chip.addEventListener('click', () => { this.selectedTopic = topic; this.taskPage = 0; topicSelect.value = topic; renderPage(); resetHosted(); });
      chips.append(chip);
    }
    const previous = button('Previous', () => { this.taskPage--; renderPage(); }, { small: true });
    const next = button('Next', () => { this.taskPage++; renderPage(); }, { small: true });
    const pageLabel = el('span', { class: 'fz-home-page-label' });
    const pagination = el('nav', { class: 'fz-home-pagination', aria: { label: 'Practice task pages' } }, previous, pageLabel, next);
    const row = (task: PracticeTask) => { const status = taskStatus(task.id, attempts, reports); return el('li', {},
      el('div', {}, el('h3', {}, task.title, ...(task.hosted ? [el('span', { class: 'fz-hosted-tag', title: 'Published by your Factoryze service', text: 'Hosted' })] : [])), el('p', { text: task.brief, title: task.brief })),
      el('div', { class: 'fz-task-meta' },
        el('span', { text: (task.topics?.length ? task.topics.map(topicLabel).join(' · ') : topicLabel(untaggedTopic)) }),
        el('span', { text: `About ${task.timeHintMinutes ?? 30} minutes` }),
        el('span', { text: `Python ${task.minimumPython}+` }),
        el('span', { class: `fz-state fz-state-${status.kind}`, text: status.label })),
      button(status.kind === 'solved' ? 'Try again' : status.kind === 'progress' ? 'Open' : 'Start', () => this.actions.start(task, attempts),
        { kind: status.kind === 'solved' ? undefined : 'primary', aria: `Start ${task.title}` })); };
    let remoteVisible = false, remoteLoaded = false, remoteRequest = 0;
    const renderPage = () => {
      const found = browseTasks(tasks, { topic: this.selectedTopic, query: this.taskQuery, page: this.taskPage, pageSize });
      this.taskPage = found.page;
      taskList.replaceChildren(...found.items.map(row));
      const first = found.total ? found.page * pageSize + 1 : 0;
      const last = Math.min(found.total, (found.page + 1) * pageSize);
      taskCount.textContent = found.total ? `Bundled: ${first}–${last} of ${found.total}` : 'No bundled matches';
      noMatches.textContent = tasks.length ? 'No tasks match your search. Try a different word or topic.' : 'No practice tasks are available yet. Refresh the list or import a task below.';
      noMatches.hidden = found.total > 0 || !remoteLoaded || remoteVisible;
      pagination.hidden = found.total <= pageSize;
      previous.disabled = found.page === 0;
      next.disabled = found.page + 1 >= found.pages;
      pageLabel.textContent = `Page ${found.page + 1} of ${found.pages}`;
      for (const chip of chips.querySelectorAll<HTMLButtonElement>('button')) chip.setAttribute('aria-pressed', String(chip.dataset.topic === this.selectedTopic));
    };
    const remoteList = el('ul', { class: 'fz-task-list' });
    const remoteCount = el('p', { class: 'fz-home-section-description', role: 'status', text: 'Loading online problems…' });
    const remoteNote = el('p', { class: 'fz-help', text: 'Sign in on this device when you choose to download a hosted task.' });
    const remotePrevious = button('Previous online page', () => { this.hostedPage--; void loadHosted(); }, { small: true });
    const remoteNext = button('Next online page', () => { this.hostedPage++; void loadHosted(); }, { small: true });
    const remotePageLabel = el('span', { class: 'fz-home-page-label' });
    const remotePagination = el('nav', { class: 'fz-home-pagination', aria: { label: 'Online task pages' } }, remotePrevious, remotePageLabel, remoteNext);
    remotePagination.hidden = true;
    const loadHosted = async () => {
      const request = ++remoteRequest;
      remoteLoaded = false;
      remoteCount.textContent = 'Loading online problems…';
      remoteList.replaceChildren();
      remotePagination.hidden = true;
      try {
        const page = await this.service.browseHosted({ query: this.taskQuery.trim(), topic: this.selectedTopic,
          after: this.hostedCursors[this.hostedPage] ?? '', limit: pageSize });
        if (request !== remoteRequest || !this.content.contains(remoteList)) return;
        remoteLoaded = true; remoteVisible = page.tasks.length > 0;
        remoteList.replaceChildren(...page.tasks.map(row));
        if (page.nextCursor) this.hostedCursors[this.hostedPage + 1] = page.nextCursor;
        else this.hostedCursors.length = this.hostedPage + 1;
        remoteCount.textContent = page.tasks.length ? `Online problems · page ${this.hostedPage + 1}` : 'No online matches';
        remotePrevious.disabled = this.hostedPage === 0;
        remoteNext.disabled = !page.nextCursor;
        remotePagination.hidden = this.hostedPage === 0 && !page.nextCursor;
        remotePageLabel.textContent = `Page ${this.hostedPage + 1}`;
        renderPage();
      } catch {
        if (request !== remoteRequest || !this.content.contains(remoteList)) return;
        remoteLoaded = true; remoteVisible = false;
        remoteCount.textContent = 'Online catalog unavailable. Bundled tasks are ready offline.';
        renderPage();
      }
    };
    const resetHosted = () => { this.hostedPage = 0; this.hostedCursors = ['']; void loadHosted(); };
    let searchTimer: ReturnType<typeof setTimeout> | undefined;
    taskSearch.maxLength = 80;
    taskSearch.addEventListener('input', () => { this.taskQuery = taskSearch.value; this.taskPage = 0; clearTimeout(searchTimer); searchTimer = setTimeout(() => { renderPage(); resetHosted(); }, 200); });
    topicSelect.addEventListener('change', () => { this.selectedTopic = topicSelect.value; this.taskPage = 0; renderPage(); resetHosted(); });
    renderPage();
    // The heading, topics and search stay put while the list below them scrolls inside the panel.
    main.push(el('section', { class: 'fz-home-section fz-home-catalog', aria: { label: 'Practice tasks' } },
      el('div', { class: 'fz-catalog-top' },
        el('div', { class: 'fz-section-head' }, el('div', {}, el('h2', { text: 'Practice tasks' }), taskCount)),
        chips,
        el('div', { class: 'fz-home-search' }, taskSearch, topicSelect,
          button('Refresh tasks', () => void this.refresh(), { icon: 'refresh', small: true }))),
      taskList, pagination,
      el('div', { class: 'fz-section-head fz-online-head' }, el('div', {}, el('h3', { text: 'Online problems' }), remoteCount)),
      remoteList, noMatches, remotePagination, remoteNote));

    // The newest results are always in view; older ones are one click away, never below a scroll.
    const latest = latestResults(reports, this.showAllResults);
    const results = el('section', { class: 'fz-home-section fz-home-results', aria: { label: 'Results' } }, el('div', { class: 'fz-section-head' },
      el('div', {}, el('h2', { text: 'Results' }), el('p', { class: 'fz-home-section-description', text: reports.length
        ? `${reports.length} saved ${reports.length === 1 ? 'submission' : 'submissions'}. Open a row for the full report.`
        : 'Your submitted attempts will appear here.' })),
      ...(latest.hidden || this.showAllResults && reports.length > 3 ? [button(this.showAllResults ? 'Show latest results' : `Show all ${reports.length} results`, () => {
        this.showAllResults = !this.showAllResults;
        this.render(tasks, attempts, reports, settings, remoteTopics);
      }, { small: true })] : [])));
    if (!reports.length) results.append(el('p', { class: 'fz-empty', text: 'When you submit an attempt, its report appears here.' }));
    else {
      const body = el('tbody');
      for (const report of latest.shown) {
        const open = () => this.actions.report(report);
        const row = el('tr', { class: 'fz-row', on: { click: open, keydown: event => { if (['Enter', ' '].includes((event as KeyboardEvent).key)) { event.preventDefault(); open(); } } } },
          el('td', {}, el('strong', { text: report.title }), ' ',
            el('span', { class: 'fz-muted', text: `Attempt ${report.attempt}${report.submissions > 1 ? `, submission ${report.submission}` : ''}, ${dateLabel(report.submittedAt)}${report.score === null ? '' : `. Score ${report.score} / 100`}` })),
          el('td', { class: report.passed === report.total ? 'fz-pass' : 'fz-partial', text: `${report.passed} of ${report.total}` }),
          el('td', { class: 'fz-num', text: tokens(report.weighted) }));
        row.tabIndex = 0;
        row.setAttribute('aria-label', `Open the report for ${report.title}, attempt ${report.attempt}`);
        body.append(row);
      }
      results.append(el('div', { class: 'fz-table-wrap' }, el('table', { class: 'fz-results' },
        el('thead', {}, el('tr', {}, el('th', { text: 'Task' }), el('th', { text: 'Hidden checks' }), el('th', { class: 'fz-num', text: 'Tokens' }))), body)));
    }
    const more = el('section', { class: 'fz-home-more', aria: { label: 'More ways to practice' } },
      el('div', { class: 'fz-home-more-card' }, el('h2', { text: 'Bring your own task' }),
        el('p', { text: 'Open a task folder or ZIP from your computer.' }),
        el('div', { class: 'fz-actions' }, button('Open task folder…', () => this.actions.importTask(false), { icon: 'folder-opened' }),
          button('Open task ZIP…', () => this.actions.importTask(true), { icon: 'file-zip' }))),
      this.actions.joinLab ? el('div', { class: 'fz-home-more-card' }, el('h2', { text: 'Classroom lab' }),
        el('p', { text: 'Join a lab using the details from your instructor.' }),
        el('div', { class: 'fz-actions' }, button('Join a lab', () => this.actions.joinLab!()),
          button('Refresh lab results', () => { void this.service.refreshLabs().then(() => this.refresh()); }, { kind: 'link' }))) : null,
      !isModelConfigured(settings) ? el('div', { class: 'fz-home-more-card' }, el('h2', { text: 'Want an AI assistant?' }),
        el('p', { text: 'Connect a model to use the agent. You can still edit, run tests, and submit without one.' }),
        button('Connect a model', () => this.actions.connect())) : null);
    // After the first result the starter picks give way to the record: one square per task, filled in as tasks are solved.
    const record = homeRecord(tasks, reports);
    const recordSection = reports.length && record.total ? el('section', { class: 'fz-home-section fz-home-record', aria: { label: 'Your record' } },
      el('div', { class: 'fz-record-count' }, el('h2', { text: 'Your record' }),
        el('p', {}, el('strong', { text: String(record.solved) }), ` of ${record.total} tasks solved`),
        record.best ? el('p', { class: 'fz-home-section-description', text: record.best.tokens
          ? `Fewest tokens: ${tokens(record.best.tokens)} on ${record.best.title}.` : `${record.best.title} was solved without the agent.` }) : null),
      el('div', {}, el('div', { class: 'fz-record-map', role: 'img', aria: { label: recordSummary(record) } },
        ...record.cells.map(cell => el('span', { class: `fz-record-cell fz-record-${cell.state}`, title: recordCellLabel(cell) }))),
        el('ul', { class: 'fz-record-key', aria: { hidden: 'true' } },
          el('li', {}, el('span', { class: 'fz-record-cell fz-record-solved' }), 'Solved'),
          el('li', {}, el('span', { class: 'fz-record-cell fz-record-tried' }), 'Tried'),
          el('li', {}, el('span', { class: 'fz-record-cell fz-record-new' }), 'Not started')))) : null;
    const grid = el('div', { class: 'fz-home-grid' },
      el('div', { class: 'fz-home-main' }, ...(starters ? [starters] : []), ...main),
      el('aside', { class: 'fz-home-side', aria: { label: 'Your progress' } }, ...(recordSection ? [recordSection] : []), results, more));
    // Only shown when the window is too narrow for two columns. The count on each tab says there is something behind it.
    const tabs = el('div', { class: 'fz-home-tabs', role: 'group', aria: { label: 'Home sections' } });
    const showTab = () => { grid.dataset.tab = this.tab; for (const tab of tabs.querySelectorAll<HTMLButtonElement>('button')) tab.setAttribute('aria-pressed', String(tab.dataset.tab === this.tab)); };
    for (const [id, label, count] of [['tasks', 'Tasks', String(tasks.filter(task => !task.hosted).length)],
      ['progress', 'Your progress', reports.length ? `${reports.length} ${reports.length === 1 ? 'result' : 'results'}` : '']] as const) {
      const tab = el('button', { type: 'button', class: 'fz-home-tab' }, label, count ? el('span', { text: count }) : null);
      tab.dataset.tab = id; tab.addEventListener('click', () => { this.tab = id; showTab(); }); tabs.append(tab);
    }
    showTab();
    this.content.replaceChildren(intro, this.contestSlot, tabs, grid);
    void loadHosted();
  }
}
