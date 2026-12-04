import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { projectContextDelta, visibleContextSchema } from '../dist/core/context-delta.js';
import { writeKnowledge } from '../dist/core/memory.js';
import { createServer } from '../dist/server.js';

const ref = ({ kind, id, revision }) => ({ kind, id, revision });
const all = c => [...c.required, ...c.relevant, ...c.skills];
const revisions = c => all(c).map(ref);
const note = (id, title, content, category = 'decision') => ({
  id, title, content, scope: 'global', scopeRef: null, category,
  priority: category === 'instruction' ? 'critical' : 'normal', status: 'active',
  createdAt: '2026-10-31T00:00:00.000Z', updatedAt: '2026-10-31T00:00:00.000Z',
  sourceSessions: [], derivedFrom: [], supersedes: [], related: [],
});

test('delta fingerprints distinguish project, policy group, skill and visible content', () => {
  const item = { id: 'shared', title: 'Test', content: 'One', authority: 'inferred' };
  const full = { projectRoot: '/one', required: [], relevant: [item], skills: [item], policyReadiness: { blocking: true } };
  const initial = projectContextDelta(full, []);
  assert.equal(initial.delta.added, 2);
  assert.notEqual(initial.relevant[0].revision, initial.skills[0].revision);
  const known = revisions(initial);
  const repeat = projectContextDelta(full, known);
  assert.equal(repeat.delta.state, 'unchanged');
  assert.equal(repeat.policyReadiness.blocking, true);
  assert.deepEqual(all(repeat), []);
  assert.equal(repeat.delta.deliveredEstimatedTokens, 0);
  assert.deepEqual(repeat.delta.reused.map(ref), known);
  assert.equal(projectContextDelta({ ...full, projectRoot: '/two' }, known).delta.reused.length, 0);

  const edited = projectContextDelta({
    ...full, required: [{ ...item, authority: 'user' }], relevant: [], skills: [],
  }, known);
  assert.equal(edited.delta.updated, 1);
  assert.deepEqual(edited.delta.invalidated.map(x => x.reason), ['replaced', 'not-selected']);
  assert.equal(edited.required[0].content, 'One');
  assert.equal(visibleContextSchema.safeParse([...known, known[0]]).success, false);
  assert.equal(visibleContextSchema.safeParse([{ ...known[0], content: 'Never echo me' }]).success, false);
  assert.equal(visibleContextSchema.safeParse([{ ...known[0], revision: 'stale' }]).success, false);
  assert.equal(visibleContextSchema.safeParse([{ ...known[0], id: 'invalid ID\n' }]).success, false);
  assert.equal(visibleContextSchema.safeParse(Array(513).fill(0).map((_, i) => ({ ...known[0], id: String(i) }))).success, false);
});

test('MCP Prepare reselects for each request, delivering only the delta via direct and text calls', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'curator-prepare-delta-'));
  const server = createServer({ projectRoot: root });
  const client = new Client({ name: 'test-prepare-delta', version: '1' });
  const [left, right] = InMemoryTransport.createLinkedPair();
  await server.connect(right);
  await client.connect(left);
  t.after(async () => {
    await client.close();
    await server.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    return result;
  };
  await call('prodero_initialize');
  const instruction = note('mem_deltarule', 'Project instruction', 'Use approved build tooling.', 'instruction');
  const android = note('mem_deltaandroid', 'Android CI', 'Android CI uses a dedicated workflow.');
  const billing = note('mem_deltabilling', 'Billing migrations', 'Billing migrations require a fixture.');
  await writeKnowledge(root, instruction);
  await writeKnowledge(root, android);
  await writeKnowledge(root, billing);
  await fs.writeFile(path.join(root, '.prodero', 'skills', 'android-delta.md'),
    '---\nid: android-delta\ntriggers: ["Debug Android CI diagnostics"]\n---\n# Android diagnostics\n\nInspect the Android workflow first.\n');

  const direct = args => call('prodero_prepare', args);
  const text = args => call('prodero_text', { tool:'prodero_prepare', arguments: args });
  const data = response => response.structuredContent.result;
  const initial = data(await direct({ task:'Debug Android CI diagnostics', visibleContext: [] }));
  const { id: sessionId } = initial.session;
  assert.deepEqual(initial.context.required.map(x => x.id), [instruction.id]);
  assert.deepEqual(initial.context.relevant.map(x => x.id), [android.id]);
  assert.equal(initial.context.skills.length, 1);
  const visibleContext = revisions(initial.context);

  const response = await text({ task:'Debug Android CI diagnostics', sessionId, visibleContext });
  const next = data(response);
  assert.equal(next.session.id, sessionId);
  assert.deepEqual(all(next.context), []);
  assert.equal(next.context.delta.state, 'unchanged');
  assert.deepEqual(next.context.delta.reused.map(ref), visibleContext);
  assert.equal(next.context.metrics.contextTokens, initial.context.metrics.contextTokens);
  assert.deepEqual(next.context.policyReadiness, initial.context.policyReadiness);
  assert.match(response.content[0].text, /Context unchanged/);
  assert.doesNotMatch(JSON.stringify(response), /Use approved build tooling|Android CI uses a dedicated workflow|Inspect the Android workflow first/);

  const ordinary = data(await direct({ task:'Debug Android CI diagnostics', sessionId }));
  assert.equal(ordinary.context.delta, undefined);
  assert.deepEqual(all(ordinary.context).map(x => x.id), visibleContext.map(x => x.id));
  assert.deepEqual(ordinary.context.references, visibleContext);
  assert.equal(ordinary.project.root, initial.project.root);

  const reset = data(await text({ task:'Debug Android CI diagnostics', sessionId, visibleContext: [] }));
  assert.deepEqual(revisions(reset.context), visibleContext, 'empty visibility always recovers the full selection');

  const newer = note('mem_deltanewrule', 'New project instruction', 'Use the replacement build tooling.', 'instruction');
  await writeKnowledge(root, { ...newer, supersedes: [instruction.id] });
  const changed = data(await direct({ task:'Billing migrations', sessionId, visibleContext })).context;
  assert.deepEqual(changed.required.map(x => x.id), [newer.id]);
  assert.deepEqual(changed.relevant.map(x => x.id), [billing.id]);
  assert.equal(changed.delta.reused.length, 0);
  assert.deepEqual(changed.delta.invalidated.map(x => x.id), visibleContext.map(x => x.id));
  assert.ok(changed.delta.invalidated.every(x => x.reason === 'not-selected'));

  await writeKnowledge(root, { ...newer, supersedes: [instruction.id], content: 'Use the latest approved build tooling.' });
  const refined = data(await text({ task:'Billing migrations', sessionId, visibleContext: revisions(changed) })).context;
  assert.deepEqual(refined.relevant, []);
  assert.deepEqual(refined.delta.reused.map(x => x.id), [billing.id]);
  assert.equal(refined.required[0].content, 'Use the latest approved build tooling.');
  assert.deepEqual(refined.delta.invalidated.map(x => x.reason), ['replaced']);

  await call('prodero_session_close', { sessionId });
  const recalled = data(await call('prodero_recall', { query: 'Billing migrations' }));
  assert.equal(recalled.projectRoot, initial.project.root);
  assert.deepEqual(recalled.relevant.map(x => x.id), [billing.id]);
  assert.deepEqual(recalled.references, revisions(changed).map(item =>
    item.id === newer.id ? ref(refined.required[0]) : item));
  const secondRecall = data(await call('prodero_recall', {
    query: 'Billing migrations', visibleContext: recalled.references,
  }));
  assert.deepEqual(all(secondRecall), []);
  assert.equal(secondRecall.delta.state, 'unchanged');
  assert.deepEqual(secondRecall.delta.reused.map(ref), recalled.references);
  const nextWork = data(await direct({ task: 'Debug Android CI diagnostics', visibleContext: recalled.references }));
  assert.notEqual(nextWork.session.id, sessionId);
  assert.equal(nextWork.project.root, recalled.projectRoot);
  assert.deepEqual(nextWork.context.delta.reused.map(x => x.id), [newer.id]);
  assert.deepEqual(nextWork.context.relevant.map(x => x.id), [android.id]);
  const backToQuestion = data(await call('prodero_recall', {
    query: 'Debug Android CI diagnostics', visibleContext: [...nextWork.context.delta.reused.map(ref), ...revisions(nextWork.context)],
  }));
  assert.ok(backToQuestion.delta.reused.some(x => x.id === android.id));
  assert.ok(backToQuestion.delta.reused.some(x => x.id === newer.id));
  const freshChat = data(await call('prodero_recall', { query: 'Debug Android CI diagnostics' }));
  assert.ok(freshChat.required.some(x => x.id === newer.id));
  assert.ok(freshChat.relevant.some(x => x.id === android.id));

  await call('prodero_config_set', { key: 'context.max_tokens', value: 1 });
  const blocked = await text({ task:'Billing migrations', sessionId: nextWork.session.id, visibleContext: revisions(changed) });
  assert.equal(data(blocked).context.policyReadiness.blocking, true);
  assert.doesNotMatch(blocked.content[0].text, /Continuing the task/);
});
