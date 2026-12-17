/**
 * WorkBuddy 积分徽章 · 页面内注入代码
 *
 * 与旧版的区别：
 *   - 只在首次注入时建 DOM，之后由 __wbCreditsSet 更新几十字节的数据；
 *   - 定位不再用 setInterval(300) 盲轮询，改为 MutationObserver + ResizeObserver
 *     + scroll/resize 事件触发，节流 150ms —— 界面不动时一次都不跑；
 *   - 观察器句柄挂在 window 上，重复注入会先断开旧的，不会叠加。
 *
 * 主进程这样调用：(injectSrc)(payload, buildId)
 *   buildId 是 inject.js 源码的指纹，与页面里存的不一致时强制重建 DOM；
 * 返回 { ok, anchored } —— anchored 为 false 表示当前页面没找到锚点（预期行为）。
 */
(function (initialPayload, BUILD) {
  'use strict';

  var HOST_ID = '__wb_credits_host';
  var BADGE_ID = '__wb_credits_badge';
  var GAP_PX = -8;

  // 已经注入过、而且是同一份代码：只更新数据 + 重新定位，不重建 DOM。
  // 必须比对 BUILD —— 程序更新后页面里还留着旧闭包，不重建的话跑的还是旧逻辑。
  if (window.__wbCreditsBuild === BUILD && typeof window.__wbCreditsSet === 'function' && document.getElementById(HOST_ID)) {
    window.__wbCreditsSet(initialPayload);
    var r0 = window.__wbCreditsPlace ? window.__wbCreditsPlace() : { ok: true, anchored: false };
    return r0;
  }

  // ---------- 主题 ----------

  function isLight() {
    try {
      var el = document.body || document.documentElement;
      var bg = getComputedStyle(el).backgroundColor || '';
      var m = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
      if (!m) return true;
      var l = (0.299 * +m[1] + 0.587 * +m[2] + 0.114 * +m[3]) / 255;
      return l > 0.5;
    } catch (e) { return true; }
  }

  // ---------- 找输入框与外框 ----------

  function pickInput() {
    var list = document.querySelectorAll('textarea, [contenteditable="true"], [contenteditable=""]');
    var best = null;
    var area = 0;
    for (var i = 0; i < list.length; i++) {
      var r = list[i].getBoundingClientRect();
      if (r.width < 120 || r.height < 16) continue;
      var a = r.width * r.height;
      if (a > area) { area = a; best = list[i]; }
    }
    return best;
  }

  function pickBox(el) {
    var ir = el.getBoundingClientRect();
    var n = el.parentElement;
    var best = el;
    for (var i = 0; i < 7 && n; i++) {
      var r = n.getBoundingClientRect();
      if (r.height > ir.height * 5 || r.height > 380) break;
      if (r.width > 300) best = n;
      n = n.parentElement;
    }
    return best;
  }

  // ---------- 文案（跟界面语言走） ----------

  // 界面语言以「默认权限」按钮上的实际文案为准。
  // 同一个客户端可能 URL 带 locale=zh-CN 却渲染成英文界面（productIsOversea），
  // 只认 locale 会把英文界面下的提示文案判成中文，所以它只作最后的兜底。
  var langNow = '';

  function sniffLang(el) {
    if (!el) return '';
    var txt = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ');
    if (!txt) return '';
    if (txt.indexOf('默认权限') >= 0) return 'zh';
    if (/default\s*permission/i.test(txt)) return 'en';
    return '';
  }

  function uiLang() {
    if (langNow) return langNow;
    var sniffed = sniffLang(document.querySelector('.cr-permission-setting'));
    if (sniffed) return sniffed;
    try {
      var loc = '';
      var m = String(location.search || '').match(/[?&]locale=([^&]+)/i);
      if (m) loc = decodeURIComponent(m[1]);
      if (!loc) loc = document.documentElement.getAttribute('lang') || navigator.language || 'zh-CN';
      return /^zh/i.test(loc) ? 'zh' : 'en';
    } catch (e) { return 'zh'; }
  }

  function titleOf(p) {
    if (!p) return '';
    if (!p.kind) return p.title || '';
    var en = uiLang() === 'en';
    if (p.kind === 'none') return en ? 'No data' : '暂无数据';
    if (p.kind === 'unlimited') return en ? ('Unlimited monthly credits  Updated ' + p.stamp) : ('积分包月不限量  更新 ' + p.stamp);
    if (p.kind === 'ok') {
      var tot = p.total > 0 ? ' / ' + p.total : '';
      return en ? ('Remaining ' + p.num + tot + '  Updated ' + p.stamp) : ('剩余 ' + p.num + tot + '  更新 ' + p.stamp);
    }
    if (p.kind === 'auth') return en ? 'Session expired' : '登录态失效，点击登录';
    return en ? 'Failed to read' : (p.msg || '读取失败');
  }

  // ---------- 建 DOM（只做一次） ----------

  var host = document.getElementById(HOST_ID);
  if (!host || !host.shadowRoot) {
    host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483000;pointer-events:none;';
    (document.body || document.documentElement).appendChild(host);
    host.attachShadow({ mode: 'open' });
  }
  var root = host.shadowRoot;

  var badge = root.getElementById(BADGE_ID);
  if (badge) { try { badge.remove(); } catch (e) {} }

  var style = root.createElement ? root.createElement('style') : document.createElement('style');
  style.textContent = '@keyframes wbcIn{from{opacity:0;transform:translateY(3px)}to{opacity:1;transform:none}}' +
    '[data-hover]{transition:background .15s ease}';
  root.appendChild(style);

  badge = document.createElement('div');
  badge.id = BADGE_ID;
  badge.setAttribute('data-wbc', '2');
  badge.style.cssText = 'position:fixed;display:inline-flex;align-items:center;gap:5px;' +
    'height:22px;padding:0 6px;border:0;background:transparent;border-radius:6px;box-sizing:border-box;' +
    'font:500 12px/1 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;' +
    'letter-spacing:.2px;white-space:nowrap;cursor:pointer;user-select:none;' +
    'pointer-events:auto;transition:background .15s ease;animation:wbcIn .2s ease-out;';
  badge.addEventListener('click', function () {
    try {
      var u = badge.getAttribute('data-url') || 'https://www.workbuddy.cn/profile/plans-usage';
      window.open(u, '_blank', 'noopener');
    } catch (e) {}
  });
  root.appendChild(badge);

  var ICON = '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" ' +
    'stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" style="flex:none;display:block;opacity:1">' +
    '<ellipse cx="8" cy="3.9" rx="5.1" ry="2.05"/>' +
    '<path d="M2.9 3.9v3.9c0 1.13 2.28 2.05 5.1 2.05s5.1-.92 5.1-2.05V3.9"/>' +
    '<path d="M2.9 7.8v3.9c0 1.13 2.28 2.05 5.1 2.05s5.1-.92 5.1-2.05V7.8"/>' +
    '</svg>';

  var iconWrap = document.createElement('span');
  iconWrap.style.cssText = 'display:flex;align-items:center;justify-content:center;flex:none;';
  iconWrap.innerHTML = ICON;

  // line-height 与图标等高（15px），flex 居中时数字正好落在图标中线
  var textNode = document.createElement('span');
  textNode.style.cssText = 'font-variant-numeric:tabular-nums;display:block;line-height:15px;';

  badge.appendChild(iconWrap);
  badge.appendChild(textNode);

  // ---------- 锚点 ----------

  // 锚点必须真的露在最上层：被全屏页盖住时 elementFromPoint 拿不到它
  function isExposed(el, r) {
    if (!r || r.width < 20 || r.height < 16) return false;
    if (r.bottom <= 0 || r.top >= window.innerHeight) return false;
    if (r.right <= 0 || r.left >= window.innerWidth) return false;
    var cx = r.left + r.width / 2;
    var cy = r.top + r.height / 2;
    if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) return false;
    var top = document.elementFromPoint(cx, cy);
    if (!top) return false;
    return top === el || el.contains(top) || top.contains(el);
  }

  // 只认「默认权限」这个锚点，找不到就隐藏 —— 退到任意按钮会在非对话页贴到正文上
  function findPill(box) {
    var el = box.querySelector('.cr-permission-setting');
    if (el) {
      var r0 = el.getBoundingClientRect();
      if (isExposed(el, r0)) return { r: r0, el: el };
    }
    var br = box.getBoundingClientRect();
    var nodes = box.querySelectorAll('button, [role="button"], a');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var r = n.getBoundingClientRect();
      if (r.width < 24 || r.height < 18) continue;
      if (r.top < br.top + br.height * 0.45) continue;
      if (r.width > br.width * 0.8) continue;
      var txt = (n.innerText || n.textContent || '').replace(/\s+/g, '');
      if ((txt.indexOf('默认权限') >= 0 || /default\s*permission/i.test(txt)) && isExposed(n, r)) {
        return { r: r, el: n };
      }
    }
    return null;
  }

  // ---------- 定位 ----------

  var lastSig = '';
  var lastFont = '';

  function hide() {
    if (badge.style.display !== 'none') badge.style.display = 'none';
    lastSig = '';
  }

  function show() {
    // 必须写回 inline-flex，清空 display 会让 div 退回 block，图标和数字上下堆叠
    if (badge.style.display !== 'inline-flex') badge.style.display = 'inline-flex';
  }

  // 字体完全跟随「默认权限」按钮
  function syncFont(el) {
    var cs = getComputedStyle(el);
    var key = cs.fontFamily + '|' + cs.fontSize + '|' + cs.fontWeight + '|' + cs.letterSpacing;
    if (key === lastFont) return;
    lastFont = key;
    textNode.style.fontFamily = cs.fontFamily;
    textNode.style.fontSize = cs.fontSize;
    textNode.style.fontWeight = cs.fontWeight;
    textNode.style.letterSpacing = cs.letterSpacing;
  }

  function place() {
    try {
      var ttl = titleOf(badge.__wbcPayload);
      if (badge.title !== ttl) badge.title = ttl;
    } catch (e) {}

    var input = pickInput();
    var box = input ? pickBox(input) : null;
    var boxRect = box ? box.getBoundingClientRect() : null;
    if (!boxRect || boxRect.width <= 200) { hide(); return { ok: true, anchored: false }; }

    var pill = findPill(box);
    if (!pill) { hide(); return { ok: true, anchored: false }; }

    show();
    if (pill.el) {
      syncFont(pill.el);
      // 定位到锚点后语言才有准头：变了立刻把已写上去的提示文案纠正过来
      var sniffed = sniffLang(pill.el);
      if (sniffed && sniffed !== langNow) {
        langNow = sniffed;
        var t2 = titleOf(badge.__wbcPayload);
        if (badge.title !== t2) badge.title = t2;
      }
    }

    var h = Math.max(20, Math.min(40, Math.round(pill.r.height)));
    if (badge.style.height !== h + 'px') badge.style.height = h + 'px';

    var left = Math.round(pill.r.right + GAP_PX);
    var top = Math.round(pill.r.top + (pill.r.height - h) / 2);
    if (left < 4) left = 4;
    var w = badge.offsetWidth || 120;
    if (left + w > window.innerWidth - 8) left = Math.round(window.innerWidth - 8 - w);
    if (top < 4) top = 4;

    var sig = left + '|' + top + '|' + h;
    if (sig !== lastSig) {
      lastSig = sig;
      badge.style.left = left + 'px';
      badge.style.top = top + 'px';
      badge.style.right = 'auto';
      badge.style.bottom = 'auto';
    }
    return { ok: true, anchored: true };
  }

  // ---------- 数据更新（主进程推过来的唯一入口） ----------

  function setPayload(p) {
    if (!p) return;
    badge.__wbcPayload = p;

    var light = isLight();
    var color = light ? '#3c414b' : '#c9ced6';
    var warnColor = light ? '#e5484d' : '#ff7875';
    var hoverBg = light ? 'rgba(31,35,41,.05)' : 'rgba(255,255,255,.08)';
    var tone = p.tone || 'ok';

    badge.style.color = tone === 'warn' ? warnColor : color;
    badge.style.background = 'transparent';
    badge.title = titleOf(p);
    if (p.url) badge.setAttribute('data-url', p.url);

    var next = p.text || '';
    if (textNode.textContent !== next) textNode.textContent = next;

    badge.onmouseenter = function () { badge.style.background = hoverBg; };
    badge.onmouseleave = function () { badge.style.background = 'transparent'; };

    schedule();
  }

  // ---------- 事件驱动定位（空闲时零开销） ----------

  var timer = 0;
  var lastRun = 0;

  function schedule() {
    if (timer) return;
    var wait = Math.max(0, 150 - (Date.now() - lastRun));
    timer = setTimeout(function () {
      timer = 0;
      lastRun = Date.now();
      try { place(); } catch (e) {}
    }, wait);
  }

  try {
    if (window.__wbCreditsMo) window.__wbCreditsMo.disconnect();
    var mo = new MutationObserver(schedule);
    mo.observe(document.body || document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden'],
    });
    window.__wbCreditsMo = mo;
  } catch (e) {}

  try {
    if (window.__wbCreditsRo) window.__wbCreditsRo.disconnect();
    var ro = new ResizeObserver(schedule);
    ro.observe(document.documentElement);
    window.__wbCreditsRo = ro;
  } catch (e) {}

  if (!window.__wbCreditsOnViewport) {
    window.__wbCreditsOnViewport = schedule;
    window.addEventListener('resize', schedule, { passive: true });
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    document.addEventListener('visibilitychange', schedule, { passive: true });
  }

  // 用户按 Enter 发消息时打个时间戳，主进程下一个节拍（≤5 秒）就会立刻补拉一次。
  // 输入法选词时的回车（isComposing / keyCode 229）不算，避免误触发。
  if (!window.__wbCreditsPokeBound) {
    window.__wbCreditsPokeBound = true;
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.isComposing || e.keyCode === 229) return;
      window.__wbCreditsPokeAt = Date.now();
    }, true);
  }

  // 暴露给主进程
  window.__wbCreditsBuild = BUILD;
  window.__wbCreditsSet = setPayload;
  window.__wbCreditsPlace = place;

  setPayload(initialPayload);
  return place();
})