import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createProgressReporter,
  harnessProgressText,
} from '../../../src/channels/shared/progress-reporter.mjs';

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

test('progress reporter does not add a message to a short turn', async () => {
  const sent = [];
  const reporter = createProgressReporter({
    send: async (text) => sent.push(text),
    initialDelayMs: 20,
  });

  reporter.start();
  await reporter.flush();
  await wait(30);

  assert.deepEqual(sent, []);
});

test('progress reporter delays early updates and drops them on a short turn', async () => {
  const sent = [];
  const reporter = createProgressReporter({
    send: async (text) => sent.push(text),
    initialDelayMs: 20,
  });

  reporter.start();
  reporter.onUpdate({ type: 'tool', name: '搜索' });
  await reporter.flush();
  await wait(30);

  assert.deepEqual(sent, []);
});

test('progress reporter sends the latest early update after the delay', async () => {
  const sent = [];
  const reporter = createProgressReporter({
    send: async (text) => sent.push(text),
    initialDelayMs: 5,
    intervalMs: 0,
  });

  reporter.start();
  reporter.onUpdate({ type: 'tool', name: '搜索' });
  await wait(10);
  await reporter.flush();

  assert.deepEqual(sent, ['正在使用 搜索…']);
});

test('progress reporter announces a long turn and deduplicates updates', async () => {
  const sent = [];
  const reporter = createProgressReporter({
    send: async (text) => sent.push(text),
    initialDelayMs: 0,
    intervalMs: 0,
  });

  reporter.start();
  await wait(5);
  await reporter.flush();
  reporter.onUpdate({ type: 'tool', name: '搜索' });
  reporter.onUpdate({ type: 'tool', name: '搜索' });
  await reporter.flush();

  assert.deepEqual(sent, ['正在处理，请稍候…', '正在使用 搜索…']);
});

test('progress reporter logs only a safe delivery error code', async () => {
  const warnings = [];
  const reporter = createProgressReporter({
    send: async () => {
      const error = new Error('request failed: Authorization Bearer secret');
      error.response = { headers: { authorization: 'Bearer secret' } };
      throw error;
    },
    logger: { warn: (...args) => warnings.push(args) },
    initialDelayMs: 0,
  });

  reporter.start();
  await wait(5);
  await reporter.flush();

  assert.equal(warnings.length, 1);
  assert.deepEqual(warnings[0], ['progress delivery failed:', 'unknown error']);
  assert.doesNotMatch(JSON.stringify(warnings), /secret/);
});

test('progress reporter does not wait forever on a stalled delivery', async () => {
  const warnings = [];
  const reporter = createProgressReporter({
    send: () => new Promise(() => {}),
    logger: { warn: (...args) => warnings.push(args) },
    initialDelayMs: 0,
    deliveryTimeoutMs: 5,
  });

  reporter.start();
  await wait(1);
  await reporter.flush();

  assert.deepEqual(warnings, [['progress delivery failed:', 'progress-delivery-timeout']]);
});

test('harnessProgressText renders repeat tool calls with an ordinal and detail', () => {
  assert.equal(
    harnessProgressText({ type: 'tool', name: 'bash', index: 1, detail: '抓取 ESPN 赛果页' }),
    '正在使用 bash · 抓取 ESPN 赛果页…',
  );
  assert.equal(
    harnessProgressText({ type: 'tool', name: 'bash', index: 7, detail: '抽取维基逐场明细' }),
    '正在使用 bash(第 7 次) · 抽取维基逐场明细…',
  );
  assert.equal(
    harnessProgressText({ type: 'tool', name: 'web_search', index: 3, detail: null }),
    '正在使用 web_search(第 3 次)…',
  );
  // No index behaves like the first call: no ordinal noise.
  assert.equal(harnessProgressText({ type: 'tool', name: '搜索' }), '正在使用 搜索…');
});

test('harnessProgressText truncates long tool details and narrations safely', () => {
  const longDetail = 'x'.repeat(200);
  const truncatedTool = harnessProgressText({ type: 'tool', name: 'bash', index: 2, detail: longDetail });
  // Defensive re-truncation on the renderer side: detail over 60 chars is cut
  // to 59 + ellipsis, then the template appends its own ellipsis.
  assert.equal(truncatedTool, `正在使用 bash(第 2 次) · ${'x'.repeat(59)}……`);
  assert.ok(truncatedTool.length <= 81, 'a rendered tool line stays short');
  assert.equal(
    harnessProgressText({ type: 'narrate', text: `结论:${'y'.repeat(200)}` }).length,
    80,
  );
  assert.equal(harnessProgressText({ type: 'narrate', text: '已确认曼城第 2,继续挖明细' }),
    '已确认曼城第 2,继续挖明细');
  // A blank narration falls through to the generic placeholder.
  assert.equal(harnessProgressText({ type: 'narrate', text: '   ' }), '正在处理…');
});

test('repeat tool updates with different ordinals are no longer deduplicated', async () => {
  const sent = [];
  const reporter = createProgressReporter({
    send: async (text) => sent.push(text),
    initialDelayMs: 0,
    intervalMs: 0,
  });

  reporter.start();
  await wait(5);
  reporter.onUpdate({ type: 'tool', name: 'bash', index: 1, detail: '第一次调用' });
  reporter.onUpdate({ type: 'tool', name: 'bash', index: 2, detail: '第二次调用' });
  await reporter.flush();

  assert.deepEqual(sent, [
    '正在处理，请稍候…',
    '正在使用 bash · 第一次调用…',
    '正在使用 bash(第 2 次) · 第二次调用…',
  ]);
});

test('research narrations bypass the interval throttle but still deduplicate', async () => {
  const sent = [];
  const reporter = createProgressReporter({
    send: async (text) => sent.push(text),
    initialDelayMs: 0,
    intervalMs: 60_000,
  });

  reporter.start();
  await wait(5);
  reporter.onUpdate({ type: 'tool', name: 'bash', index: 1 }); // throttled out
  reporter.onUpdate({ type: 'narrate', text: '欧冠十六强被皇马淘汰,继续抓总表' }); // passes
  reporter.onUpdate({ type: 'narrate', text: '欧冠十六强被皇马淘汰,继续抓总表' }); // dedup
  await reporter.flush();

  assert.deepEqual(sent, [
    '正在处理，请稍候…',
    '欧冠十六强被皇马淘汰,继续抓总表',
  ]);
});
