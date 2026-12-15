// WorkBuddy credits badge - in-app injector over CDP.
// Requires WorkBuddy started with WORKBUDDY_REMOTE_DEBUGGING_PORT=<port>.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(os.homedir(), '.workbuddy-credit-widget');
const STATE = path.join(DATA, 'state.json');
const LOG = path.join(DATA, 'agent.log');
const INJECT_PATH = path.join(HERE, 'inject.js');
const SELF_PATH = fileURLToPath(import.meta.url);
const mtime = (f) => { try { return fs.statSync(f).mtimeMs; } catch (e) { return 0; } };
let injectSrc = fs.readFileSync(INJECT_PATH, 'utf8');
let injectMtime = mtime(INJECT_PATH);
const selfMtime = mtime(SELF_PATH);
const NODE = process.execPath;
const PORT = process.env.WB_CDP_PORT || '9333';
const REFRESH_MS = 15 * 60 * 1000;
const TICK_MS = 2000;

function log(msg) {
    const line = `[${new Date().toISOString()}] ${msg}\n`;
    try { fs.appendFileSync(LOG, line); } catch (e) {}
}

const PIDFILE = path.join(DATA, 'agent.pid');
const LOCK_PORT = Number(process.env.WB_AGENT_LOCK_PORT || 9334);
try { fs.writeFileSync(PIDFILE, String(process.pid)); } catch (e) {}
const lock = net.createServer((s) => { try { s.destroy(); } catch (e) {} });
lock.on('error', (e) => {
    log(`lock port ${LOCK_PORT} busy (${e.code}), another agent alive -> exit`);
    process.exit(0);
});
lock.listen(LOCK_PORT, '127.0.0.1', () => log(`lock acquired on ${LOCK_PORT}`));

function readState() {
    try {
        const s = JSON.parse(fs.readFileSync(STATE, 'utf8'));
        return s && typeof s === 'object' ? s : null;
    } catch (e) { return null; }
}

function pad(n) { return n < 10 ? '0' + n : String(n); }

function payloadOf(st) {
    if (!st) return { text: '--', tone: 'dim', title: '暂无数据' };
    const when = st.updatedAt ? new Date(st.updatedAt) : null;
    const stamp = when ? `${pad(when.getHours())}:${pad(when.getMinutes())}` : '';
    if (st.status === 'ok' && st.unlimited) {
        return { text: '∞', tone: 'ok', title: `积分包月不限量  更新 ${stamp}` };
    }
    if (st.status === 'ok' && Number.isFinite(st.credits)) {
        const num = Number(st.credits).toFixed(2).replace(/\.?0+$/, '');
        const tot = Number.isFinite(st.total) && st.total > 0 ? ` / ${Math.round(st.total)}` : '';
        return {
            text: `${num}`,
            tone: st.credits <= 20 ? 'warn' : 'ok',
            title: `剩余 ${num}${tot}  更新 ${stamp}`,
        };
    }
    if (st.status === 'auth') return { text: '登录', tone: 'warn', title: st.msg || '登录态失效，点击登录' };
    return { text: '--', tone: 'dim', title: st.msg || '读取失败' };
}

function httpJson(pathname) {
    return new Promise((resolve) => {
        const req = http.get({ host: '127.0.0.1', port: PORT, path: pathname, timeout: 2500 }, (res) => {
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

function pickTarget(list) {
    if (!Array.isArray(list)) return null;
    const pages = list.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    const scored = pages.map((t) => {
        let score = 0;
        const u = String(t.url || '') + ' ' + String(t.title || '');
        if (/workbuddy|codebuddy/i.test(u)) score += 10;
        if (/devtools/i.test(String(t.url || ''))) score -= 50;
        if (/^file:|^app:|^http:\/\/localhost|^https:\/\/www\.workbuddy/i.test(String(t.url || ''))) score += 5;
        return { t, score };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored.length ? scored[0].t : null;
}

class Client {
    constructor() {
        this.ws = null;
        this.id = 0;
        this.pending = new Map();
        this.targetId = null;
        this.dead = true;
    }

    async connect() {
        const list = await httpJson('/json/list');
        const target = pickTarget(list);
        if (!target) { this.dead = true; return false; }
        if (this.ws && this.targetId === target.id && this.ws.readyState === 1) return true;
        this.close();
        const variants = [
            { perMessageDeflate: false, origin: `http://127.0.0.1:${PORT}` },
            { perMessageDeflate: false },
        ];
        for (const opts of variants) {
            const ok = await this._open(target, opts);
            if (ok) return true;
        }
        this.dead = true;
        return false;
    }

    _open(target, opts) {
        return new Promise((resolve) => {
            const ws = new WebSocket(target.webSocketDebuggerUrl, opts);
            const done = (ok) => { if (!ws.__done) { ws.__done = true; resolve(ok); } };
            ws.on('open', () => {
                this.ws = ws;
                this.targetId = target.id;
                this.dead = false;
                log(`connected target ${target.id} ${target.url || ''}`);
                this.send('Runtime.enable').catch(() => {});
                done(true);
            });
            ws.on('message', (raw) => {
                let m = null;
                try { m = JSON.parse(raw.toString()); } catch (e) { return; }
                if (m.id && this.pending.has(m.id)) {
                    const { resolve: rs } = this.pending.get(m.id);
                    this.pending.delete(m.id);
                    rs(m);
                }
            });
            ws.on('close', () => { this.dead = true; this.ws = null; log('socket closed'); });
            ws.on('error', (e) => { log('socket error ' + e.message); this.dead = true; done(false); });
            setTimeout(() => done(false), 4000);
        });
    }

    send(method, params) {
        return new Promise((resolve, reject) => {
            if (!this.ws || this.ws.readyState !== 1) return reject(new Error('not connected'));
            const id = ++this.id;
            this.pending.set(id, { resolve });
            this.ws.send(JSON.stringify({ id, method, params: params || {} }), (err) => {
                if (err) { this.pending.delete(id); reject(err); }
            });
            setTimeout(() => {
                if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); }
            }, 6000);
        });
    }

    async evaluate(expression) {
        const r = await this.send('Runtime.evaluate', {
            expression,
            returnByValue: true,
            awaitPromise: false,
            userGesture: true,
        });
        if (r && r.error) throw new Error(r.error.message || 'cdp error');
        const res = r && r.result;
        if (res && res.exceptionDetails) throw new Error((res.exceptionDetails.exception || {}).description || 'js error');
        return res && res.result ? res.result.value : undefined;
    }

    close() {
        if (this.ws) { try { this.ws.close(); } catch (e) {} }
        this.ws = null;
        this.targetId = null;
        this.dead = true;
    }
}

let lastPayloadKey = '';
let lastPush = 0;
const client = new Client();

async function tick(force) {
    const st = readState();
    const p = payloadOf(st);
    const key = `${p.text}|${p.tone}|${p.title}`;
    const changed = key !== lastPayloadKey;
    if (!force && !changed && Date.now() - lastPush < 10000) return;
    if (client.dead) {
        const ok = await client.connect();
        if (!ok) return;
    }
    const expr = `(${injectSrc})(${JSON.stringify(p)})`;
    try {
        await client.evaluate(expr);
        lastPush = Date.now();
        if (changed) {
            lastPayloadKey = key;
            log(`injected ${p.text}`);
        }
    } catch (e) {
        log('inject failed: ' + e.message);
        client.close();
    }
}

function refreshCredits() {
    // 常驻轮询器（live-credits.mjs）在跑时不需要浏览器兜底，避免抢同一份 Chrome profile
    try {
        const st0 = readState();
        if (st0 && st0.updatedAt && Date.now() - st0.updatedAt < 5 * 60 * 1000) return;
    } catch (e) {}
    try {
        const child = spawn(NODE, [path.join(HERE, 'fetch-credits.mjs'), '--once'], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
        });
        child.unref();
        log('spawned fetch-credits');
    } catch (e) { log('spawn failed: ' + e.message); }
}

log(`agent start port=${PORT} node=${NODE}`);
setInterval(() => {
    if (mtime(SELF_PATH) !== selfMtime) { log('agent.mjs changed -> restart for new code'); process.exit(0); }
    const m = mtime(INJECT_PATH);
    if (m !== injectMtime) {
        injectMtime = m;
        try { injectSrc = fs.readFileSync(INJECT_PATH, 'utf8'); lastPayloadKey = ''; log('inject.js reloaded'); } catch (e) {}
    }
}, 2000);
setTimeout(refreshCredits, 1500);
setInterval(refreshCredits, REFRESH_MS);
setInterval(() => { tick(false).catch((e) => log('tick ' + e.message)); }, TICK_MS);

process.on('uncaughtException', (e) => log('uncaught ' + e.message));
process.on('unhandledRejection', (e) => log('unhandled ' + (e && e.message)));
