// WorkBuddy 积分读取器
// 通过已安装的 Chrome（playwright-core + channel=chrome）打开网页版个人中心，
// 从页面接口响应 / 页面文本中提取「剩余积分」，写入 state.json 供悬浮窗显示。
//
// 用法：
//   node fetch-credits.mjs --once        读取一次（未登录时自动弹出浏览器让你登录）
//   node fetch-credits.mjs --login       强制打开浏览器窗口（用于登录 / 排查）
//   node fetch-credits.mjs              常驻，每 5 分钟刷新一次
//   可选：--interval=秒  --url=自定义页面

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HOME = os.homedir();
const DIR = path.join(HOME, '.workbuddy-credit-widget');
const STATE = path.join(DIR, 'state.json');
const DEBUG = path.join(DIR, 'debug.json');
const LOG = path.join(DIR, 'log.txt');
const PROFILE = path.join(DIR, 'profile');

const argv = process.argv.slice(2);
const ONCE = argv.includes('--once');
const FORCE_LOGIN = argv.includes('--login');
const INTERVAL = Number((argv.find((a) => a.startsWith('--interval=')) || '').split('=')[1]) || 300;
const PAGE_URL = (argv.find((a) => a.startsWith('--url=')) || '').split('=')[1] || 'https://www.workbuddy.cn/profile/plan';

fs.mkdirSync(DIR, { recursive: true });

function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.join(' ')}`;
  try {
    fs.appendFileSync(LOG, line + '\n', 'utf8');
  } catch {}
}
function writeState(obj) {
  const tmp = STATE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, STATE);
}
function nowMs() {
  return Date.now();
}

const KEY_HINTS = /credit|balance|quota|remain|available|point/i;
const KEY_PRIORITY = [
  'remainingcredits', 'creditsremaining', 'availablecredits', 'creditbalance', 'balance',
  'totalcredits', 'creditremaining', 'leftcredits', 'remainingcredit',
  'remaining', 'available', 'credits', 'quota'
];

function walk(node, url, pathStr, out, depth) {
  if (!node || typeof node !== 'object' || depth > 8) return;
  if (Array.isArray(node)) {
    node.forEach((v, i) => walk(v, url, `${pathStr}[${i}]`, out, depth + 1));
    return;
  }
  for (const [k, v] of Object.entries(node)) {
    const p = pathStr ? `${pathStr}.${k}` : k;
    if (typeof v === 'number' && Number.isFinite(v) && KEY_HINTS.test(k)) {
      out.set(p, { key: k, path: p, value: v, url });
    } else if (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim()) && KEY_HINTS.test(k)) {
      out.set(p, { key: k, path: p, value: Number(v), url });
    }
    if (v && typeof v === 'object') walk(v, url, p, out, depth + 1);
  }
}

function pickBest(cands) {
  const list = [...cands.values()];
  if (!list.length) return null;
  for (const want of KEY_PRIORITY) {
    const hit = list.filter((c) => c.key.toLowerCase() === want);
    if (hit.length) return hit[hit.length - 1];
  }
  const fuzzy = list.filter((c) => /remain|balance|left/i.test(c.key));
  if (fuzzy.length) return fuzzy[fuzzy.length - 1];
  return list[0];
}

function num(s) {
  return Number(String(s).replace(/,/g, ''));
}

function parseText(text) {
  const t = String(text || '');
  const rules = [
    /剩余(?:积分|额度|点数)?[^\d]{0,10}([\d,]+(?:\.\d+)?)/,
    /(?:可用|余额|结余)(?:积分)?[^\d]{0,10}([\d,]+(?:\.\d+)?)/,
    /([\d,]+(?:\.\d+)?)\s*(?:积分|credits?)\s*(?:可用|剩余)?/i
  ];
  for (const r of rules) {
    const m = t.match(r);
    if (m) {
      const v = num(m[1]);
      if (Number.isFinite(v) && v >= 0) return { value: v, rule: r.source };
    }
  }
  if (/无限|unlimited/i.test(t)) return { value: null, unlimited: true, rule: 'unlimited' };
  return null;
}

function looksLoggedOut(text, url) {
  const t = String(text || '');
  if (/\/login|signin|passport/i.test(url)) return true;
  if (/扫码登录|微信扫码|手机号登录|登录后(?:即可|可)/.test(t)) return true;
  return false;
}

async function launch(headed) {
  const { chromium } = await import('playwright-core');
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    channel: 'chrome',
    headless: !headed,
    viewport: { width: 1280, height: 900 },
    locale: 'zh-CN',
    args: ['--no-first-run', '--no-default-browser-check', '--disable-blink-features=AutomationControlled']
  });
  return ctx;
}

async function readOnce(headed, waitLoginMs) {
  const ctx = await launch(headed);
  const cands = new Map();
  let page = ctx.pages()[0] || (await ctx.newPage());

  const onResponse = async (res) => {
    try {
      const ct = (res.headers()['content-type'] || '').toLowerCase();
      if (!ct.includes('json')) return;
      const body = await res.json();
      walk(body, res.url(), '', cands, 0);
    } catch {}
  };
  ctx.on('response', onResponse);

  let text = '';
  try {
    await page.goto(PAGE_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
  } catch (e) {
    log('goto failed', String(e).slice(0, 200));
  }

  const deadline = nowMs() + (waitLoginMs || 40000);
  let best = null;
  let unlimited = false;
  while (nowMs() < deadline) {
    best = pickBest(cands);
    try {
      const frames = page.frames();
      let acc = '';
      for (const f of frames) {
        try {
          acc += '\n' + (await f.evaluate(() => (document.body ? document.body.innerText : '')));
        } catch {}
      }
      text = acc;
    } catch {}
    const parsed = text ? parseText(text) : null;
    if (best) break;
    if (parsed && parsed.unlimited) { unlimited = true; break; }
    if (parsed && parsed.value != null) {
      best = { key: 'text', path: 'body.innerText', value: parsed.value, url: PAGE_URL };
      break;
    }
    if (looksLoggedOut(text, page.url())) {
      if (!headed) {
        await ctx.close();
        return { status: 'need_login' };
      }
    }
    await new Promise((r) => setTimeout(r, 1500));
  }

  const info = { url: page.url(), title: await page.title().catch(() => ''), candidates: [...cands.values()].slice(-40), textSample: text.slice(0, 3000) };
  try {
    fs.writeFileSync(DEBUG, JSON.stringify(info, null, 2), 'utf8');
  } catch {}
  await ctx.close();

  let total = null;
  const tm = text ? text.match(/可用积分[^\d]{0,6}([\d,]+(?:\.\d+)?)\s*\/\s*([\d,]+(?:\.\d+)?)/) : null;
  if (tm) total = num(tm[2]);

  if (unlimited) return { status: 'ok', unlimited: true, raw: null, total, debug: info };
  if (best && Number.isFinite(best.value)) return { status: 'ok', credits: best.value, raw: best, total, debug: info };
  return { status: looksLoggedOut(text, info.url) ? 'need_login' : 'unknown', debug: info };
}

async function tick(allowHeaded) {
  let r = await readOnce(false, 15000);
  if (r.status === 'need_login' && allowHeaded) {
    log('需要登录，打开浏览器窗口等待登录');
    writeState({ status: 'need_login', credits: null, unit: '积分', updatedAt: nowMs(), msg: '请在打开的浏览器中登录 WorkBuddy' });
    r = await readOnce(true, 240000);
  }
  if (r.status === 'ok') {
    writeState({
      status: 'ok',
      credits: r.unlimited ? null : r.credits,
      total: r.total ?? null,
      unlimited: !!r.unlimited,
      unit: '积分',
      source: r.raw ? `${r.raw.path}` : 'unlimited',
      updatedAt: nowMs(),
      msg: ''
    });
    log('ok', r.unlimited ? 'unlimited' : r.credits, r.raw ? r.raw.path : '');
  } else {
    writeState({
      status: r.status,
      credits: null,
      unit: '积分',
      updatedAt: nowMs(),
      msg: r.status === 'need_login' ? '需要登录网页版' : '未找到积分字段'
    });
    log('fail', r.status);
  }
  return r.status;
}

(async () => {
  log('start', argv.join(' '), 'profile=' + PROFILE);
  if (FORCE_LOGIN) {
    const r = await readOnce(true, 300000);
    log('login-session-result', r.status, r.credits ?? '');
    if (r.status === 'ok') {
      writeState({ status: 'ok', credits: r.credits ?? null, total: r.total ?? null, unlimited: !!r.unlimited, unit: '积分', updatedAt: nowMs(), msg: '' });
    }
    process.exit(0);
  }
  if (ONCE) {
    const st = await tick(true);
    process.exit(st === 'ok' ? 0 : 1);
  }
  // 常驻
  await tick(true);
  setInterval(() => {
    tick(false).catch((e) => log('tick error', String(e).slice(0, 200)));
  }, Math.max(60, INTERVAL) * 1000);
})();
