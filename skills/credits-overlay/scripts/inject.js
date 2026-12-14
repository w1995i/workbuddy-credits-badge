(function (payload) {
  var HOST_ID = '__wb_credits_host';
  var BADGE_ID = '__wb_credits_badge';
  var GAP_PX = -8;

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

  function pickInput() {
    var list = document.querySelectorAll('textarea, [contenteditable="true"], [contenteditable=""]');
    var best = null, area = 0;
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
    var n = el.parentElement, best = el;
    for (var i = 0; i < 7 && n; i++) {
      var r = n.getBoundingClientRect();
      if (r.height > ir.height * 5 || r.height > 380) break;
      if (r.width > 300) best = n;
      n = n.parentElement;
    }
    return best;
  }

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
  if (!badge) {
    var style = document.createElement('style');
    style.textContent = '@keyframes wbcIn{from{opacity:0;transform:translateY(3px)}to{opacity:1;transform:none}}';
    root.appendChild(style);
    badge = document.createElement('div');
    badge.id = BADGE_ID;
    badge.style.cssText = 'position:fixed;display:inline-flex;align-items:center;gap:4px;' +
      'height:22px;padding:0 5px;border:0;background:transparent;border-radius:6px;box-sizing:border-box;' +
      'font:500 12px/1 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;' +
      'letter-spacing:.2px;white-space:nowrap;cursor:pointer;user-select:none;' +
      'pointer-events:auto;transition:background .15s ease;' +
      'animation:wbcIn .2s ease-out;';
    badge.addEventListener('click', function () {
      try { window.open('https://www.workbuddy.cn/profile/plans-usage', '_blank', 'noopener'); } catch (e) {}
    });
    root.appendChild(badge);
  }

  var light = isLight();
  var tone = payload.tone || 'ok';
  var gray = light ? '#3c414b' : '#c9ced6';
  var warnFg = light ? '#e5484d' : '#ff7875';
  var hoverBg = light ? 'rgba(31,35,41,.05)' : 'rgba(255,255,255,.08)';

  badge.style.color = tone === 'warn' ? warnFg : gray;
  badge.style.background = 'transparent';
  badge.style.border = '0';
  badge.style.boxShadow = 'none';
  badge.onmouseenter = function () { badge.style.background = hoverBg; };
  badge.onmouseleave = function () { badge.style.background = 'transparent'; };
  badge.title = payload.title || '';
  badge.innerHTML = '';

  var ICON = '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" ' +
    'stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" style="flex:none;display:block;opacity:1">' +
    '<ellipse cx="8" cy="3.9" rx="5.1" ry="2.05"/>' +
    '<path d="M2.9 3.9v3.9c0 1.13 2.28 2.05 5.1 2.05s5.1-.92 5.1-2.05V3.9"/>' +
    '<path d="M2.9 7.8v3.9c0 1.13 2.28 2.05 5.1 2.05s5.1-.92 5.1-2.05V7.8"/>' +
    '</svg>';
  var ic = document.createElement('span');
  ic.style.cssText = 'display:flex;align-items:center;justify-content:center;flex:none;';
  ic.innerHTML = ICON;
  var t = document.createElement('span');
  t.textContent = payload.text || '';
  // line-height 与图标等高（15px）→ flex 居中时数字正好落在图标中线，实测残差 0.5px（栅格整像素吸附的下限）
  t.style.cssText = 'font-variant-numeric:tabular-nums;display:block;line-height:15px;';
  badge.appendChild(ic);
  badge.appendChild(t);

  // 锚点必须真的露在最上层：被「成长计划」这类全屏页盖住时 elementFromPoint 拿不到它
  function isExposed(el, r) {
    if (!r || r.width < 20 || r.height < 16) return false;
    if (r.bottom <= 0 || r.top >= window.innerHeight) return false;
    if (r.right <= 0 || r.left >= window.innerWidth) return false;
    var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) return false;
    var top = document.elementFromPoint(cx, cy);
    if (!top) return false;
    return top === el || el.contains(top) || top.contains(el);
  }

  // 只认「默认权限」这个锚点；找不到就返回 null，由 place() 把胶囊隐藏。
  // 不能退到工具栏里随便一个按钮 —— 在「成长计划」等非对话页面会贴到正文文字上。
  function findPill(box) {
    var el = box.querySelector('.cr-permission-setting');
    if (el) {
      var r0 = el.getBoundingClientRect();
      if (isExposed(el, r0)) return { r: r0, el: el, exact: true };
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
      if (txt.indexOf('默认权限') >= 0 && isExposed(n, r)) return { r: r, el: n, exact: true };
    }
    return null;
  }

  function hide() {
    if (badge.style.display !== 'none') badge.style.display = 'none';
    lastSig = '';
  }

  function show() {
    // 必须写回 inline-flex：清空 display 会让 div 退回 block，图标和数字就上下堆叠
    if (badge.style.display !== 'inline-flex') badge.style.display = 'inline-flex';
  }

  var lastSig = '';
  var lastFont = '';
  // 字体完全跟随「默认权限」按钮
  function syncFont(el) {
    var cs = getComputedStyle(el);
    var key = cs.fontFamily + '|' + cs.fontSize + '|' + cs.fontWeight + '|' + cs.letterSpacing;
    if (key === lastFont) return;
    lastFont = key;
    t.style.fontFamily = cs.fontFamily;
    t.style.fontSize = cs.fontSize;
    t.style.fontWeight = cs.fontWeight;
    t.style.letterSpacing = cs.letterSpacing;
  }

  function place() {
    var input = pickInput();
    var box = input ? pickBox(input) : null;
    var r = box ? box.getBoundingClientRect() : null;
    if (!r || r.width <= 200) { hide(); return { ok: true, anchored: false, hidden: true }; }

    var pill = findPill(box);
    if (!pill) { hide(); return { ok: true, anchored: false, hidden: true }; }
    show();
    if (pill.el) syncFont(pill.el);

    var h = Math.max(20, Math.min(40, Math.round(pill.r.height)));
    if (badge.style.height !== h + 'px') badge.style.height = h + 'px';
    if (badge.style.padding !== '0px 6px') { badge.style.padding = '0px 6px'; }
    if (badge.style.gap !== '5px') { badge.style.gap = '5px'; }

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
    return { ok: true, anchored: true, left: left, top: top };
  }

  // 页面内自维护定位：不依赖代理 10s 一次的注入节奏，缩放/布局变化即时跟随
  window.__wbCreditsPlace = place;
  try { if (window.__wbCreditsTimer) clearInterval(window.__wbCreditsTimer); } catch (e) {}
  window.__wbCreditsTimer = setInterval(function () { try { place(); } catch (e) {} }, 300);
  if (!window.__wbCreditsOnResize) {
    window.__wbCreditsOnResize = function () {
      try { if (window.__wbCreditsPlace) window.__wbCreditsPlace(); } catch (e) {}
    };
    window.addEventListener('resize', window.__wbCreditsOnResize);
  }
  return place();
})
