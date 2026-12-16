import { setTimeout as sleep } from 'node:timers/promises';

const { chromium } = await import(process.env.PW ?? 'playwright');
const base = 'http://127.0.0.1:3100';
const seconds = Number(process.argv[2] ?? 45);
if (!Number.isInteger(seconds) || seconds < 5 || seconds > 300)
  throw Error('Expected 5–300 seconds per layout');
function stats(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return { n: 0 };
  const [p50, p95, max] = [0.5, 0.95, 1].map((q) =>
    Number(sorted[Math.ceil(sorted.length * q) - 1].toFixed(2)),
  );
  return { n: sorted.length, p50, p95, max };
}
async function health() {
  const res = await fetch(base + '/api/health', { signal: AbortSignal.timeout(5000) });
  const {
    runtime: { eventLoopLag, memory, uptimeSec },
    feeds: { summary },
    status,
  } = await res.json();
  return { status, uptimeSec, eventLoopLag, memory, summary };
}
function observe() {
  const samples = {
    frames: [],
    tasks: [],
    updates: [],
    commits: [],
    snapshots: 0,
  };
  window.samples = samples;
  let pending = [];
  let prev;
  function tick(t) {
    if (prev !== undefined) samples.frames.push(t - prev);
    prev = t;
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  new PerformanceObserver((list) => {
    for (const t of list.getEntries()) samples.tasks.push(t.duration);
  }).observe({ type: 'longtask' });
  new MutationObserver((records) => {
    if (
      !pending.length ||
      !records.some((r) =>
        r.target.parentElement?.closest('[data-expanded] > [data-atm], [data-expanded][data-atm]'),
      )
    )
      return;
    const t = performance.now();
    samples.commits.push({
      first: t - pending[0].start,
      last: t - pending.at(-1).start,
      newest: performance.timeOrigin + t - pending.at(-1).maxQuoteTs,
      count: pending.length,
    });
    pending = [];
  }).observe(document, { characterData: true, subtree: true });
  const parse = JSON.parse;
  JSON.parse = function (...args) {
    const start = performance.now();
    const msg = parse.apply(this, args);
    const end = performance.now();
    if (msg?.type === 'snapshot' && msg.subscriptionId) {
      samples.snapshots++;
      pending = [];
    }
    if ((msg?.type === 'diff' || msg?.type === 'delta') && msg.meta?.generatedAt && msg.patch) {
      pending.push({ start, maxQuoteTs: msg.meta.maxQuoteTs });
      samples.updates.push({
        t: start,
        parse: end - start,
        age: performance.timeOrigin + start - msg.meta.generatedAt,
        lag: msg.meta.venueLagMs,
        seq: msg.seq,
        request: msg.request,
        chars: args[0].length,
      });
    }
    return msg;
  };
  window.resetSamples = () => {
    pending = [];
    for (const x of Object.values(samples)) if (Array.isArray(x)) x.length = 0;
    samples.snapshots = 0;
  };
}
async function measure(browser, width, height) {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 768 });
  const webDist = process.env.OGG_AUDIT_WEB_DIST;
  if (webDist) {
    await page.route(base + '/', (route) => route.fulfill({ path: webDist + '/index.html' }));
    await page.route(base + '/assets/**', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (!/^\/assets\/[\w.-]+$/.test(path)) return route.abort();
      return route.fulfill({ path: webDist + path });
    });
  }
  const sockets = new Set();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.name));
  await page.routeWebSocket(base.replace('http', 'ws') + '/ws/chain', (route) => {
    const upstream = new WebSocket('ws://127.0.0.1:3100/ws/chain');
    sockets.add(upstream);
    upstream.onmessage = (e) => route.send(e.data);
    upstream.onerror = () => errors.push('upstream');
    upstream.onclose = () => {
      sockets.delete(upstream);
      void route.close();
    };
    route.onClose(() => upstream.close());
    route.onMessage((data) => {
      if (upstream.readyState === WebSocket.OPEN) upstream.send(data);
      else upstream.addEventListener('open', () => upstream.send(data), { once: true });
    });
  });
  await page.addInitScript(observe);
  try {
    const blankFrameMs = stats(
      await page.evaluate(
        () =>
          new Promise((resolve) => {
            const times = [];
            let prev;
            function frame(t) {
              if (prev !== undefined) times.push(t - prev);
              prev = t;
              if (times.length < 120) requestAnimationFrame(frame);
              else resolve(times);
            }
            requestAnimationFrame(frame);
          }),
      ),
    );
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.samples.updates.length >= 3, undefined, {
      timeout: 30000,
    });
    const welcome = page.getByRole('dialog', { name: /welcome to oggregator/i });
    const dismissedWelcome = await welcome.isVisible();
    if (dismissedWelcome) {
      await welcome.getByRole('button').first().click();
      await welcome.waitFor({ state: 'hidden' });
      await sleep(1000);
    }
    const rows = await page
      .locator('[data-expanded] > [data-atm], [data-expanded][data-atm]')
      .count();
    if (!rows) throw Error('No chain rows found');
    const start = await health();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    async function metrics() {
      const { metrics } = await cdp.send('Performance.getMetrics');
      return Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
    }
    const before = await metrics();
    await page.evaluate(() => window.resetSamples());
    const ready = [];
    const until = performance.now() + seconds * 1000;
    while (performance.now() < until) {
      const t = performance.now();
      const res = await fetch(base + '/api/ready', { signal: AbortSignal.timeout(5000) });
      if (!res.ok || (await res.json()).status !== 'ok') throw Error('Backend not ready');
      ready.push(performance.now() - t);
      await sleep(1000);
    }
    const { updates, commits, frames, tasks, snapshots } = await page.evaluate(
      () => window.samples,
    );
    const after = await metrics();
    const rendererPercent = Object.fromEntries(
      ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration'].map((name) => [
        name,
        Number(
          ((100 * (after[name] - before[name])) / (after.Timestamp - before.Timestamp)).toFixed(2),
        ),
      ]),
    );
    if (!updates.length) throw Error('No chain updates');
    const venues = new Set(updates.flatMap((u) => Object.keys(u.lag ?? {})));
    return {
      dismissedWelcome,
      blankFrameMs,
      rendererPercent,
      width,
      height,
      seconds,
      rows,
      errors,
      start,
      end: await health(),
      bundle: await page.locator('script[type=module][src]').first().getAttribute('src'),
      request: updates[0].request,
      snapshots,
      readyMs: stats(ready),
      intervalMs: stats(updates.slice(1).map((u, i) => u.t - updates[i].t)),
      sequenceBreaks: updates.slice(1).filter((u, i) => u.seq !== updates[i].seq + 1).length,
      characters: stats(updates.map((u) => u.chars)),
      parseMs: stats(updates.map((u) => u.parse)),
      generatedToParseMs: stats(updates.map((u) => u.age)),
      venueNewestAgeMs: Object.fromEntries(
        [...venues].map((v) => [v, stats(updates.map((u) => u.lag?.[v]))]),
      ),
      newestToRowMs: stats(commits.map((c) => c.newest)),
      firstToRowMs: stats(commits.map((c) => c.first)),
      lastToRowMs: stats(commits.map((c) => c.last)),
      updatesPerMutation: stats(commits.map((c) => c.count)),
      frameMs: stats(frames),
      longTaskMs: stats(tasks),
    };
  } finally {
    for (const s of sockets) s.close();
    await page.close();
  }
}
const browser = await chromium.launch();
try {
  const runs = [];
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ])
    runs.push(await measure(browser, width, height));
  console.log(
    JSON.stringify(
      { chromium: browser.version(), finishedAt: new Date().toISOString(), runs },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
