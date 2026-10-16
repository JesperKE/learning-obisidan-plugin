import test from 'node:test';
import assert from 'node:assert/strict';
import { addTurn, answerQuestion, answerMarkdown, makeState, mastered, nextNode, pendingTurn,
  readState, renderMap, setPlan, setDirections, chooseDirection, extendPlan, startLearning, turnMarkdown, validatePlan,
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

function completed() {
  let state = startLearning(setPlan(assessed(), plan));
  for (const node of plan.nodes) {
    const id = `passed-${node.id}`;
    state = lesson(state, id, node.id);
    state = answerQuestion(state, id, 1);
    state = answerQuestion(state, id, 1);
  }
  return state;
}

const directions = { summary: 'Build on object shapes and Partial in a direction you want to use.', branches: [
  { id: 'type-design', title: 'Advanced type design', description: 'Derive reusable mapped and conditional types.' },
  { id: 'api-design', title: 'API contracts', description: 'Apply utility types to typed request and response contracts.' },
] };
const advanced = { summary: 'Build reusable type transformations from the utility types you have checked.', nodes: [
  { id: 'mapped', title: 'Mapped types', goal: 'Transform each property of a type.', prerequisites: ['partial'] },
  { id: 'conditional', title: 'Conditional types', goal: 'Choose a type transformation based on a condition.', prerequisites: ['mapped'] },
] };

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

test('advanced paths wait for a branch choice and preserve completed knowledge on resume', () => {
  const base = completed();
  const note = writeNote('My handwritten notes.', null, base, '### Completed foundation\n\nOriginal lessons.');
  const proposed = setDirections(base, directions, []);
  assert.equal(proposed.stage, 'complete');
  assert.equal(proposed.continuation?.selectedId, null, 'multiple branches must not be selected automatically');
  assert.throws(() => requestBody('advance', proposed, note, 'model', false), /Choose a learning direction/);
  assert.throws(() => extendPlan(proposed, advanced), /choose a direction/);
  const waiting = writeNote(note, base, proposed, '### Advanced learning directions');
  const resumed = readState(waiting)!;
  assert.deepEqual(resumed.continuation?.branches, directions.branches);
  assert.deepEqual(resumed.turns, base.turns);
  assert.throws(() => chooseDirection(resumed, 'invented'), /Choose one/);
  const chosen = chooseDirection(resumed, 'type-design');
  const chosenNote = writeNote(waiting, resumed, chosen, '### Chosen learning direction\n\nAdvanced type design');
  const ready = extendPlan(readState(chosenNote)!, advanced);
  assert.equal(ready.stage, 'plan');
  assert.equal(ready.continuation, null);
  assert.deepEqual(ready.plan?.nodes.slice(0, 2), base.plan?.nodes);
  assert.deepEqual(ready.turns, base.turns, 'old lessons, answers, and feedback are retained');
  assert.deepEqual([...mastered(ready)], ['objects', 'partial']);
  assert.equal(nextNode(ready)?.id, 'mapped');
  const extendedNote = writeNote(chosenNote, chosen, ready, '### Advanced path: Advanced type design');
  assert.match(extendedNote, /My handwritten notes/);
  assert.match(extendedNote, /Original lessons/);
  assert.match(extendedNote, /Chosen learning direction/);
  let learning = startLearning(readState(extendedNote)!);
  assert.throws(() => lesson(learning, 'too-advanced', 'conditional'), /prerequisites/);
  for (const node of advanced.nodes) {
    learning = lesson(learning, `advanced-${node.id}`, node.id);
    learning = answerQuestion(learning, `advanced-${node.id}`, 1);
    learning = answerQuestion(learning, `advanced-${node.id}`, 1);
  }
  assert.equal(learning.stage, 'complete');
  assert.equal(mastered(learning).size, 4);
  assert.equal(setDirections(learning, directions, []).continuation?.selectedId, null, 'the completed advanced path can also be extended');
});

test('a single direction can proceed directly and cumulative graphs can exceed twelve concepts', () => {
  const base = completed();
  const chosen = setDirections(base, { ...directions, branches: [directions.branches[0]] }, []);
  assert.equal(chosen.continuation?.selectedId, 'type-design');
  const body = requestBody('advance', chosen, 'My examples.', 'model', false);
  const input = JSON.parse(body.input);
  assert.deepEqual(input.selectedDirection, directions.branches[0]);
  assert.deepEqual(input.checkedConcepts, ['objects', 'partial']);
  assert.deepEqual(input.history, base.turns);
  assert.deepEqual(input.plan, base.plan);
  const nodes = Array.from({ length: 12 }, (_, i) => ({ id: `advanced-${i}`, title: `Advanced concept ${i + 1}`,
    goal: 'Build on the preceding checked concept.', prerequisites: [i === 0 ? 'partial' : `advanced-${i - 1}`] }));
  const extended = extendPlan(chosen, { summary: 'A deeper path.', nodes });
  assert.equal(extended.plan?.nodes.length, 14);
  assert.equal(mastered(extended).size, 2);
  assert.deepEqual(readState(writeNote('', null, extended, '')), extended);
  assert.throws(() => extendPlan(chosen, { summary: 'Too much at once.', nodes: [...nodes, { ...nodes[0], id: 'extra' }] }));
});

test('incomplete paths, invalid branches, and disconnected extensions cannot advance', () => {
  const unfinished = startLearning(setPlan(assessed(), plan));
  assert.throws(() => setDirections(unfinished, directions, []), /Complete/);
  assert.throws(() => requestBody('directions', unfinished, '', 'model', false), /Complete/);
  assert.throws(() => chooseDirection(unfinished, 'type-design'), /Choose one/);
  const base = completed();
  const original = structuredClone(base);
  assert.throws(() => extendPlan(base, advanced), /choose a direction/);
  assert.throws(() => setDirections(base, { ...directions, branches: [] }, []));
  assert.throws(() => setDirections(base, { ...directions, branches: [directions.branches[0], directions.branches[0]] }, []));
  const proposed = setDirections(base, directions, []);
  assert.throws(() => setDirections(proposed, directions, []));
  assert.throws(() => validateState({ ...proposed, continuation: { ...proposed.continuation, selectedId: 'missing' } }), /inconsistent/);
  const chosen = chooseDirection(proposed, 'type-design');
  for (const nodes of [
    [{ ...advanced.nodes[0], id: 'partial' }],
    [{ ...advanced.nodes[0], prerequisites: ['missing'] }],
    [{ ...advanced.nodes[0], prerequisites: [] }],
    [advanced.nodes[1], advanced.nodes[0]],
  ]) assert.throws(() => extendPlan(chosen, { summary: 'Invalid advanced path.', nodes }));
  assert.deepEqual(base, original, 'failed extension attempts do not alter completed work');
});

test('existing notes without continuation metadata remain readable', () => {
  const base = completed();
  const saved = writeNote('', null, base, '').replace(',"continuation":null', '');
  const resumed = readState(saved)!;
  assert.equal(resumed.continuation, null);
  assert.deepEqual(resumed.plan, base.plan);
  assert.deepEqual(resumed.turns, base.turns);
  const proposed = setDirections(resumed, directions, []);
  assert.deepEqual(readState(writeNote(saved, resumed, proposed, '')), proposed);
});
