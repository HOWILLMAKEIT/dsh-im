import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_REPLY_TIMEOUT_MS,
  DEFAULT_TURN_IDLE_PROBE_MS,
  HarnessClient,
} from '../../../src/channels/shared/harness-client.mjs';

test('HarnessClient keeps an explicitly open-ended turn alive until Harness finishes', async () => {
  assert.equal(DEFAULT_REPLY_TIMEOUT_MS, 0);

  let historyCalls = 0;
  let promptRpcId;
  const client = new HarnessClient({
    baseUrl: 'http://127.0.0.1:3080',
    workspace: '/tmp/workspace',
  });
  client.ensureRunning = async () => true;
  client.rpc = async (method, _payload, _timeoutMs, options) => {
    if (method === 'session.prompt') {
      promptRpcId = options.rpcId;
      return {};
    }
    if (method !== 'session.history') throw new Error(`unexpected RPC: ${method}`);
    historyCalls += 1;
    if (historyCalls === 1) return { events: [] };
    const events = [
      { event: { seq: 1, type: 'turn/start', data: { turn: 1 } } },
      { event: {
        seq: 2,
        type: 'user/message',
        data: { turn: 1, source: { rpcId: promptRpcId } },
      } },
    ];
    if (historyCalls >= 3) {
      events.push({ event: {
        seq: 3,
        type: 'assistant/message',
        data: { turn: 1, message: { content: [{ type: 'text', text: '完成' }] } },
      } });
      events.push({ event: { seq: 4, type: 'turn/end', data: { turn: 1 } } });
    }
    return { events };
  };

  assert.equal(await client.ask('session-one', '长任务', { timeoutMs: 0 }), '完成');
  assert.equal(historyCalls, 3);
});

function turnStartedEvents(promptRpcId, extra = []) {
  return [
    { event: { seq: 1, type: 'turn/start', data: { turn: 1 } } },
    { event: {
      seq: 2,
      type: 'user/message',
      data: { turn: 1, source: { rpcId: promptRpcId } },
    } },
    ...extra,
  ];
}

test('a turn whose event stream stalls and session stopped rejects with a death notice', async () => {
  assert.equal(DEFAULT_TURN_IDLE_PROBE_MS, 300_000);

  let promptRpcId;
  let historyCalls = 0;
  let listCalls = 0;
  const client = new HarnessClient({
    baseUrl: 'http://127.0.0.1:3080',
    workspace: '/tmp/workspace',
    turnIdleProbeMs: 50,
  });
  client.ensureRunning = async () => true;
  client.rpc = async (method, _payload, _timeoutMs, options) => {
    if (method === 'session.prompt') {
      promptRpcId = options.rpcId;
      return {};
    }
    if (method === 'session.list') {
      listCalls += 1;
      return { items: [{ sessionId: 'session-one', running: false }] };
    }
    if (method !== 'session.history') throw new Error(`unexpected RPC: ${method}`);
    historyCalls += 1;
    // The first history call is the pre-prompt baseline and must be empty.
    if (historyCalls === 1) return { events: [] };
    return { events: turnStartedEvents(promptRpcId) };
  };

  await assert.rejects(
    client.ask('session-one', '死任务', { timeoutMs: 0 }),
    /appears dead/,
  );
  assert.equal(listCalls, 1);
});

test('a stalled but still-running turn (slow tool) keeps waiting', async () => {
  let promptRpcId;
  let historyCalls = 0;
  let listCalls = 0;
  const client = new HarnessClient({
    baseUrl: 'http://127.0.0.1:3080',
    workspace: '/tmp/workspace',
    turnIdleProbeMs: 50,
  });
  client.ensureRunning = async () => true;
  client.rpc = async (method, _payload, _timeoutMs, options) => {
    if (method === 'session.prompt') {
      promptRpcId = options.rpcId;
      return {};
    }
    if (method === 'session.list') {
      listCalls += 1;
      return { items: [{ sessionId: 'session-one', running: true }] };
    }
    if (method !== 'session.history') throw new Error(`unexpected RPC: ${method}`);
    historyCalls += 1;
    // The first history call is the pre-prompt baseline and must be empty.
    if (historyCalls === 1) return { events: [] };
    // Stall for a few polls (slow tool), then complete normally.
    if (historyCalls < 5) return { events: turnStartedEvents(promptRpcId) };
    return { events: turnStartedEvents(promptRpcId, [
      { event: { seq: 3, type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '慢工出细活' }] } } } },
      { event: { seq: 4, type: 'turn/end', data: { turn: 1 } } },
    ]) };
  };

  assert.equal(await client.ask('session-one', '慢任务', { timeoutMs: 0 }), '慢工出细活');
  assert.ok(listCalls >= 1, 'the watchdog probed at least once before the turn finished');
});

test('a probe that fails counts as still running, never a false death', async () => {
  let promptRpcId;
  let historyCalls = 0;
  const client = new HarnessClient({
    baseUrl: 'http://127.0.0.1:3080',
    workspace: '/tmp/workspace',
    turnIdleProbeMs: 50,
  });
  client.ensureRunning = async () => true;
  client.rpc = async (method, _payload, _timeoutMs, options) => {
    if (method === 'session.prompt') {
      promptRpcId = options.rpcId;
      return {};
    }
    if (method === 'session.list') throw new Error('probe transport failure');
    if (method !== 'session.history') throw new Error(`unexpected RPC: ${method}`);
    historyCalls += 1;
    // The first history call is the pre-prompt baseline and must be empty.
    if (historyCalls === 1) return { events: [] };
    if (historyCalls < 3) return { events: turnStartedEvents(promptRpcId) };
    return { events: turnStartedEvents(promptRpcId, [
      { event: { seq: 3, type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '存活' }] } } } },
      { event: { seq: 4, type: 'turn/end', data: { turn: 1 } } },
    ]) };
  };

  assert.equal(await client.ask('session-one', '探测失败', { timeoutMs: 0 }), '存活');
});
