import { Component, ItemView, MarkdownRenderer, Modal, Notice, Plugin, PluginSettingTab,
  SecretComponent, Setting, TFile, WorkspaceLeaf, requestUrl, type ViewStateResult } from 'obsidian';
import { z } from 'zod';
import { addTurn, answerMarkdown, answerQuestion, makeState, mastered, nextNode, passed,
  pendingTurn, readState, renderMap, setPlan, sourcesMarkdown, startLearning,
  turnMarkdown, validatePlan, writeNote, assessmentSchema, lessonSchema, explanationSchema,
  type State, type Turn } from './core';
import { apiError, DEFAULT_MODEL, parseResponse, requestBody, shuffleQuestions, type Action } from './tutor';

const VIEW = 'learning-path-tutor';
const settingsSchema = z.object({
  model: z.string().default(DEFAULT_MODEL), secretId: z.string().default('learning-path-openai'),
  webSearch: z.boolean().default(true),
});

export default class LearningPathPlugin extends Plugin {
  settings = settingsSchema.parse({});

  async onload() {
    this.settings = settingsSchema.parse((await this.loadData()) ?? {});
    this.registerView(VIEW, leaf => new TutorView(leaf, this));
    this.addRibbonIcon('route', 'Learning Path: learn from this note', () => { void this.openTutor(); });
    this.addCommand({ id: 'open-tutor', name: 'Learn from this note', callback: () => { void this.openTutor(); } });
    this.addSettingTab(new TutorSettings(this));
  }

  async openTutor() {
    const file = this.app.workspace.getActiveFile();
    if (!file || file.extension !== 'md') { new Notice('Open a Markdown note named after the topic you want to learn.'); return; }
    let leaf = this.app.workspace.getLeavesOfType(VIEW)[0];
    if (!leaf) {
      leaf = this.app.workspace.getRightLeaf(false) ?? undefined;
      if (!leaf) { new Notice('Could not open the sidebar.'); return; }
      await leaf.setViewState({ type: VIEW, active: true, state: { path: file.path } });
    }
    if (leaf.view instanceof TutorView) await leaf.view.useFile(file);
    await this.app.workspace.revealLeaf(leaf);
  }

  showSettings() {
    const modal = new Modal(this.app);
    modal.setTitle('Learning Path settings');
    this.renderSettings(modal.contentEl);
    modal.open();
  }

  renderSettings(container: HTMLElement) {
    container.empty();
    container.createEl('p', { text: 'The tutor uses the OpenAI API. Only the selected learning note is sent. API usage is billed to your API account.' });
    const secret = new Setting(container).setName('API key').setDesc('Choose or create a secret in Obsidian’s secret storage. The key is never written to the learning note.');
    new SecretComponent(this.app, secret.controlEl).setValue(this.settings.secretId).onChange(async value => {
      this.settings.secretId = value ?? '';
      await this.saveData(this.settings);
    });
    new Setting(container).setName('Model').setDesc('A Responses API model with structured output; web verification also requires web search.')
      .addText(text => text.setValue(this.settings.model).setPlaceholder(DEFAULT_MODEL).onChange(async value => {
        this.settings.model = value.trim() || DEFAULT_MODEL;
        await this.saveData(this.settings);
      }));
    new Setting(container).setName('Verify with web sources').setDesc('Consult sources for generated material and save their links in the note. Adds API search usage.')
      .addToggle(toggle => toggle.setValue(this.settings.webSearch).onChange(async value => {
        this.settings.webSearch = value;
        await this.saveData(this.settings);
      }));
  }
}

class TutorSettings extends PluginSettingTab {
  constructor(private tutor: LearningPathPlugin) { super(tutor.app, tutor); }
  display() { this.tutor.renderSettings(this.containerEl); }
}

export class TutorView extends ItemView {
  private file: TFile | null = null;
  private state: State | null = null;
  private note = '';
  private busy = false;
  private error = '';
  private operation = 0;
  private renderNumber = 0;
  private rendered = new Component();
  private questionDraft = '';

  constructor(leaf: WorkspaceLeaf, private plugin: LearningPathPlugin) {
    super(leaf);
    this.addChild(this.rendered);
    this.registerEvent(this.app.vault.on('modify', file => {
      if (file === this.file && !this.busy) void this.reload();
    }));
    this.registerEvent(this.app.vault.on('delete', file => {
      if (file === this.file) { this.operation++; this.file = null; this.state = null; this.busy = false; void this.render(); }
    }));
    this.registerEvent(this.app.vault.on('rename', file => {
      if (file === this.file) {
        this.app.workspace.requestSaveLayout();
        void this.render();
      }
    }));
  }

  getViewType() { return VIEW; }
  getDisplayText() { return 'Learning Path'; }
  getIcon() { return 'route'; }
  getState() { return { path: this.file?.path }; }
  async setState(state: unknown, result: ViewStateResult) {
    const path = z.object({ path: z.string().optional() }).safeParse(state);
    const file = path.success && path.data.path ? this.app.vault.getAbstractFileByPath(path.data.path) : null;
    if (file instanceof TFile && file.extension === 'md') await this.useFile(file);
    await super.setState(state, result);
  }
  async onOpen() { await this.render(); }
  async onClose() { this.operation++; this.renderNumber++; }

  async useFile(file: TFile) {
    if (this.busy) { new Notice('Finish or cancel the current step before switching learning notes.'); return; }
    this.operation++;
    this.file = file;
    this.questionDraft = '';
    await this.reload(true);
    this.app.workspace.requestSaveLayout();
  }

  private async reload(force = false) {
    const file = this.file;
    const token = ++this.operation;
    const previousError = this.error;
    this.error = '';
    try {
      const note = file ? await this.app.vault.read(file) : '';
      if (token !== this.operation || file !== this.file) return;
      const previousNote = this.note;
      this.note = note;
      const state = note ? readState(note) : null;
      const unchanged = previousNote === note || (state !== null && JSON.stringify(state) === JSON.stringify(this.state));
      this.state = state;
      if (!force && unchanged && !previousError && this.contentEl.childElementCount) return;
    } catch (error) {
      if (token !== this.operation) return;
      this.state = null;
      this.error = this.message(error);
    }
    await this.render();
  }

  private message(error: unknown): string {
    if (error instanceof z.ZodError) return 'The tutor or saved note has an invalid format. Nothing was overwritten. Reload the note or retry the step.';
    return error instanceof Error ? error.message : 'Something went wrong. Your saved note is unchanged.';
  }

  private button(parent: HTMLElement, label: string, action: () => void, primary = false) {
    const button = parent.createEl('button', { text: label, cls: primary ? 'mod-cta lp-primary' : '' });
    button.disabled = this.busy;
    button.addEventListener('click', action);
    return button;
  }

  private async markdown(parent: HTMLElement, text: string) {
    const content = parent.createDiv({ cls: 'markdown-rendered lp-prose' });
    await MarkdownRenderer.render(this.app, text, content, this.file?.path ?? '', this.rendered);
  }

  private async render() {
    const version = ++this.renderNumber;
    this.rendered.unload();
    this.rendered.load();
    const root = this.contentEl;
    root.empty();
    root.addClass('learning-path');
    const header = root.createDiv({ cls: 'lp-header' });
    header.createDiv({ cls: 'lp-eyebrow', text: 'LEARNING PATH' });
    const tools = header.createDiv({ cls: 'lp-tools' });
    this.button(tools, 'Settings', () => this.plugin.showSettings());
    this.button(tools, 'Reload', () => { void this.reload(true); });
    if (!this.file) {
      root.createEl('h2', { text: 'Begin with a question.' });
      root.createEl('p', { text: 'Name a note after your topic, then run “Learning Path: Learn from this note”. The note can be empty.' });
      return;
    }
    const noteLink = root.createEl('button', { cls: 'lp-note-link', text: this.file.basename, title: this.file.path });
    noteLink.addEventListener('click', () => { if (this.file) void this.app.workspace.openLinkText(this.file.path, '', false); });
    const state = this.state;
    root.createEl('h2', { cls: 'lp-title', text: state?.topic ?? this.file.basename });
    const steps = root.createEl('ol', { cls: 'lp-steps', attr: { 'aria-label': 'Learning stages' } });
    ['Assess', 'Map', 'Learn'].forEach((text, i) => {
      const active = i === (!state || state.stage === 'assessment' ? 0 : state.stage === 'plan' ? 1 : 2);
      steps.createEl('li', { text: `0${i + 1} ${text}`, cls: active ? 'is-current' : '',
        attr: active ? { 'aria-current': 'step' } : {} });
    });
    if (this.error) {
      root.createEl('p', { cls: 'lp-error', text: this.error, attr: { role: 'alert' } });
      if (!state && this.note.includes('learning-path:')) return;
    }
    if (this.busy) {
      const status = root.createDiv({ cls: 'lp-working', attr: { role: 'status', 'aria-live': 'polite' } });
      status.createEl('p', { text: 'Preparing your next step…' });
      status.createEl('p', { cls: 'lp-muted', text: this.plugin.settings.webSearch ? 'Checking sources and shaping the material around your progress.' : 'Building on your saved learning record.' });
      const cancel = status.createEl('button', { text: 'Cancel' });
      cancel.addEventListener('click', () => { this.operation++; this.busy = false; void this.render(); });
      return;
    }
    if (!state) {
      root.createEl('p', { cls: 'lp-intro', text: 'Start with a few questions about what you already know. Then we’ll build a path from the foundations to your goal.' });
      const callout = root.createDiv({ cls: 'lp-callout' });
      callout.createEl('strong', { text: 'One note holds the whole journey.' });
      callout.createEl('p', { text: 'Lessons, answers, sources, and progress will grow here as you learn.' });
      this.button(root, 'Assess my starting point', () => { void this.generate('assessment'); }, true);
      root.createEl('p', { cls: 'lp-muted', text: '3–5 questions · No time limit · “Not sure” is a useful answer' });
      return;
    }
    if (state.plan) {
      const done = mastered(state);
      const progress = root.createDiv({ cls: 'lp-progress' });
      progress.createEl('progress', { attr: { max: state.plan.nodes.length, value: done.size,
        'aria-label': `${done.size} of ${state.plan.nodes.length} concepts checked` } });
      progress.createEl('span', { text: `${done.size} / ${state.plan.nodes.length} concepts checked` });
      if (state.stage !== 'plan') {
        const details = root.createEl('details', { cls: 'lp-path' });
        details.createEl('summary', { text: 'Your learning path' });
        const list = details.createEl('ol');
        const next = nextNode(state);
        for (const node of state.plan.nodes) {
          const status = done.has(node.id) ? 'Checked' : next?.id === node.id ? 'Up next' : 'Locked';
          const item = list.createEl('li', { cls: done.has(node.id) ? 'is-done' : '' });
          item.createEl('strong', { text: node.title });
          item.createEl('span', { text: status, cls: 'lp-node-status' });
          item.createEl('p', { text: node.goal });
        }
      }
    }
    if (state.stage === 'plan') {
      await this.markdown(root, renderMap(state));
      if (version !== this.renderNumber) return;
      root.createEl('p', { cls: 'lp-muted', text: 'Each step unlocks after a concept check and a recall check. Take as much time as you need.' });
      this.button(root, 'Begin the first lesson', () => { void (async () => {
        await this.saveTransition(startLearning(state), '### Path started\n\nProceeding through the prerequisites, one concept at a time.');
        if (this.state?.stage === 'learning') await this.generate('lesson');
      })(); }, true);
      return;
    }
    const pending = pendingTurn(state);
    const relevant = state.stage === 'assessment' ? state.turns : state.turns.filter(t => t.type !== 'assessment');
    const latest = relevant.at(-1);
    if (latest) {
      const lesson = root.createDiv({ cls: 'lp-lesson' });
      await this.markdown(lesson, turnMarkdown(latest, state));
      if (version !== this.renderNumber) return;
    }
    const check = pending ?? relevant.filter(t => t.questions.length).at(-1);
    if (check?.answers.length) {
      const answer = check.answers.at(-1)!;
      const correct = answer.selected === answer.question.correctIndex;
      const feedback = root.createDiv({ cls: `lp-feedback ${correct ? 'is-correct' : 'is-revisit'}`, attr: { role: 'status' } });
      feedback.createEl('strong', { text: correct ? 'That’s right.' : 'Let’s strengthen this.' });
      if (!correct) await this.markdown(feedback, `**Correct answer:** ${answer.question.options[answer.question.correctIndex]}`);
      await this.markdown(feedback, answer.question.explanation);
      if (version !== this.renderNumber) return;
    }
    if (pending) {
      const q = pending.questions[pending.answers.length]!;
      const form = root.createEl('form', { cls: 'lp-quiz' });
      const group = form.createEl('fieldset');
      group.createEl('legend', { text: `${q.kind === 'concept' ? 'Concept' : 'Recall'} check · ${pending.answers.length + 1} of ${pending.questions.length}` });
      await this.markdown(group, q.prompt);
      if (version !== this.renderNumber) return;
      let selected: number | null = null;
      for (const [i, option] of q.options.entries()) {
        const label = group.createEl('label', { cls: 'lp-option' });
        const radio = label.createEl('input', { type: 'radio', attr: { name: `answer-${pending.id}`, value: i } });
        const content = label.createDiv();
        await this.markdown(content, option);
        if (version !== this.renderNumber) return;
        radio.addEventListener('change', () => { selected = i; submit.disabled = false; });
      }
      const submit = form.createEl('button', { text: 'Check answer', type: 'submit', cls: 'mod-cta lp-primary' });
      submit.disabled = true;
      form.addEventListener('submit', event => { event.preventDefault(); if (selected !== null) void this.answer(pending.id, selected); });
      const unsure = form.createEl('button', { text: 'Not sure yet', type: 'button', cls: 'lp-unsure' });
      unsure.addEventListener('click', () => { void this.answer(pending.id, null); });
      return;
    }
    if (state.stage === 'assessment') {
      this.button(root, 'Build my learning path', () => { void this.generate('plan'); }, true);
    } else if (state.stage === 'complete') {
      const complete = root.createDiv({ cls: 'lp-callout' });
      complete.createEl('h3', { text: 'You’ve worked through the path.' });
      complete.createEl('p', { text: 'Both checks are complete for every concept. Your note now holds the full learning record. Return to the examples later to practise recall.' });
      this.renderQuestionBox(root);
    } else {
      const node = nextNode(state);
      const previous = state.turns.filter(t => t.type === 'lesson' && t.nodeId === node?.id).at(-1);
      if (node) this.button(root, previous && !passed(previous) ? 'Try a new example & check again' : `Continue: ${node.title}`,
        () => { void this.generate('lesson'); }, true);
      this.renderQuestionBox(root);
    }
    root.createEl('p', { cls: 'lp-saved', text: 'Saved in your note. You can stop here and resume whenever you like.' });
  }

  private renderQuestionBox(root: HTMLElement) {
    const form = root.createEl('form', { cls: 'lp-question-box' });
    const id = `lp-question-${this.renderNumber}`;
    form.createEl('label', { text: 'Something not clicking?', attr: { for: id } });
    const input = form.createEl('textarea', { placeholder: 'Ask for another example or a smaller step…',
      attr: { id, rows: 3, maxlength: 4000 } });
    input.value = this.questionDraft;
    input.addEventListener('input', () => { this.questionDraft = input.value; });
    form.createEl('button', { text: 'Ask the tutor', type: 'submit' });
    form.addEventListener('submit', event => { event.preventDefault(); if (input.value.trim()) void this.generate('explanation', input.value.trim()); });
  }

  private async saveTransition(next: State, entry: string) {
    if (!this.file || this.busy) return;
    this.busy = true;
    this.error = '';
    const file = this.file, expected = this.state;
    const token = ++this.operation;
    try {
      const note = await this.app.vault.process(file, current => writeNote(current, expected, next, entry));
      if (token !== this.operation) return;
      this.note = note;
      this.state = next;
    } catch (error) { if (token === this.operation) this.error = this.message(error); }
    finally { if (token === this.operation) { this.busy = false; await this.render(); } }
  }

  private async answer(turnId: string, selected: number | null) {
    if (!this.state || this.busy) return;
    try {
      const next = answerQuestion(this.state, turnId, selected);
      const turn = next.turns.find(t => t.id === turnId)!;
      await this.saveTransition(next, answerMarkdown(turn));
    } catch (error) { this.error = this.message(error); await this.render(); }
  }

  private async generate(action: Action, question = '') {
    if (!this.file || this.busy) return;
    const key = this.app.secretStorage.getSecret(this.plugin.settings.secretId);
    if (!key) { this.plugin.showSettings(); new Notice('Add your OpenAI API key, then start the tutor.'); return; }
    const file = this.file, expected = this.state, note = this.note;
    const { model, webSearch } = this.plugin.settings;
    const token = ++this.operation;
    this.busy = true;
    this.error = '';
    await this.render();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const state = expected ?? makeState(file.basename);
      const body = requestBody(action, state, note, model, webSearch, question);
      const response = await Promise.race([
        requestUrl({ url: 'https://api.openai.com/v1/responses', method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), throw: false }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('The request timed out. Your progress is saved; try again.')), 120000); }),
      ]);
      if (token !== this.operation || file !== this.file) return;
      if (response.status < 200 || response.status >= 300) throw new Error(apiError(response.status));
      const result = parseResponse(response.json, action, webSearch);
      let next: State, entry: string;
      if (action === 'plan') {
        const plan = validatePlan(result.data);
        next = setPlan(state, plan);
        entry = `### Your starting point and route\n\n${plan.summary}${sourcesMarkdown(result.sources)}`;
      } else {
        const assessment = action === 'assessment' ? assessmentSchema.parse(result.data) : null;
        const lesson = action === 'lesson' ? lessonSchema.parse(result.data) : null;
        const turn: Turn = { id: crypto.randomUUID(), type: action, nodeId: action === 'lesson' ? nextNode(state)!.id : null,
          markdown: assessment?.introduction ?? lesson?.markdown ?? explanationSchema.parse(result.data).markdown,
          questions: shuffleQuestions(assessment?.questions ?? lesson?.questions ?? []), answers: [],
          sources: result.sources, request: question, at: new Date().toISOString() };
        next = addTurn(state, turn);
        entry = turnMarkdown(turn, next);
      }
      const saved = await this.app.vault.process(file, current => {
        if (token !== this.operation) return current;
        return writeNote(current, expected, next, entry);
      });
      if (token !== this.operation) return;
      this.note = saved;
      this.state = next;
      if (action === 'explanation') this.questionDraft = '';
    } catch (error) { if (token === this.operation) this.error = this.message(error); }
    finally {
      clearTimeout(timer);
      if (token === this.operation) { this.busy = false; await this.render(); }
    }
  }
}
