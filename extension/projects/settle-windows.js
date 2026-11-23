// Chrome reopens its last session a moment after the first window appears. Welcome back waits
// until the window list has stopped changing before it decides what to reopen.
const realSleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const signature = windows => JSON.stringify(windows.map(w => [w.id, (w.tabs || []).map(t => t.url || t.pendingUrl || '')]));

export async function settleWindows(api, { minMs = 400, stableMs = 250, maxMs = 2000, stepMs = 100, sleep = realSleep, now = () => Date.now() } = {}) {
  const read = () => api.windows.getAll({ populate: true, windowTypes: ['normal'] });
  const started = now();
  let windows = await read();
  let last = signature(windows);
  let changedAt = started;
  for (let step = 0; step * stepMs < maxMs && now() - started < maxMs; step += 1) {
    if (now() - started >= minMs && now() - changedAt >= stableMs) break;
    await sleep(stepMs);
    windows = await read();
    const next = signature(windows);
    if (next !== last) { last = next; changedAt = now(); }
  }
  return windows;
}
