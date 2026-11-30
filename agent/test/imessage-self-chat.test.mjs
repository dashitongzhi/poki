import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MessageSource } from '../message-source.mjs';
import { makeMessages, addMessage } from './fixtures/messages.mjs';

function environment(t, values) {
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
}

test('self-chat ignores multiple synchronized replies across reads and restarts', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'poki-self-chat-'));
  const fixture = await makeMessages({ selfChat: true });
  t.after(async () => { await fixture.close(); await rm(directory, { recursive: true, force: true }); });
  environment(t, { BLUEBUBBLES_URL: fixture.url, BLUEBUBBLES_PASSWORD: fixture.password });
  const options = {
    sender: 'allowed@example.test', chatGuid: 'any;-;allowed@example.test',
    stateDirectory: directory, selfChat: true,
  };
  let source = new MessageSource(options);
  await source.open();
  await source.send('Result: 46');
  const wireText = fixture.sent[0].message;
  assert.equal(wireText, '🤖 Poki：\nResult: 46');
  addMessage(fixture, wireText, { reaction: null });
  let messages = await source.read();
  assert.ok(messages.length >= 2);
  assert.ok(messages.every(message => message.text === ''));
  await source.acknowledge(messages.at(-1).id);
  source = new MessageSource(options);
  await source.open();
  const delayed = addMessage(fixture, wireText, { reaction: null });
  assert.deepEqual(await source.read(), [{ id: delayed, text: '' }]);
  await source.acknowledge(delayed);
  const realTask = addMessage(fixture, 'Result: 46', { reaction: null });
  assert.deepEqual(await source.read(), [{ id: realTask, text: 'Result: 46' }]);
});

test('slow send confirmation has a longer budget while reads remain bounded', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'poki-send-budget-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  environment(t, {
    BLUEBUBBLES_URL: 'http://127.0.0.1:1234', BLUEBUBBLES_PASSWORD: 'synthetic-test-secret',
  });
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  // Scale seconds to milliseconds to exercise delayed gateway confirmation.
  t.mock.method(AbortSignal, 'timeout', milliseconds => timeout(milliseconds / 1000));
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    await delay(60, undefined, { signal: options.signal });
    return new Response(JSON.stringify({ status: 200, data: [] }));
  });
  const source = new MessageSource({ sender: 'allowed@example.test', stateDirectory: directory });
  await source.send('Single send, slow confirmation');
  await assert.rejects(source.query(0), /request failed/);
});
