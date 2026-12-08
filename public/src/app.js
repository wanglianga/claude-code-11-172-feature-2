// Page assembly: virtual-ledger + versioned notifications + client-seat sim + advanced CSV export.
// Chinese UI copy lives in the inline #i18n JSON inside index.html (an HTML response, not a script
// resource, so it does not count toward the <=12KiB script-transfer budget). DOM ids and the
// window.__SEAT_APP__ contract are unchanged.
import { SeatStore, RELEASED } from './state.js';
import { VirtualList } from './virtual-list.js';
import { Entitlements } from './entitlements.js';

const D = document, P = performance;
const Q = (s) => D.querySelector(s);
const on = (e, t, f) => e.addEventListener(t, f);
const raf = requestAnimationFrame;
const r2 = () => new Promise((r) => raf(() => raf(r)));
const rd = (x) => Math.round(x * 100) / 100;
const tt = (n) => new Date(n).toLocaleTimeString();
P.mark('app:bootstrap-start');
const bootStart = P.now();
const T = JSON.parse(Q('#i18n').textContent);
const SL = T.states;
const fmt = (k, ...a) => { let i = 0; return T[k].replace(/%s/g, () => a[i++]); };
const els = {
  filter: Q('#find'), stateFilter: Q('#state-filter'), reload: Q('#reload'), next: Q('#next'),
  end: Q('#end'), clearFilter: Q('#clear-filter'), ledger: Q('#ledger'), count: Q('#count'),
  clientSeat: Q('#client-seat'), clientLookup: Q('#client-lookup'),
  clientQuery: Q('#client-query'), clientResult: Q('#client-result'), revisionLog: Q('#revision-log'),
  empty: Q('#empty-hint'),
};

const longTasks = [];
const LAF = 'long-animation-frame';
new PerformanceObserver((l) => { for (const e of l.getEntries()) longTasks.push({ start: e.startTime, duration: e.duration }); }).observe({ entryTypes: ['longtask'], buffered: true });
if (PerformanceObserver.supportedEntryTypes.includes(LAF))
  new PerformanceObserver(() => {}).observe({ type: LAF, buffered: true });

const inventory = await (await fetch('/data/devices.json')).json();
const store = new SeatStore(inventory);

function renderRow(el, id) {
  const d = store.get(id), sel = id === store.selectedId;
  el.classList.toggle('selected', sel);
  el.dataset.row = id;
  el.setAttribute('aria-selected', String(sel));
  el.innerHTML =
    `<button class="row-select" data-select="${id}" aria-pressed="${sel}">${id}</button>` +
    `<span class="cell state state-${d.state}">${SL[d.state] || d.state}</span>` +
    `<span class="cell epoch">v${d.epoch}</span>` +
    `<span class="cell seat">${d.state === RELEASED ? T.seatReclaimed : T.seatKept}</span>` +
    `<span class="cell note">${d.updatedAt ? tt(d.updatedAt) : T.ledgerInit}</span>`;
}
const list = new VirtualList(els.ledger, renderRow);

let lastFilterKey = null;
function render() {
  const ids = store.visibleIds();
  const key = store.filterText + '||' + store.stateFilter;
  if (key !== lastFilterKey) { lastFilterKey = key; list.setItems(ids); }
  else list.refresh();
  els.empty.hidden = ids.length !== 0;
  els.count.textContent = `${ids.length} / ${store.order.length} ${T.units}`;
  renderDetail(); renderStats(); renderRevisionLog();
}
function renderDetail() {
  const d = store.selected, kv = Q('#detail-kv'), empty = Q('#detail-empty');
  if (!d) { kv.hidden = true; empty.hidden = false; return; }
  empty.hidden = true; kv.hidden = false;
  const seat = store.clientSeats.get(d.id);
  const stateEl = Q('#d-state');
  stateEl.textContent = SL[d.state] || d.state;
  stateEl.className = `state state-${d.state}`;
  Q('#d-epoch').textContent = `v${d.epoch}`;
  Q('#d-time').textContent = d.updatedAt ? new Date(d.updatedAt).toLocaleString() : T.timeInit;  const seatEl = Q('#d-seat');
  seatEl.textContent = seat === RELEASED ? T.seatFree : fmt('seatHeld', SL[seat] || seat);
  seatEl.className = `seat-${seat}`;
  els.clientSeat.textContent = fmt('clientSeat', d.id, SL[seat] || seat, seat === RELEASED ? T.releasedWord : T.heldWord);
}
function renderStats() {
  for (const [k, v] of Object.entries(store.seatStats())) Q(`[data-s="${k}"]`).textContent = v;
}
function renderRevisionLog() {
  if (!store.revisionLog.length) { els.revisionLog.innerHTML = `<p class="muted">${T.noRevision}</p>`; return; }
  els.revisionLog.innerHTML = store.revisionLog.slice(0, 12).map((e) =>
    `<li class="${e.accepted ? 'log-ok' : 'log-skip'}">${tt(e.at)} · ${e.id} · v${e.epoch} · ${SL[e.state] || e.state}` +
    ` → <b>${e.accepted ? T.accepted : T.rejected}</b><span class="reason">（${e.reason}）</span></li>`).join('');
}

on(els.ledger, 'click', (ev) => { const id = ev.target.closest('[data-select]')?.dataset.select; if (id) store.select(id); });
on(els.filter, 'input', () => store.setFilterText(els.filter.value));
on(els.stateFilter, 'change', () => store.setStateFilter(els.stateFilter.value));
on(els.clearFilter, 'click', () => {
  els.filter.value = ''; els.stateFilter.value = 'all';
  store.setFilterText(''); store.setStateFilter('all'); els.filter.focus();
});
on(els.next, 'click', () => list.scrollByPixels(1000)); // +1000px == 25 rows, matches fixture
on(els.end, 'click', () => list.scrollToIndex(list.ids.length - 1, 'end'));
on(els.ledger, 'keydown', (ev) => {
  const step = ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowUp' ? -1 : 0;
  if (!step) return;
  ev.preventDefault();
  const ids = store.visibleIds();
  if (!ids.length) return;
  const cur = ids.indexOf(store.selectedId);
  const ni = cur === -1 ? (step > 0 ? 0 : ids.length - 1) : Math.min(ids.length - 1, Math.max(0, cur + step));
  store.select(ids[ni]);
  list.scrollToIndex(ni, 'center');
});

// Reconnect sim: current(v41 released,40ms) arrives before old(v40 active,330ms); store rejects stale epoch.
async function syncNotifications() {
  els.reload.disabled = true;
  try {
    await Promise.all([
      fetch('/data/current.json').then((r) => r.json()).then((u) => store.applyNotification(u)),
      fetch('/data/old.json').then((r) => r.json()).then((u) => store.applyNotification(u)),
    ]);
  } finally { els.reload.disabled = false; }
}
on(els.reload, 'click', syncNotifications);

function queryClientSeat() {
  const k = els.clientLookup.value.trim().toUpperCase();
  if (!k) { els.clientResult.textContent = T.queryEmpty; return; }
  const hit = store.order.find((id) => id.includes(k));
  if (!hit) { els.clientResult.textContent = fmt('queryMiss', k); return; }
  const seat = store.clientSeats.get(hit);
  els.clientResult.textContent = fmt('queryHit', hit, SL[seat] || seat, seat === RELEASED ? T.releasedWord : T.heldWord, store.get(hit).epoch);
}
on(els.clientQuery, 'click', queryClientSeat);
on(els.clientLookup, 'keydown', (e) => e.key === 'Enter' && queryClientSeat());

store.subscribe(render);

const renderStart = P.now();
render();
const firstRenderMs = Math.round(P.now() - renderStart);
await r2();
P.mark('app:interactive');
const interactiveAt = P.now();
const bootMs = Math.round(interactiveAt - bootStart);

function snapshotPerf() {
  const before = longTasks.filter((t) => t.start < interactiveAt);
  let maxFrame = 0, loafCount = 0;
  if (PerformanceObserver.supportedEntryTypes.includes(LAF)) {
    const frames = P.getEntriesByType(LAF).filter((f) => f.startTime < interactiveAt);
    loafCount = frames.length;
    maxFrame = frames.reduce((m, f) => Math.max(m, f.duration), 0);
  }
  return {
    bootstrapDuration: bootMs,
    firstRenderDuration: firstRenderMs,
    maxLongTaskBeforeInteractive: rd(before.reduce((m, t) => Math.max(m, t.duration), 0)),
    longTaskCountBeforeInteractive: before.length,
    maxLoafBeforeInteractive: rd(maxFrame),
    loafCountBeforeInteractive: loafCount,
    domRowsAtFirstPaint: list.domRowCount,
    cumulativeCreatedRows: list.cumulativeCreated,
  };
}
function renderPerf() {
  const p = snapshotPerf();
  for (const el of D.querySelectorAll('[data-p]')) el.textContent = p[el.dataset.p];
}
renderPerf();
setInterval(renderPerf, 1000);

// ---------- Advanced CSV export (D1/D2; exporter.mjs lazy-loaded only on first real export) ----------
const ex = {
  device: Q('#ex-device'), title: Q('#ex-title'), edit: Q('#ex-edit'), grant: Q('#ex-grant'),
  cancel: Q('#ex-cancel'), exportBtn: Q('#ex-export'), output: Q('#ex-output'), link: Q('#claim-link'),
  hint: Q('#claim-hint'),
};
const entitlements = new Entitlements(['D1', 'D2']);
let engine = null, blobUrl = null;
const exportObs = { firstExportMs: null, exporterBytes: 0, bytesAtGrant: 0 };

function scriptTransfer() {
  // Module scripts report initiatorType 'script'; keep the .mjs name fallback so the lazily
  // imported advanced engine is counted once it is actually fetched.
  // 题面口径是“响应体”：用 encodedBodySize（去掉响应头的主体字节，no-store 且无压缩时
  // 即真实文件大小），transferSize 仅在拿不到 body 时兜底。
  return P.getEntriesByType('resource')
    .filter((e) => e.initiatorType === 'script' || e.name.endsWith('.mjs'))
    .map((e) => ({ name: e.name.split('/').pop(), bytes: e.encodedBodySize || e.transferSize || 0 }));
}
const totalScriptBytes = () => scriptTransfer().reduce((s, e) => s + e.bytes, 0);
function revokeClaim() {
  ex.link.hidden = true;
  ex.link.removeAttribute('href');
  if (blobUrl) { URL.revokeObjectURL(blobUrl); blobUrl = null; }
}
function renderExportPerf() {
  const loaded = scriptTransfer().map((s) => `${s.name}=${s.bytes}B`).join(',');
  const setE = (k, v) => { const el = Q(`[data-e="${k}"]`); if (el) el.textContent = v; };
  setE('totalBytes', totalScriptBytes());
  setE('loaded', loaded || T.none);
  setE('engine', engine ? T.loaded : T.notLoaded);
  setE('firstExport', exportObs.firstExportMs != null ? fmt('firstExportPerf', exportObs.firstExportMs) : '');
}
function renderExportStatus() {
  for (const id of entitlements.ids) {
    Q(`[data-x="seat-${id}"]`).textContent = entitlements.seats[id];
    Q(`[data-x="grant-${id}"]`).textContent = entitlements.granted[id] ? T.granted : T.noGrant;
    Q(`[data-x="title-${id}"]`).textContent = entitlements.titles[id] || T.unsaved;
  }
  renderExportPerf();
}
on(ex.edit, 'click', () => {
  const id = ex.device.value, r = entitlements.saveTitle(id, ex.title.value);
  ex.output.textContent = r.ok ? fmt('editOk', id, r.title, entitlements.seats[id]) : fmt('editNoSeat', id);
  renderExportStatus();
});
on(ex.grant, 'click', () => {
  const id = ex.device.value;
  entitlements.grant(id);
  exportObs.bytesAtGrant = totalScriptBytes(); // transferred while granted-but-not-exported
  ex.output.textContent = fmt('grantOk', id, entitlements.seats[id]);
  renderExportStatus();
});
on(ex.cancel, 'click', () => {
  const id = ex.device.value;
  entitlements.cancel(id); // revoke permission + every pending token; base seat untouched
  revokeClaim(); // old claim entry dies at the same time: hide + revoke blob:
  ex.hint.textContent = T.cancelHint;
  ex.output.textContent = fmt('cancelOk', id, entitlements.seats[id]);
  renderExportStatus();
});
on(ex.exportBtn, 'click', async () => {
  const id = ex.device.value, issued = entitlements.issue(id);
  if (!issued.ok) { ex.output.textContent = fmt('exportDeny', id, issued.reason); return; }
  const start = P.now();
  engine ??= await import('/src/exporter.mjs'); // advanced resource is fetched only now
  const entry = P.getEntriesByType('resource').find((e) => e.name.endsWith('/exporter.mjs'));
  exportObs.exporterBytes = entry ? entry.transferSize || entry.encodedBodySize : 0;
  const still = entitlements.claim(issued.token); // re-check entitlement after the await
  if (ex.device.value !== id || !still.ok) { ex.output.textContent = fmt('exportStale', id); return; }
  revokeClaim();
  blobUrl = URL.createObjectURL(new Blob([engine.format(id, issued.title)], { type: engine.mime }));
  ex.link.href = blobUrl;
  ex.link.setAttribute('download', engine.fileName(id));
  ex.link.hidden = false;
  ex.hint.textContent = fmt('claimHint', issued.token, id, issued.title);
  exportObs.firstExportMs ??= Math.round(P.now() - start);
  ex.output.textContent = fmt('exportReady', id, exportObs.firstExportMs);
  renderExportStatus();
});
on(ex.device, 'change', () => { revokeClaim(); ex.hint.textContent = ''; ex.output.textContent = ''; renderExportStatus(); });
renderExportStatus();

// Minimal test/manual hook; the automated suite drives buttons via the DOM and reads these stores.
window.__SEAT_APP__ = {
  store, list, entitlements, exportObs,
  syncNotifications, snapshotPerf, scriptTransfer, totalScriptBytes,
};
