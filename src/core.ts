import { z } from 'zod';

const prose = z.string().trim().min(1).max(24000).refine(text => !text.includes('learning-path:'), 'Reserved note markers are not allowed in generated text.');
export const questionSchema = z.object({
  prompt: prose,
  kind: z.enum(['concept', 'recall']),
  options: z.array(prose).length(4),
  correctIndex: z.number().int().min(0).max(3),
  explanation: prose,
}).refine(q => new Set(q.options).size === 4, 'Quiz options must be distinct.');
export const assessmentSchema = z.object({
  introduction: prose,
  questions: z.array(questionSchema).min(3).max(5),
});
export const nodeSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  title: z.string().trim().min(1).max(160),
  goal: prose,
  prerequisites: z.array(z.string()).max(12),
});
export const planSchema = z.object({
  summary: prose,
  nodes: z.array(nodeSchema).min(2).max(12),
});
const savedPlanSchema = planSchema.extend({ nodes: z.array(nodeSchema).min(2) });
export const advancedPlanSchema = planSchema.extend({ nodes: z.array(nodeSchema).min(1).max(12) });
export const directionsSchema = z.object({
  summary: prose,
  branches: z.array(z.object({
    id: nodeSchema.shape.id, title: nodeSchema.shape.title, description: prose,
  })).min(1).max(4),
}).refine(value => new Set(value.branches.map(b => b.id)).size === value.branches.length,
  'Learning directions must have distinct IDs.');
export const lessonSchema = z.object({
  markdown: prose,
  questions: z.array(questionSchema).length(2),
}).refine(lesson => new Set(lesson.questions.map(q => q.kind)).size === 2,
  'Each lesson needs one concept check and one recall check.');
export const explanationSchema = z.object({ markdown: prose });
export const sourceSchema = z.object({ title: prose, url: z.url().refine(url => /^https?:\/\//.test(url)) });
const answerSchema = z.object({
  question: questionSchema, selected: z.number().int().min(0).max(3).nullable(),
  at: z.iso.datetime(),
});
const turnSchema = z.object({
  id: z.string().min(1), type: z.enum(['assessment', 'lesson', 'explanation']),
  nodeId: z.string().nullable(), markdown: prose,
  questions: z.array(questionSchema).max(5), answers: z.array(answerSchema).max(5),
  sources: z.array(sourceSchema), request: z.string(), at: z.iso.datetime(),
});
export const stateSchema = z.object({
  version: z.literal(1), revision: z.number().int().nonnegative(),
  topic: z.string().trim().min(1).max(500),
  stage: z.enum(['assessment', 'plan', 'learning', 'complete']),
  plan: savedPlanSchema.nullable(), turns: z.array(turnSchema),
  continuation: directionsSchema.safeExtend({
    selectedId: z.string().nullable(), sources: z.array(sourceSchema),
  }).nullable().default(null),
});
export type Question = z.infer<typeof questionSchema>;
export type Plan = z.infer<typeof planSchema>;
export type Lesson = z.infer<typeof lessonSchema>;
export type State = z.infer<typeof stateSchema>;
export type Turn = State['turns'][number];
export type Source = z.infer<typeof sourceSchema>;

export function validatePlan(value: unknown): Plan {
  const plan = savedPlanSchema.parse(value);
  const seen = new Set<string>();
  for (const node of plan.nodes) {
    if (seen.has(node.id) || node.prerequisites.some(id => !seen.has(id)) ||
      new Set(node.prerequisites).size !== node.prerequisites.length) {
      throw new Error('The learning path has duplicate, missing, or out-of-order prerequisites. Try again.');
    }
    seen.add(node.id);
  }
  return plan;
}

export function makeState(topic: string): State {
  return stateSchema.parse({ version: 1, revision: 0, topic, stage: 'assessment', plan: null, turns: [] });
}

export function passed(turn: Turn): boolean {
  return turn.type === 'lesson' && turn.questions.length === 2 && turn.answers.length === 2 &&
    turn.answers.every(answer => answer.selected === answer.question.correctIndex);
}

export function mastered(state: State): Set<string> {
  const done = new Set<string>();
  for (const node of state.plan?.nodes ?? []) {
    const latest = state.turns.filter(t => t.type === 'lesson' && t.nodeId === node.id).at(-1);
    if (latest && passed(latest) && node.prerequisites.every(id => done.has(id))) done.add(node.id);
  }
  return done;
}

export function nextNode(state: State) {
  const done = mastered(state);
  return state.plan?.nodes.find(n => !done.has(n.id) && n.prerequisites.every(id => done.has(id)));
}

export function pendingTurn(state: State): Turn | undefined {
  return state.turns.find(t => t.answers.length < t.questions.length);
}

export function answerQuestion(state: State, turnId: string, selected: number | null): State {
  const next = structuredClone(state);
  const turn = pendingTurn(next);
  if (!turn || turn.id !== turnId) throw new Error('This question has already been answered. Reload the note.');
  const question = turn.questions[turn.answers.length]!;
  if (selected !== null && (!Number.isInteger(selected) || selected < 0 || selected > 3)) {
    throw new Error('Choose one of the four answers.');
  }
  turn.answers.push({ question, selected, at: new Date().toISOString() });
  if (turn.type === 'lesson' && next.plan && mastered(next).size === next.plan.nodes.length) next.stage = 'complete';
  next.revision++;
  return next;
}

export function addTurn(state: State, turn: Turn): State {
  const next = structuredClone(state);
  if (pendingTurn(next)) throw new Error('Finish the current check before starting another step.');
  if (turn.type === 'assessment' && (state.stage !== 'assessment' || state.turns.length)) {
    throw new Error('The starting assessment is already saved.');
  }
  if (turn.type === 'lesson' && (state.stage !== 'learning' || nextNode(state)?.id !== turn.nodeId)) {
    throw new Error('Complete the prerequisites before opening this lesson.');
  }
  if (turn.type === 'explanation' && state.stage !== 'learning' && state.stage !== 'complete') {
    throw new Error('Create your learning path first.');
  }
  const earlier = new Set(state.turns.flatMap(t => t.questions.map(q => q.prompt.trim().toLowerCase())));
  for (const question of turn.questions) {
    const prompt = question.prompt.trim().toLowerCase();
    if (earlier.has(prompt)) throw new Error('The tutor repeated an earlier question. Try again for a fresh check.');
    earlier.add(prompt);
  }
  next.turns.push(turn);
  next.revision++;
  return validateState(next);
}

export function setPlan(state: State, plan: Plan): State {
  if (state.stage !== 'assessment' || !state.turns.length || pendingTurn(state)) {
    throw new Error('Complete your starting assessment first.');
  }
  return validateState({ ...state, plan: validatePlan(planSchema.parse(plan)), stage: 'plan', revision: state.revision + 1 });
}

export function setDirections(state: State, value: unknown, sources: Source[]): State {
  if (state.stage !== 'complete' || state.continuation) throw new Error('Complete the current path before exploring another direction.');
  const directions = directionsSchema.parse(value);
  return validateState({ ...state, revision: state.revision + 1, continuation: { ...directions, sources,
    selectedId: directions.branches.length === 1 ? directions.branches[0]!.id : null } });
}

export function chooseDirection(state: State, id: string): State {
  if (state.stage !== 'complete' || !state.continuation?.branches.some(b => b.id === id)) {
    throw new Error('Choose one of the suggested learning directions first.');
  }
  return validateState({ ...state, revision: state.revision + 1,
    continuation: { ...state.continuation, selectedId: id } });
}

export function extendPlan(state: State, value: unknown): State {
  if (state.stage !== 'complete' || !state.plan || !state.continuation?.selectedId) {
    throw new Error('Complete the current path and choose a direction before building an advanced path.');
  }
  const addition = advancedPlanSchema.parse(value);
  const plan = validatePlan({ summary: addition.summary, nodes: [...state.plan.nodes, ...addition.nodes] });
  const connected = new Set(mastered(state));
  for (const node of addition.nodes) {
    if (!node.prerequisites.some(id => connected.has(id))) {
      throw new Error('Advanced concepts must build on the completed path. Try again.');
    }
    connected.add(node.id);
  }
  return validateState({ ...state, plan, stage: 'plan', continuation: null, revision: state.revision + 1 });
}

export function startLearning(state: State): State {
  if (state.stage !== 'plan' || !state.plan) throw new Error('Create your learning path first.');
  return { ...state, stage: 'learning', revision: state.revision + 1 };
}

export function validateState(value: unknown): State {
  const state = stateSchema.parse(value);
  if (state.plan) validatePlan(state.plan);
  if ((state.stage === 'assessment') !== (state.plan === null)) throw new Error('The saved learning stage is inconsistent.');
  const ids = new Set<string>();
  state.turns.forEach((turn, index) => {
    if (ids.has(turn.id)) throw new Error('The note contains a duplicate learning step.');
    ids.add(turn.id);
    if (turn.type === 'assessment') {
      if (index !== 0 || turn.nodeId !== null || turn.questions.length < 3) throw new Error('Invalid saved assessment.');
    } else if (turn.type === 'lesson') {
      if (!state.plan?.nodes.some(node => node.id === turn.nodeId)) throw new Error('A lesson refers to a missing concept.');
      lessonSchema.parse({ markdown: turn.markdown, questions: turn.questions });
      const prior = { ...state, turns: state.turns.slice(0, index) };
      if (nextNode(prior)?.id !== turn.nodeId) throw new Error('A lesson has unfinished prerequisites.');
    } else if (turn.questions.length) throw new Error('Explanations cannot change assessment progress.');
    if (turn.answers.length > turn.questions.length || turn.answers.some((a, i) =>
      JSON.stringify(a.question) !== JSON.stringify(turn.questions[i]))) throw new Error('Saved answers do not match their questions.');
    if (turn.answers.length < turn.questions.length && index !== state.turns.length - 1) {
      throw new Error('The note has an unfinished check before a later step.');
    }
  });
  if (state.plan && (!state.turns.length || state.turns[0]?.type !== 'assessment' ||
    state.turns[0].answers.length !== state.turns[0].questions.length)) throw new Error('The starting assessment is incomplete.');
  if (state.stage === 'complete' && mastered(state).size !== state.plan?.nodes.length) throw new Error('The path is not yet complete.');
  if (state.continuation && (state.stage !== 'complete' ||
    (state.continuation.selectedId !== null && !state.continuation.branches.some(b => b.id === state.continuation!.selectedId)))) {
    throw new Error('The saved learning direction is inconsistent.');
  }
  return state;
}

const START = '<!-- learning-path:state';
const END = 'learning-path:state -->';
const MAP_START = '<!-- learning-path:map -->';
const MAP_END = '<!-- /learning-path:map -->';

function block(note: string, start: string, end: string): { start: number; end: number; content: string } | null {
  const a = note.indexOf(start), b = note.indexOf(end);
  if (a < 0 && b < 0) return null;
  if (a < 0 || b < a + start.length || note.indexOf(start, a + start.length) !== -1 ||
    note.indexOf(end, b + end.length) !== -1) throw new Error('The learning markers are damaged or duplicated. Restore the note from file history; nothing was overwritten.');
  return { start: a, end: b + end.length, content: note.slice(a + start.length, b).trim() };
}

export function readState(note: string): State | null {
  const saved = block(note, START, END);
  if (!saved) {
    if (note.includes('learning-path:')) throw new Error('The learning record is incomplete. Restore its saved state from file history.');
    return null;
  }
  if (!block(note, MAP_START, MAP_END)) throw new Error('The learning path summary is missing. Restore it from file history.');
  try { return validateState(JSON.parse(saved.content)); }
  catch (error) { throw new Error(`Cannot resume this learning record: ${error instanceof Error ? error.message : 'invalid state'}`); }
}

export function noteContext(note: string): string {
  const saved = block(note, START, END);
  return saved ? note.slice(0, saved.start) + note.slice(saved.end) : note;
}

export function renderMap(state: State): string {
  if (!state.plan) return '## Learning path\n\nAssessing your starting point. Your answers will shape the path.';
  const done = mastered(state);
  const clean = (text: string) => text.replace(/["<>\[\]`&\r\n]/g, ' ');
  const lines = state.plan.nodes.map((node, i) => `  n${i}["${clean(node.title)}"]`);
  state.plan.nodes.forEach((node, i) => node.prerequisites.forEach(id =>
    lines.push(`  n${state.plan!.nodes.findIndex(n => n.id === id)} --> n${i}`)));
  state.plan.nodes.forEach((node, i) => { if (done.has(node.id)) lines.push(`  class n${i} complete`); });
  lines.push('  classDef complete fill:#d5ede2,stroke:#39775c,color:#153d2b');
  return `## Learning path\n\n${state.plan.summary}\n\n${done.size} of ${state.plan.nodes.length} concepts checked.\n\n` +
    '```mermaid\nflowchart TD\n' + lines.join('\n') + '\n```\n\n' +
    state.plan.nodes.map(node => `- [${done.has(node.id) ? 'x' : ' '}] **${node.title}** — ${node.goal}`).join('\n');
}

export function sourcesMarkdown(sources: Source[]): string {
  return sources.length ? '\n\nSources consulted:\n\n' + sources.map(s =>
    `- [${s.title.replace(/[\[\]\\\r\n]/g, ' ')}](<${s.url.replace(/[<>\s]/g, c => encodeURIComponent(c))}>)`).join('\n') : '';
}

export function turnMarkdown(turn: Turn, state: State): string {
  const title = turn.type === 'assessment' ? 'Starting assessment' : turn.type === 'explanation' ? 'A closer look' :
    state.plan?.nodes.find(n => n.id === turn.nodeId)?.title ?? 'Lesson';
  return `### ${title}\n\n${turn.request ? `Your question: ${turn.request}\n\n` : ''}${turn.markdown}${sourcesMarkdown(turn.sources)}`;
}

export function answerMarkdown(turn: Turn): string {
  const answer = turn.answers.at(-1)!;
  const q = answer.question;
  const choice = answer.selected === null ? 'Not sure yet' : `${String.fromCharCode(65 + answer.selected)}. ${q.options[answer.selected]}`;
  return `#### ${q.kind === 'concept' ? 'Concept check' : 'Recall check'}\n\n${q.prompt}\n\n` +
    q.options.map((text, i) => `${String.fromCharCode(65 + i)}. ${text}`).join('\n\n') +
    `\n\n**Your answer:** ${choice}\n\n**Result:** ${answer.selected === q.correctIndex ? 'Correct' : 'Revisit'}\n\n` +
    `**Correct answer:** ${String.fromCharCode(65 + q.correctIndex)}. ${q.options[q.correctIndex]}\n\n${q.explanation}`;
}

export function writeNote(note: string, expected: State | null, next: State, entry: string): string {
  const current = readState(note);
  if (JSON.stringify(current) !== JSON.stringify(expected)) throw new Error('This note changed in another session. Reload it before continuing; your existing work is safe.');
  validateState(next);
  if (entry.includes('learning-path:')) throw new Error('The generated text contains reserved note markers. Try again.');
  const saved = block(note, START, END);
  let result = saved ? note.slice(0, saved.start) + note.slice(saved.end) : note;
  const map = block(result, MAP_START, MAP_END);
  const rendered = `${MAP_START}\n${renderMap(next)}\n${MAP_END}`;
  result = map ? result.slice(0, map.start) + rendered + result.slice(map.end) : result.trimEnd() + '\n\n' + rendered;
  if (entry) result = result.trimEnd() + '\n\n' + entry;
  // Escape markup delimiters so generated prose cannot terminate the hidden JSON comment.
  const json = JSON.stringify(next).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  return result.trimEnd() + `\n\n${START}\n${json}\n${END}\n`;
}
