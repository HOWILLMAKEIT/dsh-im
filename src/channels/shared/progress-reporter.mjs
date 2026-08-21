export const DEFAULT_PROGRESS_TEXT = '正在处理，请稍候…';
const DEFAULT_INTERVAL_MS = 5_000;
const DEFAULT_INITIAL_DELAY_MS = 750;
const DEFAULT_DELIVERY_TIMEOUT_MS = 5_000;

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function truncate(text, max) {
  const clean = text.replace(/\s+/gu, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

export function harnessProgressText(update) {
  if (update?.type === 'tool' && nonEmptyString(update.name)) {
    const where = `正在使用 ${update.name}`;
    const ordinal = Number.isSafeInteger(update.index) && update.index > 1
      ? `(第 ${update.index} 次)`
      : '';
    const rawDetail = nonEmptyString(update.detail);
    const detail = rawDetail ? ` · ${truncate(rawDetail, 60)}` : '';
    return `${where}${ordinal}${detail}…`;
  }
  if (update?.type === 'narrate' && nonEmptyString(update.text)) {
    return truncate(update.text, 80);
  }
  if (update?.type === 'status' && nonEmptyString(update.text)) return update.text.trim();
  if (update?.type === 'text' && nonEmptyString(update.text)) return '正在生成回复…';
  return '正在处理…';
}

/**
 * Sends one visible start message and queues sparse Harness progress updates.
 * The reporter deliberately does not make a model turn depend on delivery of
 * a progress message: a temporary channel failure is logged and ignored.
 */
export function createProgressReporter({
  send,
  logger = console,
  intervalMs = DEFAULT_INTERVAL_MS,
  initialDelayMs = DEFAULT_INITIAL_DELAY_MS,
  deliveryTimeoutMs = DEFAULT_DELIVERY_TIMEOUT_MS,
  initialText = DEFAULT_PROGRESS_TEXT,
}) {
  if (typeof send !== 'function') throw new TypeError('Progress reporter requires send');
  const deliveryTimeout = Number.isFinite(deliveryTimeoutMs) && deliveryTimeoutMs > 0
    ? deliveryTimeoutMs
    : DEFAULT_DELIVERY_TIMEOUT_MS;
  let lastAt = 0;
  let lastText = null;
  let pendingText = null;
  let pending = Promise.resolve();
  let initialTimer = null;

  const sendWithTimeout = (text) => {
    let timer;
    return Promise.race([
      Promise.resolve().then(() => send(text)),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error('progress delivery timed out');
          error.code = 'progress-delivery-timeout';
          reject(error);
        }, deliveryTimeout);
      }),
    ]).finally(() => clearTimeout(timer));
  };

  const enqueue = (text) => {
    pending = pending
      .catch(() => undefined)
      .then(() => sendWithTimeout(text))
      .catch((error) => logger.warn?.(
        'progress delivery failed:',
        typeof error?.code === 'string' ? error.code : 'unknown error',
      ));
  };

  const cancelInitial = () => {
    if (initialTimer === null) return;
    clearTimeout(initialTimer);
    initialTimer = null;
  };

  const sendProgress = (text) => {
    pendingText = null;
    lastAt = Date.now();
    lastText = text;
    enqueue(text);
  };

  return {
    start() {
      cancelInitial();
      pendingText = null;
      initialTimer = setTimeout(() => {
        initialTimer = null;
        sendProgress(pendingText ?? initialText);
      }, initialDelayMs);
      initialTimer.unref?.();
    },

    onUpdate(update) {
      const text = harnessProgressText(update);
      if (!text || text === lastText || text === pendingText) return;
      if (initialTimer !== null) {
        pendingText = text;
        return;
      }
      // Real research narrations ("已确认曼城第 2,继续挖明细") are the most
      // informative progress there is; they bypass the interval throttle but
      // still respect dedup above, so a chatty model cannot flood the chat.
      const narrate = update?.type === 'narrate';
      if (!narrate && Date.now() - lastAt < intervalMs) return;
      sendProgress(text);
    },

    flush() {
      cancelInitial();
      pendingText = null;
      return pending;
    },
  };
}
