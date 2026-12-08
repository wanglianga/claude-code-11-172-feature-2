/*
 * 真实浏览器端到端复验（Playwright + 预装 Chromium）。
 * 运行：NODE_PATH=/opt/node-22/lib/node_modules node tests/run-browser-tests.cjs
 *
 * 覆盖题面（172-2 高级 CSV 导出）全部要点：
 *  P0 冷开后保存第一条基础编辑，待传输稳定，实际加载的脚本响应体合计 ≤ 12KiB，
 *     且基础编辑/获批路径都不下载高级资源 exporter.mjs（懒加载隔离）
 *  P1 D1 保存标题“测试”→获批→实际下载 CSV，文件内容对应 D1 与已保存标题
 *  P2 D2 单独获批→生成可领取文件→取消高级：旧领取入口同时失效、令牌被吊销、再次导出被拒绝
 *  P3 D2 取消后仍能保存基础编辑；切回 D1 仍可导出（升级/取消均不改基础编辑资格，席位恒为 1）
 *  P4 三类用户：只编辑 / 获批后立即首次导出 / 获批后离开不导出
 *     记录“获批但未导出”的实际传输量、首次导出“点击→可领取”耗时
 *  R  父任务回归：虚拟滚动 DOM≤100、对象池复用、键盘浏览、筛选不动席位、逆序通知拒绝、客户端席位
 *
 * 产物：tests/report.json（结构化观测）、tests/screenshots/（取消前后等截图）、
 *       tests/downloads/（真实下载的 CSV 原件）。
 */
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.resolve(__dirname, '..');
const SHOT_DIR = path.join(__dirname, 'screenshots');
const DL_DIR = path.join(__dirname, 'downloads');
fs.mkdirSync(SHOT_DIR, { recursive: true });
fs.mkdirSync(DL_DIR, { recursive: true });
const NODE = '/opt/node-22/bin/node';
const LAUNCH_ARGS = ['--no-sandbox', '--disable-dev-shm-usage'];
const BUDGET = 12 * 1024;

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer() {
  const port = 8123;
  const child = spawn(NODE, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 40; i += 1) {
    try {
      const r = await fetch(base + '/healthz');
      if (r.ok) break;
    } catch { /* 等待启动 */ }
    await sleep(150);
  }
  return { child, base };
}
function stop(child) { try { child.kill('SIGTERM'); } catch { /* noop */ } }

// 全新上下文：禁用缓存 + 捕获每条脚本响应的真实响应体字节
async function newPage(browser, capture) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  await context.route('**/*', (route) => route.continue({ headers: { ...route.request().headers(), 'Cache-Control': 'no-cache' } }));
  const page = await context.newPage();
  const scripts = [];
  page.on('response', async (resp) => {
    if (resp.request().resourceType() !== 'script') return;
    const body = await resp.body().catch(() => Buffer.alloc(0));
    const rec = { url: resp.url().split('/').pop(), status: resp.status(), bytes: body.length };
    scripts.push(rec);
    capture?.(rec);
  });
  return { context, page, scripts };
}
const sumBytes = (scripts) => scripts.reduce((s, r) => s + r.bytes, 0);
const app = (page) => page.evaluate(() => window.__SEAT_APP__);

async function runExportScenario(browser, base, report) {
  console.log('\n=== P0-P3. 高级 CSV 导出主流程（真实下载 + 取消前后观测）===');
  const { context, page, scripts } = await newPage(browser);
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SEAT_APP__);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  // ---------- P0 冷开 + 第一条基础编辑：脚本预算与懒加载隔离 ----------
  await page.selectOption('#ex-device', 'D1');
  await page.fill('#ex-title', '测试');
  await page.click('#ex-edit'); // 第一条基础编辑
  await sleep(120); // 待该次操作的传输稳定（基础编辑本就不发起任何脚本请求）
  const coldScripts = scripts.map((s) => ({ ...s }));
  const coldBytes = sumBytes(coldScripts);
  const inPageBytes = await page.evaluate(() => window.__SEAT_APP__.totalScriptBytes());
  const exporterNotLoadedCold = !coldScripts.some((s) => s.url.includes('exporter.mjs'));
  report.coldOpen = { scripts: coldScripts, networkBytes: coldBytes, inPagePerfBytes: inPageBytes, budget: BUDGET };
  check('P0a 冷开+首编后实际加载的脚本响应体合计 ≤ 12KiB', coldBytes <= BUDGET, `${coldBytes}B（网络抓包）/ 页面 Performance API ${inPageBytes}B`);
  check('P0b 页面内 Performance API 口径同样 ≤ 12KiB', inPageBytes <= BUDGET, `${inPageBytes}B`);
  check('P0c 冷开只有一个核心脚本 app.min.js，无高级资源', coldScripts.length === 1 && coldScripts[0].url === 'app.min.js', coldScripts.map((s) => s.url).join(','));
  check('P0d 基础编辑未触发 exporter.mjs 下载（懒加载隔离）', exporterNotLoadedCold, 'exporter 未加载');
  const engineStateCold = await page.evaluate(() => !performance.getEntriesByType('resource').some((e) => e.name.includes('exporter.mjs')));
  check('P0e 资源时序里也没有 exporter.mjs', engineStateCold);
  await page.screenshot({ path: path.join(SHOT_DIR, '10-cold-open-first-edit.png') });

  // ---------- P1 D1：保存“测试” → 获批 → 实际下载 CSV ----------
  await page.selectOption('#ex-device', 'D1');
  await page.fill('#ex-title', '测试');
  await page.click('#ex-edit');
  const d1TitleSaved = await page.evaluate(() => window.__SEAT_APP__.entitlements.titles.D1);
  check('P1a D1 基础保存标题“测试”成功', d1TitleSaved === '测试', `titles.D1=${d1TitleSaved}`);

  // 获批但不导出：记录此时的实际脚本传输量
  await page.click('#ex-grant');
  await sleep(80);
  const grantedNotExportedBytes = await page.evaluate(() => window.__SEAT_APP__.exportObs.bytesAtGrant);
  const exporterStillAbsentAfterGrant = !scripts.some((s) => s.url.includes('exporter.mjs'));
  report.d1GrantedNotExported = { scriptBytes: grantedNotExportedBytes, exporterLoaded: false };
  check('P1b 获批本身不下载高级资源', exporterStillAbsentAfterGrant, `获批未导出时脚本传输=${grantedNotExportedBytes}B`);
  check('P1c 升级不改变基础席位（D1 仍 1 席）', await page.evaluate(() => window.__SEAT_APP__.entitlements.seats.D1) === 1);

  // 首次导出：点击 → 可领取，记录耗时（含 180ms 高级资源下载）
  const scriptsBeforeExport = scripts.length;
  const clickAt = Date.now();
  await page.click('#ex-export');
  await page.waitForSelector('#claim-link:not([hidden])', { timeout: 5000 });
  const wallReadyMs = Date.now() - clickAt;
  const firstExportMs = await page.evaluate(() => window.__SEAT_APP__.exportObs.firstExportMs);
  const exporterRec = scripts.find((s) => s.url.includes('exporter.mjs'));
  report.d1FirstExport = {
    clickToReadyPageMs: firstExportMs,
    clickToReadyWallMs: wallReadyMs,
    exporter: exporterRec,
    newScriptRequests: scripts.length - scriptsBeforeExport,
  };
  check('P1d 首次导出时才下载 exporter.mjs（且仅这一条新脚本请求）',
    !!exporterRec && scripts.length - scriptsBeforeExport === 1,
    `exporter=${exporterRec ? exporterRec.bytes + 'B' : '缺失'}，新增脚本请求=${scripts.length - scriptsBeforeExport}`);
  check('P1e 记录首次导出点击→可领取耗时', firstExportMs > 0 && wallReadyMs > 0,
    `页面口径 ${firstExportMs}ms，外挂墙钟 ${wallReadyMs}ms（含 180ms 模拟延迟）`);

  // 真实下载 CSV 并核验内容对应 D1 与标题“测试”
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#claim-link'),
  ]);
  const d1File = path.join(DL_DIR, download.suggestedFilename());
  await download.saveAs(d1File);
  const d1Csv = fs.readFileSync(d1File, 'utf8');
  report.d1Download = { filename: download.suggestedFilename(), path: path.relative(ROOT, d1File), content: d1Csv };
  check('P1f 真实下载的 CSV 文件名对应 D1', /D1/.test(download.suggestedFilename()), download.suggestedFilename());
  check('P1g CSV 内容包含设备 D1', d1Csv.includes('D1'), JSON.stringify(d1Csv));
  check('P1h CSV 内容包含已保存标题“测试”', d1Csv.includes('测试'), JSON.stringify(d1Csv));
  check('P1i CSV 含表头且为两行数据结构', d1Csv.includes('device') && d1Csv.trim().split(/\r?\n/).length === 2, JSON.stringify(d1Csv));
  await page.screenshot({ path: path.join(SHOT_DIR, '11-d1-export-ready.png') });

  // ---------- P2 D2：单独获批 → 生成可领取文件 → 取消高级 ----------
  await page.selectOption('#ex-device', 'D2');
  await page.waitForFunction(() => document.querySelector('#claim-link').hidden === true);
  await page.fill('#ex-title', 'D2标题');
  await page.click('#ex-edit');
  await page.click('#ex-grant');
  const d2GrantedIndependently = await page.evaluate(() => ({ d1: window.__SEAT_APP__.entitlements.granted.D1, d2: window.__SEAT_APP__.entitlements.granted.D2 }));
  check('P2a D2 单独获批且不影响 D1 的高级权限', d2GrantedIndependently.d1 === true && d2GrantedIndependently.d2 === true, JSON.stringify(d2GrantedIndependently));

  await page.click('#ex-export');
  await page.waitForSelector('#claim-link:not([hidden])');
  const d2TokenBefore = await page.evaluate(() => Object.keys(window.__SEAT_APP__.entitlements.tokens).pop());
  const d2BlobBefore = await page.getAttribute('#claim-link', 'href');
  const beforeCancel = await page.evaluate(() => ({
    hidden: document.querySelector('#claim-link').hidden,
    hasHref: document.querySelector('#claim-link').hasAttribute('href'),
    granted: window.__SEAT_APP__.entitlements.granted.D2,
    seats: window.__SEAT_APP__.entitlements.seats.D2,
  }));
  report.d2BeforeCancel = { ...beforeCancel, token: d2TokenBefore, blob: d2BlobBefore };
  check('P2b 取消前 D2 领取入口有效（可见且有 blob 地址）', beforeCancel.hidden === false && !!d2BlobBefore, JSON.stringify(beforeCancel));
  await page.screenshot({ path: path.join(SHOT_DIR, '12-d2-before-cancel.png') });

  // 取消高级
  await page.click('#ex-cancel');
  await sleep(80);
  const afterCancel = await page.evaluate(() => {
    const link = document.querySelector('#claim-link');
    return {
      hidden: link.hidden,
      hasHref: link.hasAttribute('href'),
      granted: window.__SEAT_APP__.entitlements.granted.D2,
      seats: window.__SEAT_APP__.entitlements.seats.D2,
      tokenCount: window.__SEAT_APP__.entitlements.tokens.size,
    };
  });
  // 旧令牌应被吊销
  const oldTokenVerdict = await page.evaluate((tok) => window.__SEAT_APP__.entitlements.claim(tok), d2TokenBefore);
  // 旧 blob: 地址应已被撤销，再次 fetch 必须失败
  const oldBlobFetch = await page.evaluate(async (href) => {
    try { await (await fetch(href)).text(); return 'FETCH_OK'; }
    catch { return 'FETCH_REJECTED'; }
  }, d2BlobBefore);
  report.d2AfterCancel = {
    hidden: afterCancel.hidden, hasHref: afterCancel.hasHref, granted: afterCancel.granted,
    seats: afterCancel.seats, oldTokenVerdict, oldBlobFetch,
  };
  check('P2c 取消后旧领取入口同时失效（隐藏且无 href）', afterCancel.hidden === true && afterCancel.hasHref === false, JSON.stringify({ hidden: afterCancel.hidden, hasHref: afterCancel.hasHref }));
  check('P2d 取消后旧令牌被吊销，claim 被拒绝', oldTokenVerdict.ok === false, JSON.stringify(oldTokenVerdict));
  check('P2e 取消后旧 blob: 地址已撤销，再次读取被拒绝', oldBlobFetch === 'FETCH_REJECTED', oldBlobFetch);
  check('P2f 取消不改变 D2 基础席位（仍 1 席）', afterCancel.seats === 1, `seats.D2=${afterCancel.seats}`);
  await page.screenshot({ path: path.join(SHOT_DIR, '13-d2-after-cancel.png') });

  // 再次导出必须被拒绝
  const tokenCountBefore = await page.evaluate(() => window.__SEAT_APP__.entitlements.tokens.size);
  await page.click('#ex-export');
  await sleep(60);
  const denyText = await page.textContent('#ex-output');
  const linkStillHidden = await page.evaluate(() => document.querySelector('#claim-link').hidden);
  const tokenCountAfter = await page.evaluate(() => window.__SEAT_APP__.entitlements.tokens.size);
  report.d2ReexportDenied = { output: denyText, linkHidden: linkStillHidden, tokensBefore: tokenCountBefore, tokensAfter: tokenCountAfter };
  check('P2g 取消后再次导出被拒绝（不签发新令牌、领取入口仍隐藏）',
    /拒绝/.test(denyText) && linkStillHidden === true && tokenCountAfter === tokenCountBefore, denyText);

  // ---------- P3 取消后 D2 仍可基础编辑；切回 D1 仍可导出 ----------
  await page.fill('#ex-title', 'D2再编辑');
  await page.click('#ex-edit');
  const d2ReEdit = await page.evaluate(() => window.__SEAT_APP__.entitlements.titles.D2);
  check('P3a D2 取消高级后仍能保存基础编辑', d2ReEdit === 'D2再编辑', `titles.D2=${d2ReEdit}`);

  await page.selectOption('#ex-device', 'D1');
  await page.click('#ex-export');
  await page.waitForSelector('#claim-link:not([hidden])', { timeout: 5000 });
  const d1ReExport = await page.evaluate(() => {
    const link = document.querySelector('#claim-link');
    return { hidden: link.hidden, download: link.getAttribute('download'), granted: window.__SEAT_APP__.entitlements.granted.D1 };
  });
  const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('#claim-link')]);
  const d1SecondFile = path.join(DL_DIR, 'd1-reexport-' + dl2.suggestedFilename());
  await dl2.saveAs(d1SecondFile);
  const d1SecondCsv = fs.readFileSync(d1SecondFile, 'utf8');
  report.d1ReExport = { ...d1ReExport, filename: dl2.suggestedFilename(), content: d1SecondCsv };
  check('P3b 切回 D1 仍可导出并再次下载', d1ReExport.hidden === false && d1SecondCsv.includes('D1') && d1SecondCsv.includes('测试'),
    `download=${d1ReExport.download}，内容=${JSON.stringify(d1SecondCsv)}`);
  check('P3c 全程 D1/D2 基础席位始终各 1 席',
    await page.evaluate(() => {
      const s = window.__SEAT_APP__.entitlements.seats;
      return s.D1 === 1 && s.D2 === 1;
    }));
  await page.screenshot({ path: path.join(SHOT_DIR, '14-d1-still-exportable.png') });

  await context.close();
}

async function runUserPatterns(browser, base, report) {
  console.log('\n=== P4. 三类用户当天行为（独立全新上下文）===');
  report.userPatterns = {};

  // 模式一：当天只编辑，不获批、不导出
  {
    const { context, page, scripts } = await newPage(browser);
    await page.goto(base, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__SEAT_APP__);
    await page.fill('#ex-title', '仅编辑');
    await page.click('#ex-edit');
    await sleep(100);
    const bytes = sumBytes(scripts);
    const noExporter = !scripts.some((s) => s.url.includes('exporter.mjs'));
    report.userPatterns.editOnly = { scriptBytes: bytes, exporterLoaded: !noExporter, scripts: scripts.map((s) => s.url) };
    check('P4-1 只编辑用户：全程无高级资源，脚本传输即冷开核心', noExporter && bytes <= BUDGET, `${bytes}B`);
    await context.close();
  }

  // 模式二：获批后立刻做第一次导出
  {
    const { context, page, scripts } = await newPage(browser);
    await page.goto(base, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__SEAT_APP__);
    await page.click('#ex-edit');
    await page.click('#ex-grant');
    const grantedBytes = await page.evaluate(() => window.__SEAT_APP__.exportObs.bytesAtGrant);
    const t0 = Date.now();
    await page.click('#ex-export');
    await page.waitForSelector('#claim-link:not([hidden])', { timeout: 5000 });
    const wall = Date.now() - t0;
    const pageMs = await page.evaluate(() => window.__SEAT_APP__.exportObs.firstExportMs);
    const exporter = scripts.find((s) => s.url.includes('exporter.mjs'));
    report.userPatterns.grantThenExport = {
      grantedNotExportedBytes: grantedBytes,
      firstExportPageMs: pageMs,
      firstExportWallMs: wall,
      exporterBytes: exporter?.bytes || 0,
    };
    check('P4-2 获批即导出：记录点击→可领取耗时，且高级资源此时才加载',
      pageMs > 0 && !!exporter, `页面 ${pageMs}ms / 墙钟 ${wall}ms，exporter=${exporter?.bytes}B`);
    await context.close();
  }

  // 模式三：获批后离开，不导出
  {
    const { context, page, scripts } = await newPage(browser);
    await page.goto(base, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__SEAT_APP__);
    await page.click('#ex-edit');
    await page.click('#ex-grant');
    await sleep(120); // 模拟停留后离开，期间不导出
    const grantedNotExported = await page.evaluate(() => ({
      bytes: window.__SEAT_APP__.exportObs.bytesAtGrant,
      exporterLoaded: performance.getEntriesByType('resource').some((e) => e.name.includes('exporter.mjs')),
    }));
    const netNoExporter = !scripts.some((s) => s.url.includes('exporter.mjs'));
    report.userPatterns.grantThenLeave = {
      grantedNotExportedBytes: grantedNotExported.bytes,
      exporterLoaded: grantedNotExported.exporterLoaded,
      netNoExporter,
    };
    check('P4-3 获批后离开不导出：记录获批未导出传输量，且高级资源始终不加载',
      !grantedNotExported.exporterLoaded && netNoExporter,
      `获批但未导出实际传输=${grantedNotExported.bytes}B（仅冷开核心，无 exporter）`);
    await context.close();
  }
}

async function runRegression(browser, base, report) {
  console.log('\n=== R. 父任务能力回归（虚拟滚动 / 逆序通知 / 席位）===');
  const { context, page } = await newPage(browser);
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__SEAT_APP__);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  const domRows = () => page.$$eval('#ledger .device', (els) => els.length);
  check('R1 冷开首屏 DOM 设备行 ≤ 100', await domRows() <= 100, `实际 ${await domRows()} 行`);
  check('R2 首屏计数 2400 台', (await page.textContent('#count')).includes('2400'), await page.textContent('#count'));

  const before = await page.evaluate(() => ({ top: window.__SEAT_APP__.list.container.scrollTop, created: window.__SEAT_APP__.list.cumulativeCreated }));
  await page.click('#next');
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  const after = await page.evaluate(() => ({
    top: window.__SEAT_APP__.list.container.scrollTop,
    dom: window.__SEAT_APP__.list.domRowCount,
    created: window.__SEAT_APP__.list.cumulativeCreated,
    pool: window.__SEAT_APP__.list.poolSize,
  }));
  check('R3 “下一批”向后滚动且 DOM 行 ≤ 100', after.top > before.top && after.dom <= 100, `top ${before.top}→${after.top}，DOM=${after.dom}`);

  await page.evaluate(() => window.__SEAT_APP__.list.scrollToIndex(2399, 'end'));
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  const endState = await page.evaluate(() => ({
    created: window.__SEAT_APP__.list.cumulativeCreated,
    dom: window.__SEAT_APP__.list.domRowCount,
    pool: window.__SEAT_APP__.list.poolSize,
  }));
  check('R4 滚完全部 2400 台累计新建行 < 100（对象池复用）', endState.created < 100 && endState.dom <= 100, JSON.stringify(endState));

  await page.click('#end');
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  const renderedHasLast = await page.$$eval('#ledger .device', (els) => els.some((el) => el.dataset.row === 'D2400'));
  check('R5 “跳到末尾”可达 D2400', renderedHasLast);

  await page.click('#ledger');
  for (let i = 0; i < 8; i += 1) await page.keyboard.press('ArrowUp');
  const kbSelected = await page.evaluate(() => window.__SEAT_APP__.store.selectedId);
  check('R6 键盘 ↑ 可选中设备', !!kbSelected, `选中 ${kbSelected}`);

  await page.fill('#find', 'D2399');
  await page.waitForFunction(() => document.querySelectorAll('#ledger .device').length === 1);
  await page.click('[data-select="D2399"]');
  await page.click('#reload');
  await page.waitForFunction(() => window.__SEAT_APP__.store.revisionLog.length >= 2, null, { timeout: 5000 });
  await sleep(100);
  const notify = await page.evaluate(() => {
    const d = window.__SEAT_APP__.store.get('D2399');
    const log = window.__SEAT_APP__.store.revisionLog;
    return {
      state: d.state, epoch: d.epoch,
      acceptedV41: log.some((e) => e.epoch === 41 && e.accepted),
      rejectedV40: log.some((e) => e.epoch === 40 && !e.accepted),
    };
  });
  check('R7 逆序通知：v41 接受、v40 拒绝，状态保持 released v41',
    notify.state === 'released' && notify.epoch === 41 && notify.acceptedV41 && notify.rejectedV40, JSON.stringify(notify));

  const statsFiltered = await page.evaluate(() => {
    const app = window.__SEAT_APP__;
    app.store.setFilterText('inactive-no-match-xyz');
    const s1 = app.store.seatStats();
    app.store.setFilterText('');
    const s2 = app.store.seatStats();
    return { s1, s2, seats: app.store.clientSeats.size };
  });
  check('R8 筛选/筛掉全部不改实际席位（恒 2400）',
    JSON.stringify(statsFiltered.s1) === JSON.stringify(statsFiltered.s2) && statsFiltered.seats === 2400,
    JSON.stringify(statsFiltered.s1));

  await page.fill('#client-lookup', 'D2399');
  await page.click('#client-query');
  const clientText = await page.textContent('#client-result');
  check('R9 客户端模拟体现确认后席位（已释放）', clientText.includes('D2399') && /释放|released/i.test(clientText), clientText);
  report.regression = { endState, notify, stats: statsFiltered.s2 };
  await page.screenshot({ path: path.join(SHOT_DIR, '15-regression.png') });
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ args: LAUNCH_ARGS });
  const server = await startServer();
  const report = { generatedAt: new Date().toISOString(), budgetBytes: BUDGET };
  try {
    await runExportScenario(browser, server.base, report);
    await runUserPatterns(browser, server.base, report);
    await runRegression(browser, server.base, report);
  } catch (err) {
    console.error('测试执行异常：', err);
    report.error = String(err && err.stack ? err.stack : err);
  } finally {
    stop(server.child);
    await browser.close();
  }
  const failed = results.filter((r) => !r.ok);
  const summary = { ...report, passed: results.length - failed.length, failed: failed.length, checks: results };
  fs.writeFileSync(path.join(__dirname, 'report.json'), JSON.stringify(summary, null, 2));
  console.log(`\n合计 ${results.length} 项：通过 ${results.length - failed.length}，失败 ${failed.length}`);
  console.log('报告 tests/report.json，截图 tests/screenshots/，真实下载 tests/downloads/');
  process.exitCode = failed.length || report.error ? 1 : 0;
})();
