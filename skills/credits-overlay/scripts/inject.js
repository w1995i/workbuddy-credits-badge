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
  var gray = light ? '#6b7280' : '#a3a9b3';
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
    'stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" style="flex:none;display:block;opacity:.92">' +
    '<ellipse cx="8" cy="3.9" rx="5.1" ry="2.05"/>' +
    '<path d="M2.9 3.9v3.9c0 1.13 2.28 2.05 5.1 2.05s5.1-.92 5.1-2.05V3.9"/>' +
    '<path d="M2.9 7.8v3.9c0 1.13 2.28 2.05 5.1 2.05s5.1-.92 5.1-2.05V7.8"/>' +
    '</svg>';
  var ic = document.createElement('span');
  ic.style.cssText = 'display:flex;align-items:center;justify-content:center;flex:none;';
  ic.innerHTML = ICON;
  var t = document.createElement('span');
  t.textContent = payload.text || '';
  t.style.cssText = 'font-variant-numeric:tabular-nums;display:block;line-height:1;transform:translateY(-1px);';
  badge.appendChild(ic);
  badge.appendChild(t);

  function findPill(box) {
    var el = box.querySelector('.cr-permission-setting');
    if (el) {
      var r0 = el.getBoundingClientRect();
      if (r0.width >= 20 && r0.height >= 16) return { r: r0, exact: true };
    }
    var br = box.getBoundingClientRect();
    var nodes = box.querySelectorAll('button, [role="button"], a');
    var fallback = null;
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var r = n.getBoundingClientRect();
      if (r.width < 24 || r.height < 18) continue;
      if (r.top < br.top + br.height * 0.45) continue;
      if (r.width > br.width * 0.8) continue;
      var txt = (n.innerText || n.textContent || '').replace(/\s+/g, '');
      if (txt.indexOf('默认权限') >= 0) return { r: r, exact: true };
      if (r.left + r.width / 2 < br.left + br.width / 2) {
        if (!fallback || r.right > fallback.r.right) fallback = { r: r, exact: false };
      }
    }
    return fallback;
  }

  var lastSig = '';
  function place() {
    var input = pickInput();
    var box = input ? pickBox(input) : null;
    var r = box ? box.getBoundingClientRect() : null;
    if (!r || r.width <= 200) return { ok: true, anchored: false };

    var pill = findPill(box);
    var h = pill ? Math.max(20, Math.min(40, Math.round(pill.r.height))) : 32;
    if (badge.style.height !== h + 'px') {
      badge.style.height = h + 'px';
      badge.style.fontSize = Math.max(12, Math.min(15, Math.round(h * 0.44))) + 'px';
    }
    if (badge.style.padding !== '0px 6px') { badge.style.padding = '0px 6px'; }
    if (badge.style.gap !== '5px') { badge.style.gap = '5px'; }

    var left, top;
    if (pill) {
      left = Math.round(pill.r.right + GAP_PX);
      top = Math.round(pill.r.top + (pill.r.height - h) / 2);
    } else {
      left = Math.round(r.right - 100);
      top = Math.round(r.bottom - h - 12);
    }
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
    return { ok: true, anchored: !!pill, left: left, top: top };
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
