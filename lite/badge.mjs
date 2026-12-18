#!/usr/bin/env node
/**
 * WorkBuddy 积分徽章 · 单进程版
 *
 * 相比原实现（2~4 个 node + 2 个 PowerShell + 6 个 conhost、每 2s 注入整份脚本、
 * 每 5s 写 state.json、页面内每 300ms 轮询定位），这一版：
 *
 *   1. 只有 1 个进程，同时管 WorkBuddy 与 WorkBuddy AI 两个客户端；
 *   2. 待机跟随客户端：CDP 端口不通就睡，通了才干活，断开回待机；
 *   3. 注入只做一次，之后只推几十字节的数据；
 *   4. 页面不可见时不拉数；
 *   5. 失败指数退避，不撞固定节拍；
 *   6. 凭证与解密密钥按 mtime / keyId 缓存，不在热路径上重启 Electron；
 *   7. 不写 state.json（需要观察时用 WB_SNAPSHOT=1 打开）；
 *   8. 日志只记状态变化与失败，成功轮询不写（1 秒一档下那是每小时几千行噪音）。
 *
 * 环境变量：
 *   WB_CDP_PORT / WB_CDP_PORT_AI   CDP 端口，默认 9333 / 9343
 *   WB_TICK_MS                     主循环节拍，默认 5000
 *   WB_LIVE_MS                     页面可见时的拉数间隔，默认 20000
 *                                  页面里按 Enter 发消息会打一个时间戳，
 *                                  下一个节拍立刻补拉一次（距上次拉数满 4 秒才补）
 *   WB_IDLE_MS                     客户端不在线时的重试间隔，默认 5000
 *   WB_IDLE_TICK_MS                暂停态（失焦/不可见）的探测间隔，默认 5000
 *   WB_FOCUS_ONLY=0                关闭「窗口可见但失焦时不拉数」（默认开启）
 *   WB_RETRY_MS                    拉数失败后的首次重试间隔，默认 5000
 *   WB_MAX_BACKOFF                 失败退避上限，默认 300000
 *   WORKBUDDY_ELECTRON_BIN         手动指定 WorkBuddy-app.exe
 *   WB_SNAPSHOT=1                  每轮把状态写进 ~/.wb-badge/state.json
 */
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import net from 'node:net';
import { createDecipheriv, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INJECT_PATH = path.join(HERE, 'inject.js');
const DATA = path.join(os.homedir(), '.wb-badge');
const LOG_PATH = path.join(DATA, 'badge.log');
const SNAPSHOT = path.join(DATA, 'state.json');

fs.mkdirSync(DATA, { recursive: true });

const num = (k, d) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && v > 0 ? v : d;
};

const TICK_MS = num('WB_TICK_MS', 5000);
const LIVE_MS = num('WB_LIVE_MS', 20000);
const POKE_GAP_MS = num('WB_POKE_GAP_MS', 4000);
const IDLE_MS = num('WB_IDLE_MS', 5000);
// 失焦 / 不可见时不再跟着 1 秒节拍醒：探测间隔放到这里（聚焦/可见后立即回到 TICK_MS）
const IDLE_TICK_MS = num('WB_IDLE_TICK_MS', 5000);
const MAX_BACKOFF = num('WB_MAX_BACKOFF', 300000);
// 失败后的首次重试间隔，与 LIVE_MS 解耦：LIVE_MS 压到 1 秒时，
// 若退避也从 1 秒起算，服务端一抖动就会变成每秒一次的硬撞。
const RETRY_MS = num('WB_RETRY_MS', 5000);
const LOCK_PORT = num('WB_LOCK_PORT', 9399);
const WRITE_SNAPSHOT = process.env.WB_SNAPSHOT === '1';
// 窗口可见但不在前台（切到别的窗口/被遮挡）时也暂停拉数，切回来下一拍立即补拉。
// 设 WB_FOCUS_ONLY=0 可退回旧行为（只要可见就拉）。
const FOCUS_ONLY = process.env.WB_FOCUS_ONLY !== '0';

// ---------- 日志（按 512KB 轮转，不会无限长） ----------

let logBytes = 0;
try { logBytes = fs.statSync(LOG_PATH).size; } catch (e) { /* 首次运行 */ }

function log(...parts) {
  const line = `[${new Date().toISOString()}] ${parts.join(' ')}\n`;
  try {
    if (logBytes > 512 * 1024) {
      try { fs.renameSync(LOG_PATH, LOG_PATH + '.1'); } catch (e) {}
      logBytes = 0;
    }
    fs.appendFileSync(LOG_PATH, line);
    logBytes += Buffer.byteLength(line);
  } catch (e) { /* 日志失败不影响主流程 */ }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 产品配置 ----------

const HOME = os.homedir();
const LOCAL = process.env.LOCALAPPDATA || '';

const PRODUCTS = [
  {
    key: 'cn',
    label: 'WorkBuddy',
    port: num('WB_CDP_PORT', 9333),
    usageUrl: 'https://www.workbuddy.cn/profile/plans-usage',
    homes: ['.workbuddy', '.workbuddy-ai'],
    authNames: ['workbuddy-desktop.info', 'workbuddy-desktop-ai.info'],
    roots: ['D:/workbuddy', path.join(LOCAL, 'Programs', 'WorkBuddy')],
    appExe: ['WorkBuddy-app.exe', 'WorkBuddyAI-app.exe'],
    plainExe: ['WorkBuddy.exe', 'WorkBuddyAI.exe'],
  },
  {
    key: 'ai',
    label: 'WorkBuddy AI',
    port: num('WB_CDP_PORT_AI', 9343),
    usageUrl: 'https://www.workbuddy.ai/profile/plans-usage',
    homes: ['.workbuddy-ai', '.workbuddy'],
    authNames: ['workbuddy-desktop-ai.info', 'workbuddy-desktop.info'],
    roots: [
      'D:/workbuddy ai/WorkBuddyAI',
      path.join(LOCAL, 'Programs', 'WorkBuddyAI'),
      path.join(LOCAL, 'Programs', 'WorkBuddy AI'),
      'D:/workbuddy',
    ],
    appExe: ['WorkBuddyAI-app.exe', 'WorkBuddy-app.exe'],
    plainExe: ['WorkBuddyAI.exe', 'WorkBuddy.exe'],
  },
];

// ---------- 定位运行时、取 at-rest 密钥 ----------

const HELPER = "process.stdout.write(String(process._linkedBinding('electron_browser_workbuddy_storage').loggerGet()))";

function findRuntime(cfg) {
  const roots = [process.env.WORKBUDDY_ELECTRON_BIN, process.env.WORKBUDDY_HOME, ...cfg.roots].filter(Boolean);

  for (const root of roots) {
    if (fs.existsSync(root) && fs.statSync(root).isFile()) return root;

    // 5.12+ 根目录是启动器，真正的运行时在 versions/<ver>/
    const staged = path.join(root, 'versions');
    if (fs.existsSync(staged)) {
      const versions = fs.readdirSync(staged)
        .filter((n) => /^\d+(\.\d+)*$/.test(n))
        .sort((a, b) => {
          const A = a.split('.').map(Number);
          const B = b.split('.').map(Number);
          for (let i = 0; i < Math.max(A.length, B.length); i++) {
            const d = (B[i] || 0) - (A[i] || 0);
            if (d) return d;
          }
          return 0;
        });
      for (const v of versions) {
        for (const name of cfg.appExe) {
          const exe = path.join(staged, v, name);
          if (fs.existsSync(exe)) return exe;
        }
      }
    }

    for (const name of cfg.plainExe) {
      const exe = path.join(root, name);
      if (fs.existsSync(exe)) return exe;
    }
  }
  return null;
}

function readAtRestKey(runtime) {
  return new Promise((resolve, reject) => {
    execFile(runtime, ['-e', HELPER], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      timeout: 30000,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    }, (err, stdout) => {
      if (err) return reject(err);
      try {
        const parsed = JSON.parse(String(stdout));
        if (parsed.version !== 1 || typeof parsed.atRestSecretKey !== 'string' || !parsed.atRestSecretKey) {
          return reject(new Error('unexpected at-rest payload'));
        }
        resolve(parsed);
      } catch (e) { reject(e); }
    });
  });
}

// ---------- envelope 解密 ----------

function buildAad(keyId, suite) {
  const lenPref = (v) => {
    const bytes = Buffer.from(v, 'utf8');
    const head = Buffer.alloc(4);
    head.writeUInt32BE(bytes.length);
    return Buffer.concat([head, bytes]);
  };
  const suiteBytes = Buffer.alloc(4);
  suiteBytes.writeUInt32BE(suite);
  return Buffer.concat([
    Buffer.from('WB-AAD\0', 'ascii'), Buffer.from([1]),
    lenPref('WBEV1'), lenPref('sym-v1'), suiteBytes, lenPref(keyId),
    Buffer.from([2]), Buffer.from([0]), Buffer.from([0]),
  ]);
}

function openField(key, wrapped) {
  const inner = JSON.parse(Buffer.from(wrapped.envelope, 'base64').toString('utf8'));
  if (inner.suite !== 1) throw new Error('unsupported envelope suite');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(inner.nonce, 'base64'), { authTagLength: 16 });
  decipher.setAAD(buildAad(inner.keyId, inner.suite));
  decipher.setAuthTag(Buffer.from(inner.authTag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(inner.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

function envelopeKeyId(wrapped) {
  try {
    return JSON.parse(Buffer.from(wrapped.envelope, 'base64').toString('utf8')).keyId || '';
  } catch (e) { return ''; }
}

// ---------- 计费接口 ----------

const HTTP_TIMEOUT = 15000;

function isGlobal(domain) {
  return /(^|\.)workbuddy\.ai$/i.test(String(domain || '').trim());
}

function billingHeaders(cred) {
  const headers = {
    Authorization: `Bearer ${cred.accessToken}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (cred.uid) headers['X-User-Id'] = cred.uid;
  if (cred.enterpriseId) {
    headers['X-Enterprise-Id'] = cred.enterpriseId;
    headers['X-Tenant-Id'] = cred.enterpriseId;
  }
  if (cred.domain) headers['X-Domain'] = cred.domain;
  return headers;
}

async function postJson(url, headers, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body,
    signal: AbortSignal.timeout(HTTP_TIMEOUT),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) {}
  return { http: res.status, json, text };
}

function stamp(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

async function fetchCredits(cred) {
  const base = isGlobal(cred.domain) ? 'https://www.workbuddy.ai' : 'https://www.codebuddy.cn';
  const headers = billingHeaders(cred);

  // 国内企业版：单周期额度
  if (!isGlobal(cred.domain) && cred.enterpriseId) {
    const res = await postJson(`${base}/v2/billing/meter/get-enterprise-user-usage`, headers, '{}');
    if (res.http !== 200) return { error: `http ${res.http}` };
    const env = res.json || {};
    const d0 = env.data && typeof env.data === 'object' ? env.data : env;
    const src = d0.data && typeof d0.data === 'object' ? d0.data : d0;
    const limit = Number.isFinite(src.limitNum) ? src.limitNum : src.limit_num;
    const used = Number.isFinite(src.credit) ? src.credit : src.used_num;
    if (!Number.isFinite(limit)) return { error: 'enterprise: no quota field' };
    if (limit === -1) return { unlimited: true, credits: 0, total: 0 };
    return { credits: Math.max(0, (limit || 0) - (used || 0)), total: Math.round(limit || 0) };
  }

  // 个人版
  const now = new Date();
  const res = await postJson(`${base}/v2/billing/meter/get-user-resource`, headers, JSON.stringify({
    PageNumber: 1,
    PageSize: 100,
    ProductCode: 'p_tcaca',
    Status: [0, 3],
    PackageEndTimeRangeBegin: stamp(now),
    PackageEndTimeRangeEnd: stamp(new Date(now.getTime() + 3185136e6)),
  }));

  if (res.http !== 200) return { error: `http ${res.http}` };
  const env = res.json || {};
  if (env.code !== undefined && env.code !== 0) return { error: `code ${env.code} ${env.msg || env.message || ''}` };

  const d0 = env.data && typeof env.data === 'object' ? env.data : {};
  const data = d0.Response || d0;
  const inner = data.Data || data;
  const accounts = Array.isArray(inner.Accounts) ? inner.Accounts : null;
  if (!accounts) return { error: 'no Accounts field' };

  let credits = 0;
  let total = 0;
  for (const a of accounts) {
    if (!a || typeof a !== 'object') continue;
    const int = (k) => (typeof a[k] === 'number' ? a[k] : 0);
    // 整数字段会抹掉小数，优先读 *Precise 字符串字段
    const precise = (k, fallback) => {
      const v = parseFloat(a[k]);
      return Number.isFinite(v) ? v : fallback;
    };
    const size = precise('CycleCapacitySizePrecise', int('CycleCapacitySize'));
    const cycleRemain = precise('CycleCapacityRemainPrecise', int('CycleCapacityRemain'));
    const cycleUsed = precise('CycleCapacityUsedPrecise', int('CycleCapacityUsed'));
    const capRemain = precise('CapacityRemainPrecise', int('CapacityRemain'));

    let remain;
    if (size > 0) remain = cycleRemain;
    else if (cycleRemain > 0 || cycleUsed > 0) remain = cycleRemain;
    else remain = capRemain;

    credits += Math.max(0, remain);
    total += size > 0 ? size : precise('CapacitySizePrecise', int('CapacitySize'));
  }
  return { credits: Math.round(credits * 100) / 100, total: Math.round(total) };
}

// ---------- 单个产品的运行态 ----------

class Runtime {
  constructor(cfg) {
    this.cfg = cfg;
    this.state = { status: 'none', credits: 0, total: 0, unlimited: false, updatedAt: 0, msg: '' };

    this.ws = null;
    this.targetId = null;
    this.seq = 0;
    this.pending = new Map();
    this.online = false;
    this.injected = false;
    this.lastPushSig = '';

    this.nextLiveAt = 0;
    this.backoff = 0;
    this.lastFetchAt = 0;      // 上次真正发请求的时间，poke 补拉要它做冷却
    this.lastPokeAt = 0;       // 已消费过的页面打点时间戳

    this.cred = null;
    this.credPath = '';
    this.credMtime = 0;
    this.key = null;
    this.keyId = '';
    this.runtimeExe = null;

    this.injectSrc = null;
    this.injectMtime = 0;
  }

  tag() { return `[${this.cfg.key}]`; }

  // --- 注入源码，按 mtime 热加载 ---
  source() {
    let mtime = 0;
    try { mtime = fs.statSync(INJECT_PATH).mtimeMs; } catch (e) {}
    if (this.injectSrc === null || mtime !== this.injectMtime) {
      try {
        this.injectSrc = fs.readFileSync(INJECT_PATH, 'utf8');
        this.injectMtime = mtime;
      } catch (e) {
        if (this.injectSrc === null) throw e;
      }
    }
    return this.injectSrc;
  }

  // 源码指纹：由内容算出，代码改过就变。页面拿它判断是重建还是只更新数据，
  // 否则程序更新后，页面里残留的旧闭包会一直顶着新代码跑。
  buildId() {
    const src = this.source();
    if (this.buildSrc !== src) {
      this.buildSrc = src;
      this.build = createHash('sha256').update(src, 'utf8').digest('hex').slice(0, 12);
    }
    return this.build;
  }

  // --- 端口探测：连不上说明客户端没开，直接睡 ---
  probe() {
    return new Promise((resolve) => {
      const socket = net.connect({ host: '127.0.0.1', port: this.cfg.port });
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        try { socket.destroy(); } catch (e) {}
        resolve(ok);
      };
      socket.setTimeout(400, () => done(false));
      socket.on('connect', () => done(true));
      socket.on('error', () => done(false));
    });
  }

  getJson(pathname, timeout = 2500) {
    return new Promise((resolve) => {
      const req = http.get({ host: '127.0.0.1', port: this.cfg.port, path: pathname, timeout }, (res) => {
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { buf += c; });
        res.on('end', () => {
          try { resolve(JSON.parse(buf)); } catch (e) { resolve(null); }
        });
      });
      req.on('error', () => resolve(null));
      req.on('timeout', () => { req.destroy(); resolve(null); });
    });
  }

  pickTarget(list) {
    if (!Array.isArray(list)) return null;
    const pages = list.filter((t) => t && t.type === 'page' && t.webSocketDebuggerUrl);
    const scored = pages.map((t) => {
      let score = 0;
      const probe = `${t.url || ''} ${t.title || ''}`;
      if (/workbuddy|codebuddy/i.test(probe)) score += 10;
      if (/devtools/i.test(String(t.url || ''))) score -= 50;
      if (/^file:|^app:|^http:\/\/localhost|^https:\/\/www\.workbuddy/i.test(String(t.url || ''))) score += 5;
      return { target: t, score };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored.length ? scored[0].target : null;
  }

  async connect() {
    if (!(await this.probe())) return false;
    const list = await this.getJson('/json/list');
    const target = this.pickTarget(list);
    if (!target) return false;

    this.drop();

    const opened = await new Promise((resolve) => {
      const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false });
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };

      ws.on('open', () => {
        this.ws = ws;
        this.targetId = target.id;
        this.online = true;
        log(`${this.tag()} connected ${target.id} ${String(target.url || '').slice(0, 80)}`);
        this.send('Runtime.enable').catch(() => {});
        finish(true);
      });
      ws.on('message', (raw) => {
        let msg = null;
        try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
        if (msg && msg.id && this.pending.has(msg.id)) {
          const { resolve: rs, timer } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (timer) clearTimeout(timer);
          rs(msg);
        }
      });
      ws.on('close', () => {
        if (this.ws === ws) {
          this.online = false;
          this.injected = false;
          this.ws = null;
          log(`${this.tag()} socket closed -> idle`);
        }
      });
      ws.on('error', (e) => {
        log(`${this.tag()} socket error ${e.message}`);
        finish(false);
      });
      setTimeout(() => finish(false), 5000);
    });

    if (!opened) this.drop();
    return opened;
  }

  drop() {
    if (this.ws) { try { this.ws.close(); } catch (e) {} }
    this.ws = null;
    this.targetId = null;
    this.online = false;
    this.injected = false;
    // 必须逐个 reject：只 clear 的话，等在 send() 上的 tick 会永久挂住，
    // 主循环的 Promise.all 就再也走不到下一拍（表现为「进程活着但彻底静默」）。
    for (const [, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer);
      try { entry.reject(new Error('dropped')); } catch (e) {}
    }
    this.pending.clear();
  }

  send(method, params) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return reject(new Error('not connected'));
      const id = ++this.seq;
      const entry = { resolve, reject, timer: null };
      this.pending.set(id, entry);

      entry.timer = setTimeout(() => {
        if (this.pending.get(id) === entry) {
          this.pending.delete(id);
          reject(new Error(`timeout ${method}`));
        }
      }, 8000);

      const fail = (err) => {
        if (this.pending.get(id) === entry) {
          this.pending.delete(id);
          clearTimeout(entry.timer);
          reject(err);
        }
      };

      try {
        this.ws.send(JSON.stringify({ id, method, params: params || {} }), (err) => {
          if (err) fail(err);
        });
      } catch (e) {
        fail(e);
      }
    });
  }

  async evaluate(expression) {
    const msg = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: false,
      userGesture: true,
    });
    if (msg && msg.error) throw new Error(msg.error.message || 'cdp error');
    const result = msg && msg.result;
    if (result && result.exceptionDetails) {
      throw new Error((result.exceptionDetails.exception || {}).description || 'js error');
    }
    return result && result.result ? result.result.value : undefined;
  }

  // --- 凭证：按 mtime 缓存，密钥按 keyId 缓存 ---
  authPaths() {
    const localAuth = path.join(LOCAL, 'CodeBuddyExtension', 'Data', 'Public', 'auth');
    const list = [];
    for (const name of this.cfg.authNames) {
      for (const home of this.cfg.homes) list.push(path.join(HOME, home, 'auth', name));
      list.push(path.join(localAuth, name));
    }
    return [...new Set(list)].filter((p) => { try { return fs.existsSync(p); } catch (e) { return false; } });
  }

  async protectorKey(keyId) {
    if (this.key && this.keyId === keyId) return this.key;
    if (!this.runtimeExe) this.runtimeExe = findRuntime(this.cfg);
    if (!this.runtimeExe) throw new Error('WorkBuddy runtime not found');

    const started = Date.now();
    const payload = await readAtRestKey(this.runtimeExe);
    this.key = createHash('sha256').update(payload.atRestSecretKey, 'utf8').digest();
    this.keyId = keyId;
    log(`${this.tag()} protector key loaded in ${Date.now() - started}ms`);
    return this.key;
  }

  async loadCredential() {
    for (const file of this.authPaths()) {
      let mtime = 0;
      try { mtime = fs.statSync(file).mtimeMs; } catch (e) { continue; }
      if (this.cred && this.credPath === file && this.credMtime === mtime) return this.cred;

      try {
        const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
        const auth = doc.auth || doc;
        const ident = doc.account || doc;

        const decode = async (v) => {
          if (v && typeof v === 'object' && v.$wbEncrypted === 1) {
            return openField(await this.protectorKey(envelopeKeyId(v)), v);
          }
          return v;
        };

        const accessToken = await decode(auth.accessToken);
        const refreshToken = await decode(auth.refreshToken);
        if (typeof accessToken !== 'string' || !accessToken) continue;

        this.cred = {
          path: file,
          accessToken,
          refreshToken: typeof refreshToken === 'string' ? refreshToken : '',
          domain: auth.domain || '',
          uid: ident.uid || '',
          enterpriseId: ident.enterpriseId || '',
          expiresAt: Number(auth.expiresAt) || 0,
        };
        this.credPath = file;
        this.credMtime = mtime;
        return this.cred;
      } catch (e) {
        log(`${this.tag()} auth read fail ${path.basename(file)} ${String(e.message).slice(0, 120)}`);
        // 密钥可能轮换，清缓存下轮重试
        this.key = null;
        this.keyId = '';
        this.cred = null;
      }
    }
    return null;
  }

  // --- 拉数 ---
  async refresh() {
    const now = Date.now();
    this.lastFetchAt = now;

    let cred = null;
    try {
      cred = await this.loadCredential();
    } catch (e) {
      log(`${this.tag()} credential error ${String(e.message).slice(0, 120)}`);
    }

    if (!cred) {
      this.state = { ...this.state, status: 'auth', updatedAt: now, msg: '登录态失效，点击登录' };
      this.backoff = Math.min(this.backoff ? this.backoff * 2 : RETRY_MS, MAX_BACKOFF);
      this.nextLiveAt = now + this.backoff;
      log(`${this.tag()} no credential, retry in ${this.backoff}ms`);
      return;
    }

    try {
      const r = await fetchCredits(cred);
      if (r.error) throw new Error(r.error);

      this.state = {
        status: 'ok',
        credits: r.credits,
        total: r.total,
        unlimited: !!r.unlimited,
        updatedAt: Date.now(),
        msg: '',
      };
      this.backoff = 0;
      // 以下请求的「开始时间」为基准，再留 0.5 秒吸收请求耗时与节拍抖动。
      // 若用完成时刻 + LIVE_MS，10 秒的间隔会固定滑到下一个 5 秒节拍，实测变成 15 秒。
      // 成功拉数不写日志：1 秒一档下它只是噪音（每小时 3600 行同样的内容），
      // 真正值得留痕的是「数值变了」，那一行在 pushIfChanged 里。
      this.nextLiveAt = now + LIVE_MS - 500;
    } catch (e) {
      if (/^http 401/.test(e.message)) { this.cred = null; this.key = null; }
      this.backoff = Math.min(this.backoff ? this.backoff * 2 : RETRY_MS, MAX_BACKOFF);
      this.nextLiveAt = Date.now() + this.backoff;
      this.state = { ...this.state, msg: String(e.message).slice(0, 120), updatedAt: this.state.updatedAt || Date.now() };
      if (this.state.status !== 'ok') this.state.status = 'fail';
      log(`${this.tag()} fetch fail ${String(e.message).slice(0, 120)}, retry in ${this.backoff}ms`);
    }
  }

  // --- 数值 → 页面 payload ---
  payload() {
    const st = this.state;
    const pad2 = (n) => (n < 10 ? '0' + n : String(n));
    const when = st.updatedAt ? new Date(st.updatedAt) : null;
    const stampText = when ? `${pad2(when.getHours())}:${pad2(when.getMinutes())}` : '';
    const url = this.cfg.usageUrl;

    if (st.status === 'ok' && st.unlimited) {
      return { kind: 'unlimited', stamp: stampText, text: '∞', tone: 'ok', url };
    }
    if (st.status === 'ok' && Number.isFinite(st.credits)) {
      const shown = Number(st.credits).toFixed(2).replace(/\.?0+$/, '');
      const total = Number.isFinite(st.total) && st.total > 0 ? Math.round(st.total) : 0;
      return {
        kind: 'ok',
        num: shown,
        total,
        stamp: stampText,
        text: shown,
        tone: st.credits <= 20 ? 'warn' : 'ok',
        url,
      };
    }
    if (st.status === 'auth') return { kind: 'auth', text: '登录', tone: 'warn', url, msg: st.msg };
    if (st.status === 'none') return { kind: 'none', text: '--', tone: 'dim', url };
    return { kind: 'fail', text: '--', tone: 'dim', url, msg: st.msg };
  }

  // --- 一次完整注入（只在首次连接或页面刷新后执行） ---
  async injectFull() {
    const src = this.source();
    const expr = `(${src})(${JSON.stringify(this.payload())}, ${JSON.stringify(this.buildId())})`;
    try {
      const r = await this.evaluate(expr);
      this.injected = true;
      this.lastPushSig = this.signature();
      log(`${this.tag()} injected ${r && r.anchored ? 'anchored' : 'ready(unanchored)'}`);
      return true;
    } catch (e) {
      log(`${this.tag()} inject failed ${String(e.message).slice(0, 120)}`);
      this.drop();
      return false;
    }
  }

  signature() {
    const p = this.payload();
    return `${p.kind}|${p.text}|${p.tone}|${p.num || ''}|${p.stamp || ''}`;
  }

  // --- 数据变了才推，几十字节，重建 DOM 的事交给页面 ---
  async pushIfChanged() {
    const sig = this.signature();
    if (sig === this.lastPushSig) return;

    const payload = JSON.stringify(this.payload());
    try {
      const alive = await this.evaluate(
        `(function(){ if(!window.__wbCreditsSet) return false; window.__wbCreditsSet(${payload}); return true; })()`
      );
      if (!alive) { this.injected = false; return; }   // 页面刷新过，下轮重注入
      const shown = this.payload();
      this.lastPushSig = sig;
      log(`${this.tag()} pushed ${shown.text}${shown.total ? ` / ${shown.total}` : ''} ${shown.stamp || ''}`.trim());
    } catch (e) {
      log(`${this.tag()} push failed ${String(e.message).slice(0, 120)}`);
      this.drop();
    }
  }

  // 一次往返同时拿到可见性、注入是否还活着、用户有没有按过 Enter，省掉多余的 evaluate
  async probePage() {
    try {
      const raw = await this.evaluate(
        'JSON.stringify({v: document.visibilityState || "visible", f: document.hasFocus(), b: !!window.__wbCreditsSet, p: window.__wbCreditsPokeAt || 0})'
      );
      const parsed = JSON.parse(raw || '{}');
      return { visible: parsed.v === 'visible', focused: !!parsed.f, alive: !!parsed.b, poke: Number(parsed.p) || 0 };
    } catch (e) {
      this.drop();
      return { visible: false, focused: false, alive: false, poke: 0 };
    }
  }

  // --- 一个节拍：待机 / 连接 / 注入 / 按可见性拉数 / 变化才推 ---
  // paused=true 表示这一拍什么都没干（离线 / 不可见 / 失焦），主循环据此把间隔放到 IDLE_TICK_MS
  async tick() {
    if (!this.online) {
      const ok = await this.connect();
      if (!ok) { this.paused = true; return; }   // 客户端没开：什么都不做，回待机
    }

    if (!this.injected) {
      const ok = await this.injectFull();
      if (!ok) { this.paused = true; return; }
    }

    const page = await this.probePage();
    if (!page.alive) {               // 页面刷新过，注入丢了
      this.injected = false;
      await this.injectFull();
      this.paused = false;
      return;
    }
    if (!page.visible) { this.paused = true; return; }   // 窗口不可见：不拉也不推，降频探测

    // 可见但不在前台（切去别的窗口、被遮挡）：也不拉；切回来立刻补一次
    if (FOCUS_ONLY && !page.focused) {
      this.paused = true;
      if (!this.blurred) { this.blurred = true; log(`${this.tag()} idle (window blurred)`); }
      return;
    }
    this.paused = false;
    if (this.blurred) {
      this.blurred = false;
      this.nextLiveAt = 0;
      log(`${this.tag()} active (window focused)`);
    }

    // 用户刚按过 Enter 发消息：不等 20 秒的常规间隔，立刻补拉一次
    // （冷却 4 秒，否则连续打字会把请求打满）
    if (page.poke && page.poke > this.lastPokeAt) {
      this.lastPokeAt = page.poke;
      if (Date.now() - this.lastFetchAt >= POKE_GAP_MS) this.nextLiveAt = 0;
    }

    if (Date.now() >= this.nextLiveAt) await this.refresh();
    await this.pushIfChanged();
  }
}

// ---------- 主流程 ----------

function writeSnapshot(runtimes) {
  if (!WRITE_SNAPSHOT) return;
  try {
    const out = {};
    for (const r of runtimes) out[r.cfg.key] = { ...r.state, online: r.online, injected: r.injected };
    const tmp = SNAPSHOT + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2), 'utf8');
    fs.renameSync(tmp, SNAPSHOT);
  } catch (e) {}
}

async function main() {
  const runtimes = PRODUCTS.map((cfg) => new Runtime(cfg));
  log(`badge start pid=${process.pid} node=${process.version} products=${runtimes.map((r) => r.cfg.key).join('+')} live=${LIVE_MS}ms tick=${TICK_MS}ms idleTick=${IDLE_TICK_MS}ms retry=${RETRY_MS}ms`);

  for (;;) {
    const started = Date.now();
    await Promise.all(runtimes.map((r) => r.tick().catch((e) => {
      log(`${r.tag()} tick error ${String(e && e.message).slice(0, 120)}`);
    })));
    writeSnapshot(runtimes);

    // 所有产品都闲着（离线 / 不可见 / 失焦）时不再每 1 秒醒一次：
    // 离线用 IDLE_MS，其余用 IDLE_TICK_MS；只要有一个在跑就回到 TICK_MS。
    let delay = TICK_MS;
    if (runtimes.every((r) => !r.online)) delay = Math.max(TICK_MS, IDLE_MS);
    else if (runtimes.every((r) => r.paused !== false)) delay = Math.max(TICK_MS, IDLE_TICK_MS);
    await sleep(Math.max(500, delay - (Date.now() - started)));
  }
}

// ---------- 启动 ----------

// --probe：只验证「取凭证 → 解密 → 请求接口」这条链路，不连 CDP、常驻
async function probeOnly() {
  for (const cfg of PRODUCTS) {
    const runtime = new Runtime(cfg);
    const started = Date.now();
    let cred = null;
    try {
      cred = await runtime.loadCredential();
    } catch (e) {
      console.log(`[${cfg.key}] credential error: ${e.message}`);
      continue;
    }
    if (!cred) {
      console.log(`[${cfg.key}] 无可用凭证（未登录或 auth 文件不存在）`);
      continue;
    }
    console.log(`[${cfg.key}] 凭证 OK  domain=${cred.domain || '-'} uid=${cred.uid ? 'yes' : '-'} enterprise=${cred.enterpriseId ? 'yes' : '-'}`);
    try {
      const r = await fetchCredits(cred);
      console.log(`[${cfg.key}] 接口结果: ${JSON.stringify(r)}  (${Date.now() - started}ms)`);
    } catch (e) {
      console.log(`[${cfg.key}] 接口失败: ${e.message}`);
    }
  }
}

if (process.argv.includes('--probe')) {
  probeOnly()
    .then(() => process.exit(0))
    .catch((e) => {
      console.log(`probe fatal: ${e.message}`);
      process.exit(1);
    });
} else {
  // 单实例：占一个本地端口，进程没了端口自然释放，不会有残留锁文件
  const lock = net.createServer((socket) => { try { socket.destroy(); } catch (e) {} });
  lock.on('error', () => {
    log('another instance is running -> exit');
    process.exit(0);
  });
  lock.listen(LOCK_PORT, '127.0.0.1', () => {
    log(`lock acquired on ${LOCK_PORT}`);
    main().catch((e) => {
      log(`fatal ${String(e && e.stack || e).slice(0, 400)}`);
      process.exit(1);
    });
  });
}

process.on('uncaughtException', (e) => log(`uncaught ${String(e && e.message).slice(0, 200)}`));
process.on('unhandledRejection', (e) => log(`unhandled ${String(e && e.message).slice(0, 200)}`));
