import test from 'node:test';
import assert from 'node:assert/strict';
import { addTurn, answerQuestion, answerMarkdown, makeState, mastered, nextNode, pendingTurn,
  readState, renderMap, setPlan, startLearning, turnMarkdown, validatePlan,
  validateState, writeNote, type Question, type State, type Turn } from '../src/core';
import { parseResponse, requestBody, shuffleQuestions } from '../src/tutor';

const q = (prompt: string, kind: 'concept' | 'recall' = 'concept'): Question => ({
  prompt, kind, options: ['First', 'Second', 'Third', 'Fourth'], correctIndex: 1,
  explanation: 'The second claim follows from the definition; the others do not.',
});
const turn = (id: string, type: Turn['type'], nodeId: string | null, questions: Question[]): Turn => ({
  id, type, nodeId, questions, markdown: 'A practical problem and its explanation.', answers: [], sources: [], request: '', at: new Date().toISOString(),
});
const plan = { summary: 'Understand objects before transforming them.', nodes: [
  { id: 'objects', title: 'Object shapes', goal: 'Recognise required properties.', prerequisites: [] },
  { id: 'partial', title: 'Partial<T>', goal: 'Make properties optional.', prerequisites: ['objects'] },
] };

function assessed() {
  let state = addTurn(makeState('TypeScript utility types'), turn('assessment', 'assessment', null,
    [q('Starting concept'), q('Starting syntax', 'recall'), q('Harder concept')]));
  for (const answer of [1, null, 0]) state = answerQuestion(state, 'assessment', answer);
  return state;
}

function lesson(state: State, id: string, nodeId: string) {
  return addTurn(state, turn(id, 'lesson', nodeId, [q(`${id} concept`), q(`${id} recall`, 'recall')]));
}

test('a complete learning journey survives every save, retry, and restart', () => {
  let note = '---\ntags: [learning]\n---\n# TypeScript utility types\n\nMy own note.\n';
  let saved: State | null = null;
  const save = (next: State, entry = '') => {
    note = writeNote(note, saved, next, entry);
    saved = readState(note);
    assert.deepEqual(saved, next);
    assert.ok(note.includes('My own note.'));
    return saved!;
  };
  let state = save(assessed());
  state = save(setPlan(state, plan));
  assert.equal(state.stage, 'plan');
  assert.equal(mastered(state).size, 0, 'starting assessment alone cannot mark concepts mastered');
  state = save(startLearning(state));
  assert.throws(() => lesson(state, 'too-early', 'partial'), /prerequisites/);
  state = save(lesson(state, 'first', 'objects'));
  assert.throws(() => lesson(state, 'duplicate', 'objects'), /Finish/);
  state = save(answerQuestion(state, 'first', 1));
  assert.equal(pendingTurn(state)?.answers.length, 1, 'resume at the second question');
  state = save(answerQuestion(state, 'first', null));
  assert.equal(mastered(state).size, 0, 'one correct answer does not pass a lesson');
  assert.equal(nextNode(state)?.id, 'objects');
  assert.throws(() => answerQuestion(state, 'first', 1), /already/);
  assert.throws(() => lesson(state, 'too-early-again', 'partial'), /prerequisites/);
  state = save(lesson(state, 'retry', 'objects'));
  state = save(answerQuestion(state, 'retry', 1));
  state = save(answerQuestion(state, 'retry', 1));
  assert.deepEqual([...mastered(state)], ['objects']);
  assert.equal(nextNode(state)?.id, 'partial');
  state = save(lesson(state, 'advanced', 'partial'));
  state = save(answerQuestion(state, 'advanced', 1));
  state = save(answerQuestion(state, 'advanced', 1));
  assert.equal(state.stage, 'complete');
  assert.equal(mastered(state).size, 2);
  assert.equal(pendingTurn(state), undefined);
  assert.equal(nextNode(state), undefined);
  assert.match(note, /- \[x\] \*\*Object shapes/);
  assert.ok(renderMap(state).includes('n1["Partial T "]'), 'Mermaid labels escape angle brackets');
  const explanation = turn('follow-up', 'explanation', null, []);
  explanation.request = 'Can you show another example?';
  state = save(addTurn(state, explanation), turnMarkdown(explanation, state));
  assert.equal(state.stage, 'complete');
  assert.equal(state.turns.length, 5, 'all failed attempts and follow-ups persist');
});

test('saving preserves handwritten changes and rejects competing state changes', () => {
  const state = assessed();
  const initial = '# My topic\n\nHandwritten text.';
  const note = writeNote(initial, null, state, '### An assessment\n\nSaved text.');
  const changed = note.replace('Handwritten text.', 'Handwritten text. Added while the API was busy.') + '\nA late addition.';
  const next = setPlan(state, plan);
  const saved = writeNote(changed, state, next, '### Route\n\nReady.');
  assert.match(saved, /Added while the API was busy/);
  assert.match(saved, /A late addition/);
  assert.match(saved, /Saved text/);
  assert.throws(() => writeNote(saved, state, next, 'stale result'), /another session/);
  assert.throws(() => writeNote(note, null, state, 'duplicate start'), /another session/);
  assert.throws(() => writeNote(note, state, next, '<!-- learning-path:state'), /reserved/);
  assert.equal((saved.match(/<!-- learning-path:state/g) ?? []).length, 1);
});

test('damaged notes and invalid graphs fail without overwriting the original', () => {
  assert.equal(readState('# A fresh topic'), null);
  const good = writeNote('# Topic', null, assessed(), '');
  for (const bad of [good + good, good.replace('learning-path:state -->', ''),
    good.replace('"version":1', '"version":999'), good.replace('<!-- /learning-path:map -->', ''),
    good.replace(/<!-- learning-path:state[\s\S]*?learning-path:state -->/, '')]) {
    assert.throws(() => readState(bad));
  }
  for (const nodes of [
    [plan.nodes[0], plan.nodes[0]],
    [plan.nodes[1], plan.nodes[0]],
    [{ ...plan.nodes[0], prerequisites: ['objects'] }, plan.nodes[1]],
    [plan.nodes[0], { ...plan.nodes[1], prerequisites: ['missing'] }],
    [plan.nodes[0], { ...plan.nodes[1], prerequisites: ['objects', 'objects'] }],
  ]) assert.throws(() => validatePlan({ ...plan, nodes }));
  assert.throws(() => validateState({ ...assessed(), stage: 'complete', plan }), /not yet complete/);
  const forged: State = JSON.parse(JSON.stringify(assessed()));
  forged.turns[0]!.answers[0]!.question.correctIndex = 2;
  assert.throws(() => validateState(forged), /do not match/);
});

test('empty notes, embedded markup, and answer records are handled predictably', () => {
  const state = assessed();
  state.turns[0]!.markdown = 'A comparison: a < b. A delimiter: --> and ```json.';
  const saved = writeNote('', null, state, '');
  assert.deepEqual(readState(saved), state);
  assert.equal(readState(saved)?.topic, 'TypeScript utility types');
  assert.ok(!saved.includes('# TypeScript utility types'), 'no repeated topic heading is added to the body');
  assert.equal((saved.match(/learning-path:state -->/g) ?? []).length, 1);
  assert.match(answerMarkdown(state.turns[0]!), /Your answer/);
  assert.match(answerMarkdown(state.turns[0]!), /Revisit/);
  let teaching = startLearning(setPlan(assessed(), plan));
  teaching = lesson(teaching, 'lesson', 'objects');
  assert.throws(() => answerQuestion(teaching, 'lesson', 4));
  assert.throws(() => answerQuestion(teaching, 'lesson', 1.5));
});

test('request and response contracts preserve context and handle provider failures', () => {
  const state = assessed();
  const note = writeNote('# Topic', null, state, 'My extra context.');
  const body = requestBody('plan', state, note, 'my-model', true);
  assert.equal(body.store, false);
  assert.equal(body.model, 'my-model');
  assert.match(body.input, /My extra context/);
  assert.match(body.input, /Starting concept/);
  assert.ok(!body.input.includes('learning-path:state'));
  assert.equal(body.text.format.strict, true);
  assert.equal(body.text.format.schema.additionalProperties, false);
  assert.deepEqual(body.tools, [{ type: 'web_search' }]);
  assert.equal(requestBody('plan', state, note, '', false).tools, undefined);
  assert.throws(() => requestBody('plan', state, 'x'.repeat(240001), 'model', false), /too large/);
  const envelope = (value: unknown) => ({ status: 'completed', output: [
    { type: 'reasoning' },
    { type: 'web_search_call', action: { type: 'search', sources: [{ url: 'https://example.org/source', title: 'Reference' }] } },
    { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value), annotations: [] }] },
  ] });
  const result = parseResponse(envelope(plan), 'plan', true);
  assert.deepEqual(result.data, plan);
  assert.equal(result.sources[0]?.url, 'https://example.org/source');
  assert.throws(() => parseResponse({ ...envelope(plan), status: 'incomplete' }, 'plan', true), /did not finish/);
  assert.throws(() => parseResponse({ status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal' }] }] }, 'plan', false), /could not answer/);
  assert.throws(() => parseResponse(envelope({ nodes: [] }), 'plan', true));
  assert.throws(() => parseResponse({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'not json' }] }] }, 'plan', false));
  assert.throws(() => parseResponse({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(plan) }] }] }, 'plan', true), /no consulted sources/);
});

test('randomising options preserves grading and lesson retries require new questions', () => {
  const original = q('A question');
  for (let i = 0; i < 30; i++) {
    const shuffled = shuffleQuestions([original])[0]!;
    assert.equal(shuffled.options[shuffled.correctIndex], original.options[original.correctIndex]);
    assert.equal(new Set(shuffled.options).size, 4);
  }
  let state = startLearning(setPlan(assessed(), plan));
  state = lesson(state, 'original', 'objects');
  state = answerQuestion(state, 'original', 0);
  state = answerQuestion(state, 'original', 1);
  const repeat = turn('repeat', 'lesson', 'objects', state.turns.at(-1)!.questions);
  assert.throws(() => addTurn(state, repeat), /repeated/);
  assert.throws(() => addTurn(state, turn('bad-lesson', 'lesson', 'objects', [q('same'), q('same', 'recall')])), /repeated/);
});
