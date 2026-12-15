// 直连积分轮询器：解密桌面端 auth 文件拿 accessToken，直接请求计费接口。
// 不再依赖常驻无头 Chrome（省 100~150MB 内存）。
//
// 链路（逆向自 DSH WorkBuddy Bridge）：
//   WorkBuddy 5.6+ 把 auth.accessToken/refreshToken 加密成 {$wbEncrypted:1,envelope}
//   密钥：用 WorkBuddy 自己的 Electron 二进制（ELECTRON_RUN_AS_NODE=1）调私有 binding
//         workbuddyStorage.loggerGet() -> {version:1, atRestSecretKey}
//         protectorKey = sha256(atRestSecretKey)
//   envelope = base64(JSON{suit,keyId,nonce,authTag,ciphertext})，AES-256-GCM，AAD 见 buildAad
//   接口：POST codebuddy.cn/v2/billing/meter/get-user-resource（个人版）
//         POST codebuddy.cn/v2/billing/meter/get-enterprise-user-usage（国内企业版）
//
// 用法：node live-direct.mjs         常驻轮询（默认 5 秒）
//       node live-direct.mjs --once  只跑一轮，打印结果不写 state

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createDecipheriv, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const HOME = os.homedir();
const DIR = path.join(HOME, '.workbuddy-credit-widget');
const STATE = path.join(DIR, 'state.json');
const LOG = path.join(DIR, 'live-direct.log');
const LIVE_MS = Number(process.env.WB_LIVE_MS) || 5000;
const LOCK_PORT = Number(process.env.WB_LIVE_DIRECT_PORT) || 9336;
const ONCE = process.argv.includes('--once');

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

// ---------- 定位 WorkBuddy 运行时并取 at-rest 密钥 ----------

function findElectron() {
    const roots = [
        process.env.WORKBUDDY_ELECTRON_BIN,
        process.env.WORKBUDDY_HOME,
        'D:/workbuddy',
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'WorkBuddy'),
    ].filter(Boolean);
    for (const root of roots) {
        if (fs.existsSync(root) && fs.statSync(root).isFile()) return root;
        // 5.12+ 根目录是激活启动器（只会打印 activation 行），真运行时在 versions/<ver>/
        const staged = path.join(root, 'versions');
        if (fs.existsSync(staged)) {
            const vers = fs.readdirSync(staged).filter((n) => /^\d+(\.\d+)*$/.test(n));
            vers.sort((a, b) => {
                const A = a.split('.').map(Number), B = b.split('.').map(Number);
                for (let i = 0; i < Math.max(A.length, B.length); i++) {
                    const d = (B[i] || 0) - (A[i] || 0);
                    if (d) return d;
                }
                return 0;
            });
            for (const v of vers) {
                const exe = path.join(staged, v, 'WorkBuddy-app.exe');
                if (fs.existsSync(exe)) return exe;
            }
        }
        const direct = path.join(root, 'WorkBuddy.exe');
        if (fs.existsSync(direct)) return direct;
    }
    throw new Error('WorkBuddy runtime not found (set WORKBUDDY_ELECTRON_BIN)');
}

const HELPER = "process.stdout.write(String(process._linkedBinding('electron_browser_workbuddy_storage').loggerGet()))";

function readAtRestPayload() {
    const exe = findElectron();
    const out = execFileSync(exe, ['-e', HELPER], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        timeout: 30000,
        encoding: 'utf8',
        windowsHide: true,
    });
    const d = JSON.parse(out);
    if (d.version !== 1 || typeof d.atRestSecretKey !== 'string' || !d.atRestSecretKey) {
        throw new Error('unexpected at-rest payload');
    }
    return d;
}

// ---------- 解 envelope ----------

function buildAad(keyId, suite) {
    const lenPref = (v) => {
        const b = Buffer.from(v, 'utf8');
        const h = Buffer.alloc(4);
        h.writeUInt32BE(b.length);
        return Buffer.concat([h, b]);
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
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(inner.nonce, 'base64'), { authTagLength: 16 });
    d.setAAD(buildAad(inner.keyId, inner.suite));
    d.setAuthTag(Buffer.from(inner.authTag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(inner.ciphertext, 'base64')), d.final()]).toString('utf8');
}

function authCandidates() {
    const list = [
        path.join(HOME, '.workbuddy', 'auth', 'workbuddy-desktop.info'),
        path.join(process.env.LOCALAPPDATA || '', 'CodeBuddyExtension', 'Data', 'Public', 'auth', 'workbuddy-desktop.info'),
    ];
    return [...new Set(list)].filter((p) => fs.existsSync(p));
}

// 缓存：密钥与凭据只在文件变化 / 解密失败时重读
let cachedKey = null;
let cachedKeyId = '';
let cachedCred = null;
let cachedCredMtime = 0;

function getProtectorKey(keyId) {
    if (cachedKey && cachedKeyId === keyId) return cachedKey;
    const payload = readAtRestPayload();
    cachedKey = createHash('sha256').update(payload.atRestSecretKey, 'utf8').digest();
    cachedKeyId = keyId;
    log('protector key loaded');
    return cachedKey;
}

function loadCredential() {
    const paths = authCandidates();
    for (const p of paths) {
        let mtime = 0;
        try { mtime = fs.statSync(p).mtimeMs; } catch (e) { continue; }
        if (cachedCred && cachedCred.path === p && cachedCredMtime === mtime) return cachedCred;
        try {
            const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
            const auth = doc.auth || doc;
            const ident = doc.account || doc;
            const open = (v) => {
                if (v && typeof v === 'object' && v.$wbEncrypted === 1) {
                    const inner = JSON.parse(Buffer.from(v.envelope, 'base64').toString('utf8'));
                    return openField(getProtectorKey(inner.keyId), v);
                }
                return v;
            };
            const accessToken = open(auth.accessToken);
            const refreshToken = open(auth.refreshToken);
            if (typeof accessToken !== 'string' || !accessToken) continue;
            cachedCred = {
                path: p,
                accessToken,
                refreshToken: typeof refreshToken === 'string' ? refreshToken : '',
                domain: auth.domain || '',
                uid: ident.uid || '',
                enterpriseId: ident.enterpriseId || '',
                expiresAt: Number(auth.expiresAt) || 0,
            };
            cachedCredMtime = mtime;
            return cachedCred;
        } catch (e) {
            log('auth read fail', path.basename(p), String(e && e.message).slice(0, 120));
            // 密钥可能轮换：清掉缓存重试一次
            cachedKey = null;
            cachedCred = null;
        }
    }
    return null;
}

// ---------- 请求计费接口 ----------

const TIMEOUT_MS = 15000;

function billingHeaders(cred) {
    const h = {
        Authorization: `Bearer ${cred.accessToken}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
    };
    if (cred.uid) h['X-User-Id'] = cred.uid;
    if (cred.enterpriseId) {
        h['X-Enterprise-Id'] = cred.enterpriseId;
        h['X-Tenant-Id'] = cred.enterpriseId;
    }
    if (cred.domain) h['X-Domain'] = cred.domain;
    return h;
}

function isGlobal(domain) {
    return /(^|\.)workbuddy\.ai$/i.test(String(domain || '').trim());
}

async function getJson(url, opts) {
    const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await r.text();
    let j = null;
    try { j = JSON.parse(text); } catch (e) {}
    return { http: r.status, json: j, text };
}

async function fetchCredits(cred) {
    const base = isGlobal(cred.domain) ? 'https://www.workbuddy.ai' : 'https://www.codebuddy.cn';
    const headers = billingHeaders(cred);

    // 国内企业版：单周期额度
    if (!isGlobal(cred.domain) && cred.enterpriseId) {
        const res = await getJson(`${base}/v2/billing/meter/get-enterprise-user-usage`, {
            method: 'POST', headers, body: '{}',
        });
        if (res.http !== 200) return { error: `http ${res.http}`, status: res.http };
        const env = res.json || {};
        const data0 = env.data && typeof env.data === 'object' ? env.data : env;
        const src = data0.data && typeof data0.data === 'object' ? data0.data : data0;
        const limit = Number.isFinite(src.limitNum) ? src.limitNum : src.limit_num;
        const used = Number.isFinite(src.credit) ? src.credit : src.used_num;
        if (!Number.isFinite(limit)) return { error: 'enterprise: no quota field' };
        if (limit === -1) return { unlimited: true, credits: 0, total: 0 };
        const remain = Math.max(0, (limit || 0) - (used || 0));
        return { credits: remain, total: Math.round(limit || 0) };
    }

    // 个人版
    const fmt = (d) => {
        const p = (n, w = 2) => String(n).padStart(w, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    };
    const now = new Date();
    const res = await getJson(`${base}/v2/billing/meter/get-user-resource`, {
        method: 'POST', headers,
        body: JSON.stringify({
            PageNumber: 1, PageSize: 100, ProductCode: 'p_tcaca', Status: [0, 3],
            PackageEndTimeRangeBegin: fmt(now),
            PackageEndTimeRangeEnd: fmt(new Date(now.getTime() + 3185136e6)),
        }),
    });
    if (res.http !== 200) return { error: `http ${res.http}`, status: res.http };
    const env = res.json || {};
    if (env.code !== undefined && env.code !== 0) return { error: `code ${env.code} ${env.msg || env.message || ''}` };
    const data0 = env.data && typeof env.data === 'object' ? env.data : {};
    const data = data0.Response || data0;
    const inner = data.Data || data;
    const accounts = Array.isArray(inner.Accounts) ? inner.Accounts : null;
    if (!accounts) return { error: 'no Accounts field' };

    let credits = 0;
    let total = 0;
    for (const a of accounts) {
        if (!a || typeof a !== 'object') continue;
        const n = (k) => (typeof a[k] === 'number' ? a[k] : 0);
        // 整数字段会抹掉小数；优先读 *Precise 字段（字符串，如 "51.51000055"），读不到再退回整数
        const p = (k, fallback) => {
            const v = parseFloat(a[k]);
            return Number.isFinite(v) ? v : fallback;
        };
        const size = p('CycleCapacitySizePrecise', n('CycleCapacitySize'));
        const cycleRemain = p('CycleCapacityRemainPrecise', n('CycleCapacityRemain'));
        const cycleUsed = p('CycleCapacityUsedPrecise', n('CycleCapacityUsed'));
        const capRemain = p('CapacityRemainPrecise', n('CapacityRemain'));
        let remain;
        if (size > 0) remain = cycleRemain;
        else if (cycleRemain > 0 || cycleUsed > 0) remain = cycleRemain;
        else remain = capRemain;
        if (remain < 0) remain = 0;
        credits += remain;
        total += size > 0 ? size : p('CapacitySizePrecise', n('CapacitySize'));
    }
    return { credits: Math.round(credits * 100) / 100, total: Math.round(total) };
}

// ---------- 主循环 ----------

let fails = 0;
let lastSig = '';

async function tick() {
    const cred = loadCredential();
    if (!cred) {
        fails += 1;
        log(`no credential fails=${fails}`);
        if (fails >= 3) {
            const st = readState();
            writeState({ status: 'auth', credits: st && st.credits, total: st && st.total, unit: '积分', updatedAt: Date.now(), msg: '登录态失效，点击胶囊登录' });
            fails = 0;
        }
        return;
    }
    if (cred.expiresAt && cred.expiresAt < Date.now()) {
        log('access token expired (refresh handled by app)');
    }

    let r;
    try {
        r = await fetchCredits(cred);
    } catch (e) {
        fails += 1;
        log(`fetch err ${String(e && e.message).slice(0, 120)} fails=${fails}`);
        return;
    }
    if (r.error) {
        fails += 1;
        log(`${r.error} fails=${fails}`);
        if (fails >= 3 && /^http 401/.test(r.error)) {
            // 凭据可能刚被 App 刷新过：丢掉缓存，下轮重读
            cachedCred = null;
            cachedKey = null;
        }
        if (fails >= 6) {
            const st = readState();
            writeState({ status: 'auth', credits: st && st.credits, total: st && st.total, unit: '积分', updatedAt: Date.now(), msg: r.error });
            fails = 0;
        }
        return;
    }
    fails = 0;

    if (r.unlimited) {
        writeState({ status: 'unlimited', credits: 0, total: 0, unit: '积分', updatedAt: Date.now(), msg: '' });
        log('unlimited');
        return;
    }
    const sig = `${r.credits}|${r.total}`;
    // 每轮必写：state 是唯一事实来源
    writeState({ status: 'ok', credits: r.credits, total: r.total, unit: '积分', updatedAt: Date.now(), msg: '' });
    if (sig !== lastSig) {
        lastSig = sig;
        log(`credits=${r.credits} total=${r.total}`);
    }
}

if (ONCE) {
    const cred = loadCredential();
    if (!cred) { console.error('no credential'); process.exit(2); }
    console.log('auth:', path.basename(cred.path), 'domain=' + cred.domain, 'uid=' + cred.uid.slice(0, 8), 'enterprise=' + (cred.enterpriseId || '-'));
    const r = await fetchCredits(cred);
    console.log(JSON.stringify(r));
    process.exit(r.error ? 1 : 0);
}

// 单实例锁
const lock = net.createServer((s) => { try { s.destroy(); } catch (e) {} });
lock.on('error', (e) => { log(`lock ${LOCK_PORT} busy (${e.code}) -> exit`); process.exit(0); });
lock.listen(LOCK_PORT, '127.0.0.1', () => log(`live-direct start pid=${process.pid} interval=${LIVE_MS}ms`));

(async function loop() {
    for (;;) {
        const t0 = Date.now();
        try { await tick(); } catch (e) { log('tick err', String(e && e.message).slice(0, 160)); }
        const wait = Math.max(500, LIVE_MS - (Date.now() - t0));
        await new Promise((r) => setTimeout(r, wait));
    }
})();
