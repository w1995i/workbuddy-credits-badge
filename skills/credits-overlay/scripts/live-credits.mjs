// 实时积分轮询器：常驻一个无头 Chrome（复用已登录 profile），
// 在页面上下文里 POST /billing/meter/get-user-resource-summary，
// 每 LIVE_MS 写一次 state.json，供界面胶囊即时显示。
//
// 为什么在页面里 fetch：接口鉴权不是普通 Cookie，Node 直接请求会 401；
// 在 www.workbuddy.cn 源里 fetch 才能通过（已实测 200）。
//
// 用法：node live-credits.mjs       常驻轮询（默认 5 秒）
//       WB_LIVE_MS=3000 node live-credits.mjs

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const DIR = path.join(HOME, '.workbuddy-credit-widget');
const STATE = path.join(DIR, 'state.json');
const LOG = path.join(DIR, 'live.log');
const PROFILE = path.join(DIR, 'profile');
const PAGE_URL = 'https://www.workbuddy.cn/profile/plans-usage';
const API = '/billing/meter/get-user-resource-summary';
const LIVE_MS = Number(process.env.WB_LIVE_MS) || 5000;
const LOCK_PORT = Number(process.env.WB_LIVE_LOCK_PORT) || 9335;

fs.mkdirSync(DIR, { recursive: true });

function log(...a) {
    const line = `[${new Date().toISOString()}] ${a.join(' ')}\n`;
    try { fs.appendFileSync(LOG, line); } catch (e) {}
}

function writeState(obj) {
    try {
        const tmp = STATE + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
        fs.renameSync(tmp, STATE);
    } catch (e) { log('state write fail', e.message); }
}

function readState() {
    try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch (e) { return null; }
}

// 单实例：被占则退出（由 agent-loop 负责重启，不会重复拉起）
const lock = net.createServer((s) => { try { s.destroy(); } catch (e) {} });
lock.on('error', (e) => { log(`lock ${LOCK_PORT} busy (${e.code}) -> exit`); process.exit(0); });
lock.listen(LOCK_PORT, '127.0.0.1', () => log(`live start pid=${process.pid} interval=${LIVE_MS}ms`));

let chromium = null;
let ctx = null;
let page = null;

async function ensurePage() {
    if (!chromium) {
        const mod = await import('playwright-core');
        chromium = mod.chromium;
    }
    if (ctx) {
        try { if (page && !page.isClosed()) return page; } catch (e) {}
    }
    if (ctx) { try { await ctx.close(); } catch (e) {} }
    ctx = await chromium.launchPersistentContext(PROFILE, {
        channel: 'chrome',
        headless: true,
        viewport: { width: 1280, height: 900 },
        locale: 'zh-CN',
        args: ['--no-first-run', '--no-default-browser-check', '--disable-blink-features=AutomationControlled'],
    });
    page = ctx.pages()[0] || (await ctx.newPage());
    await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((e) => log('goto fail', e.message));
    await page.waitForTimeout(800);
    log('browser ready', page.url());
    return page;
}

const PARSE = `async () => {
  const r = await fetch(${JSON.stringify(API)}, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    credentials: 'include'
  });
  const t = await r.text();
  return { s: r.status, t };
}`;

function parseBody(text) {
    let j = null;
    try { j = JSON.parse(text); } catch (e) { return null; }
    const d = (j && j.data) || {};
    const credits = Number(d.TotalCredits);
    if (!Number.isFinite(credits)) return null;
    let total = 0;
    const packs = Array.isArray(d.Packages) ? d.Packages : [];
    for (const p of packs) {
        const c = Number(p && p.CycleTotalCapacity);
        if (Number.isFinite(c)) total += c;
    }
    return { credits, total };
}

let fails = 0;
let lastSig = '';

async function tick() {
    const p = await ensurePage();
    const out = await p.evaluate(eval(`(${PARSE})`));
    if (!out || out.s !== 200) {
        fails += 1;
        log(`http ${out && out.s} fails=${fails}`);
        if (fails >= 3) {
            // 登录态可能失效：给出可点击登录的状态，并尝试重新加载页面
            const st = readState();
            writeState({ status: 'auth', credits: st && st.credits, total: st && st.total, unit: '积分', updatedAt: Date.now(), msg: '登录态失效，点击胶囊登录' });
            await p.goto(PAGE_URL, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
            fails = 0;
        }
        return;
    }
    fails = 0;
    const v = parseBody(out.t);
    if (!v) { log('parse fail'); return; }
    const credits = Math.round(v.credits * 100) / 100;
    const total = Math.round(v.total);
    const sig = `${credits}|${total}`;
    // 每次都写：state 是唯一事实来源，外部改动 5 秒内被真实值覆盖
    writeState({ status: 'ok', credits, total, unit: '积分', updatedAt: Date.now(), msg: '' });
    if (sig !== lastSig) {
        lastSig = sig;
        log(`credits=${credits} total=${total}`);
    }
}

(async function loop() {
    for (;;) {
        const t0 = Date.now();
        try {
            await tick();
        } catch (e) {
            log('tick err', String(e && e.message).slice(0, 160));
            try { if (ctx) await ctx.close(); } catch (e2) {}
            ctx = null; page = null;
            await new Promise((r) => setTimeout(r, 3000));
        }
        const wait = Math.max(500, LIVE_MS - (Date.now() - t0));
        await new Promise((r) => setTimeout(r, wait));
    }
})();
