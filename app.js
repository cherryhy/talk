/* ==========================================================================
   app.js — 화면 동작 (채팅 · 편지 · 설정 · 설치 마법사)
   데이터는 항상 Core.readJSON / Core.modifyJSON 으로만 읽고 쓴다.
   ========================================================================== */
(function () {
  'use strict';

  // ---------------------------------------------------------------- 상수 · 기본값 (ai.py 와 같게)
  var CHAT = 'data/chat.json', CONFIG = 'data/config.json';
  var CHAT_FALLBACK = { chat: [], letters: {}, memory: { summary: '', upto: '' } };
  var DEF = {
    ai_name: 'AI', user_name: '나', timezone: 'Asia/Seoul', temperature: 0.95, max_bubbles: 4, one_sentence: false,
    max_chat_replies_per_day: 60, max_letter_replies: 5, memory_every: 40, memory_chars: 600, history: 30, history_days: 3,
    nudge_on: true, nudge_hours: 4, nudge_per_day: 2, push_replies: false, react_on: true,
    sticker_on: true, anniv_start: '', bday_user: '', bday_ai: '', memo_on: true, gacha_ai_on: true, mood_on: true, status_on: true, photo_diary_on: true, call_on: true, feed_on: true, feed_push: true, direct_mode: 'sns'
  };
  var PUSHF = 'data/push.json';
  var SNS = !!window.SNS_APP;                      // sns.html: 타임라인만 있는 따로 된 앱
  if (SNS) document.documentElement.classList.add('sns');
  var PROMPT_DEF = {
    chat: '짧은 말풍선 1~3개. 메신저처럼 자연스럽게.',
    letter: '손편지. 500~900자. 오늘 나눈 이야기를 떠올리며.',
    reply: '짧은 추신. 2~5문장.',
    photo: '아주 가끔(대화 여러 번에 한 번 정도), 상황에 어울릴 때만 사진을 보낼 수 있어. 그때는 말풍선 하나를 통째로 (사진: 무엇을 찍은 사진인지 짧은 설명) 형식으로 써. 괄호는 사진에만 써.'
  };
  var OOC_RE = /\*\s*OOC\s*[:：][\s\S]*?\*/gi;
  var PHOTO_RE = /^\(\s*사진\s*[:：]\s*([^()]+?)\s*\)$/;
  var WEEK = '일월화수목금토';

  // ---------------------------------------------------------------- 상태
  var cfg = {};            // data/config.json
  var store = clone(CHAT_FALLBACK);   // data/chat.json
  var renderCount = 200;
  var chatFailed = false;

  // ---------------------------------------------------------------- 작은 도구
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function linkify(h) { return h.replace(/(https?:\/\/[^\s<]+[^\s<.,!?)])/g, '<a href="$1" target="_blank" rel="noopener">$1</a>'); }
  function uid(pre) { return pre + Date.now().toString(16) + Math.random().toString(16).slice(2, 6); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function C(k) { var v = cfg[k]; return (v === undefined || v === null || v === '') ? DEF[k] : v; }
  function P(k) { return ((cfg.prompt || {})[k] || '').trim(); }
  function aiName() { return C('ai_name'); }
  function iga(w) { var c = String(w || '').charCodeAt(String(w || '').length - 1) - 0xAC00; return c >= 0 && c < 11172 && c % 28 ? '이' : '가'; }
  function userName() { return C('user_name'); }
  function oocStrip(t) { return String(t || '').replace(OOC_RE, ' ').replace(/[ \t]{2,}/g, ' ').trim(); }
  function hasOOC(t) { OOC_RE.lastIndex = 0; var r = OOC_RE.test(String(t || '')); OOC_RE.lastIndex = 0; return r; }

  var toastT;
  function toast(msg, ms) {
    var t = $('#toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(function () { t.classList.remove('on'); }, ms || 2000);
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast('복사했어요'); }
    catch (e) { await ask({ title: '길게 눌러 복사하세요', text: text, ok: '닫기', cancel: null }); }
  }
  function errText(e) {
    if (!e) return '알 수 없는 오류';
    if (e.status === 401 || e.status === 403 || e.status === 404) return '토큰 권한(Contents·Actions 읽기/쓰기)을 확인해 주세요. (' + e.message + ')';
    if (e.message && /Failed to fetch|NetworkError|Load failed/i.test(e.message)) return '인터넷 연결을 확인해 주세요';
    return e.message || String(e);
  }
  function handleErr(e) {
    if (e && (e.code === 'notoken' || e.code === 'nokey' || e.code === 'badkey')) {
      toast(e.message, 3500);
      if (!Core.token() || !Core.keyText()) return startSetup();
      goTab('tabSettings'); setTimeout(function () { var d = $('#secDevice'); if (d) d.scrollIntoView(); }, 50);
      return;
    }
    toast(errText(e), 4000);
  }

  // ---------------------------------------------------------------- 시각 (설정의 시간대로 찍음 → ai.py 와 같은 모양 · 같은 기준)
  //   예: 2026-11-28T20:00:05+09:00. 폰 시간대가 달라도(해외 여행 등) 순서 비교가 어긋나지 않게 설정 시간대를 씀.
  function stamp(d) {
    d = d || new Date();
    var p2 = function (n) { return String(Math.abs(n)).padStart(2, '0'); };
    try {
      var parts = {};
      new Intl.DateTimeFormat('en-US', { timeZone: C('timezone'), hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
        .formatToParts(d).forEach(function (x) { parts[x.type] = x.value; });
      var asUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
      var o = Math.round((asUTC - Math.floor(d.getTime() / 1000) * 1000) / 60000);
      return parts.year + '-' + parts.month + '-' + parts.day + 'T' + p2(+parts.hour % 24) + ':' + parts.minute + ':' + parts.second +
        (o >= 0 ? '+' : '-') + p2(Math.trunc(o / 60)) + ':' + p2(o % 60);
    } catch (e) {        // 시간대 이름이 틀렸으면 문서의 기본 함수 (기기 시간대)
      var off = -d.getTimezoneOffset();
      return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + 'T' + p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds()) +
        (off >= 0 ? '+' : '-') + p2(Math.trunc(off / 60)) + ':' + p2(off % 60);
    }
  }
  function daysSince(ymd) {      // 사귄 날 = 1일
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || '').trim()); if (!m) return null;
    var t = stamp().slice(0, 10).split('-');
    return Math.round((Date.UTC(+t[0], +t[1] - 1, +t[2]) - Date.UTC(+m[1], +m[2] - 1, +m[3])) / 86400000) + 1;
  }
  function ddayText() { var n = daysSince(cfg.anniv_start); return n && n > 0 ? '♥ D+' + n : ''; }
  function mmdd(v) { var m = /^\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*일?\s*$/.exec(String(v || '')); return m ? ('0' + m[1]).slice(-2) + '-' + ('0' + m[2]).slice(-2) : null; }
  function nextSpecials() {     // 다가오는 기념일 몇 개
    var out = [], today = stamp().slice(0, 10), y = +today.slice(0, 4);
    var add = function (date, what) { if (date >= today) out.push([date, what]); };
    var n = daysSince(cfg.anniv_start);
    if (n && n > 0) {
      var next = Math.ceil((n + (n % 100 === 0 ? 0 : 0)) / 100) * 100; if (next < n) next += 100;
      var d = new Date(Date.parse(cfg.anniv_start + 'T00:00:00Z') + (next - 1) * 86400000).toISOString().slice(0, 10);
      add(d, next + '일');
      var md = cfg.anniv_start.slice(5); for (var k = 0; k < 2; k++) { var yy = y + k; if (yy > +cfg.anniv_start.slice(0, 4)) add(yy + '-' + md, (yy - +cfg.anniv_start.slice(0, 4)) + '주년'); }
    }
    [[cfg.bday_user, userName() + ' 생일'], [cfg.bday_ai, aiName() + ' 생일']].forEach(function (b) { if (mmdd(b[0])) { add(y + '-' + mmdd(b[0]), b[1]); add((y + 1) + '-' + mmdd(b[0]), b[1]); } });
    out.sort(function (a, b) { return a[0] < b[0] ? -1 : 1; });
    var seen = {}; return out.filter(function (x) { if (seen[x[1]]) return false; seen[x[1]] = 1; return true; }).slice(0, 4);
  }
  function letterDay() { return stamp(new Date(Date.now() - 5 * 3600 * 1000)).slice(0, 10); }   // 새벽 5시 전은 어제
  function dayLabel(day) {
    var y = +day.slice(0, 4), m = +day.slice(5, 7), d = +day.slice(8, 10);
    return y + '년 ' + m + '월 ' + d + '일 ' + WEEK[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] + '요일';
  }
  function shortDay(day) { return (+day.slice(5, 7)) + '월 ' + (+day.slice(8, 10)) + '일'; }
  function hm(at) {
    var h = +at.slice(11, 13), m = at.slice(14, 16);
    return (h < 12 ? '오전 ' : '오후 ') + ((h % 12) || 12) + ':' + m;
  }
  function ageMs(at) { var t = Date.parse(at); return isNaN(t) ? 0 : Date.now() - t; }

  // ---------------------------------------------------------------- 탭
  function goTab(id) {
    $$('.tab').forEach(function (t) { t.classList.toggle('on', t.id === id); });
    $$('.tabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === id); });
    if (id === 'tabLetters') renderLetters();
    if (id === 'tabSettings' && !settingsDirty()) renderSettings();
    if (id === 'tabChat') scrollBottom();
    if (id === 'tabGacha') renderGacha();
    if (id === 'tabFeed') { renderFeed(); if (!busyWith('feed')) feedKick(); }

  }
  $$('.tabs button').forEach(function (b) { b.addEventListener('click', function () { goTab(b.dataset.tab); }); });

  // ---------------------------------------------------------------- 겹쳐 뜨는 창: 확인 · 입력 · 메뉴 · 시트
  function ask(o) {            // { title, text, ok, cancel, input(초깃값), danger }
    return new Promise(function (resolve) {
      var m = $('#modal'), box = $('#modalIn');
      box.innerHTML = (o.title ? '<p><b>' + esc(o.title) + '</b></p>' : '') + (o.text != null && o.input == null ? '<p>' + esc(o.text) + '</p>' : '') +
        (o.input != null ? '<textarea id="mdIn">' + esc(o.input) + '</textarea>' : '') +
        '<div class="two">' + (o.cancel === null ? '' : '<button class="btn sub" id="mdNo">' + esc(o.cancel || '취소') + '</button>') +
        '<button class="btn' + (o.danger ? ' danger' : '') + '" id="mdOk">' + esc(o.ok || '확인') + '</button></div>';
      m.classList.remove('hide');
      var done = function (v) { m.classList.add('hide'); m.onclick = null; resolve(v); };
      $('#mdOk').onclick = function () { done(o.input != null ? $('#mdIn').value : true); };
      if ($('#mdNo')) $('#mdNo').onclick = function () { done(o.input != null ? null : false); };
      m.onclick = function (e) { if (e.target === m) done(o.input != null ? null : false); };
      if (o.input != null) setTimeout(function () { var t = $('#mdIn'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); }, 50);
    });
  }
  function menu(preview, items) {   // items: [{label, fn, danger}]
    var m = $('#menu'), box = $('#menuIn');
    if (!m.classList.contains('hide')) return;
    box.innerHTML = (preview ? '<div class="prev">' + esc(preview) + '</div>' : '') +
      items.map(function (it, i) { return '<button data-i="' + i + '" class="' + (it.danger ? 'danger' : '') + '">' + esc(it.label) + '</button>'; }).join('');
    m.classList.remove('hide');
    m.onclick = function (e) {
      var b = e.target.closest('button[data-i]');
      if (b || e.target === m) { m.classList.add('hide'); m.onclick = null; }
      if (b) items[+b.dataset.i].fn();
    };
  }
  function openSheet(title, html) {
    $('#shTitle').textContent = title; $('#shBody').innerHTML = html;
    $('#sheet').classList.remove('hide'); $('#shBody').scrollTop = 0;
    return $('#shBody');
  }
  function closeSheet() { $('#sheet').classList.add('hide'); }
  $('#shClose').onclick = closeSheet;
  $('#viewer').onclick = function () { $('#viewer').classList.add('hide'); };
  function showImage(src) { $('#viewer img').src = src; $('#viewer').classList.remove('hide'); }

  // 꾹 누르기 (500ms) · PC 는 오른쪽 클릭
  function longPress(root, selector, fn) {
    var t = null, sx = 0, sy = 0, fired = false;
    root.addEventListener('pointerdown', function (e) {
      var el = e.target.closest(selector); if (!el || e.button > 0) return;
      sx = e.clientX; sy = e.clientY; fired = false;
      clearTimeout(t); t = setTimeout(function () { fired = true; t = null; if (navigator.vibrate) navigator.vibrate(10); fn(el); }, 500);
    });
    var cancel = function () { clearTimeout(t); t = null; };
    root.addEventListener('pointermove', function (e) { if (t && (Math.abs(e.clientX - sx) > 10 || Math.abs(e.clientY - sy) > 10)) cancel(); });
    root.addEventListener('pointerup', cancel); root.addEventListener('pointercancel', cancel);
    root.addEventListener('scroll', cancel, true);
    root.addEventListener('contextmenu', function (e) { var el = e.target.closest(selector); if (!el) return; e.preventDefault(); cancel(); if (!fired) fn(el); fired = false; });
    root.addEventListener('click', function (e) { if (fired && e.target.closest(selector)) { e.preventDefault(); e.stopPropagation(); fired = false; } }, true);
  }

  // ---------------------------------------------------------------- 불러오기
  async function loadAll() {
    var r = await Promise.all([Core.readJSON(CONFIG, {}), Core.readJSON(CHAT, clone(CHAT_FALLBACK))]);
    cfg = r[0].data || {};
    setStore(r[1].data);
    applyProfile(); updateBusy();
    checkin();
  }
  function setStore(d) {
    d = d || clone(CHAT_FALLBACK);
    d.chat = d.chat || []; d.letters = d.letters || {}; d.memory = d.memory || { summary: '', upto: '' };
    d.chat.sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; });
    store = d;
    applySkin(); paintStk();
    if ($('#hSub')) updateBusy();
    if (call && call.cid) paintCall();
    if ($('#tabFeed') && $('#tabFeed').classList.contains('on')) renderFeed();
    if (SNS && $('#phHome')) { if (!$('#phHome').hidden) phHome(); else if (PH.app && !PH.memo) phPaint(); }
    if ($('#tabGacha') && $('#tabGacha').classList.contains('on')) renderGacha();
  }
  async function reload(quiet) {
    try { await loadAll(); renderChat(); if ($('#tabLetters').classList.contains('on')) renderLetters(); if (!quiet) toast('새로 불러왔어요', 1200); }
    catch (e) { handleErr(e); }
  }
  var avatarURL = '';
  async function applyProfile() {
    $('#hName').textContent = aiName();
    document.title = aiName();
    updateBusy();
    var p = cfg.ai_photo;
    avatarURL = '';
    if (p) { try { avatarURL = await Core.imageURL(p); } catch (e) { avatarURL = ''; } }
    paintAvatar($('#hAv'));
    $$('#list .av:not(.blank)').forEach(paintAvatar);
    var n = $('#notice');
    var noModel = !((cfg.models || {}).main || []).concat((cfg.models || {}).light || []).some(function (x) { return String(x).trim(); });
    if (!cfg.ai_name || noModel) {
      n.innerHTML = '설정에서 <b>' + (!cfg.ai_name ? '이름·프롬프트' : '') + (!cfg.ai_name && noModel ? '와 ' : '') + (noModel ? '모델 이름' : '') + '</b>을 먼저 저장해 주세요.';
      n.classList.remove('hide');
    } else n.classList.add('hide');
  }
  function paintAvatar(el) {
    if (!el) return;
    el.style.backgroundImage = avatarURL ? 'url("' + avatarURL + '")' : '';
    el.textContent = avatarURL ? '' : aiName().slice(0, 1);
  }

  // ---------------------------------------------------------------- AI 실행 줄 세우기
  //   GitHub 는 같은 그룹에서 '대기 중' 실행을 하나만 남기고 나머지를 취소한다.
  //   그래서 이 기기에서는 runAI 를 한 번에 하나씩만 부른다 (앞 실행이 끝나야 다음 실행).
  var AI = { running: null, queue: [] };
  function requestAI(mode, inputs) {
    if (mode === 'chat') {                       // 아직 시작 안 한 chat 이 줄에 있으면 그걸로 같이 (여러 번 보내도 한 번)
      var q = AI.queue.filter(function (j) { return j.mode === 'chat'; })[0];
      if (q) return q.promise;
    }
    var job = { mode: mode, inputs: inputs || {} };
    job.promise = new Promise(function (res) { job.resolve = res; });
    AI.queue.push(job);
    pumpAI(); updateBusy();
    return job.promise;
  }
  async function pumpAI() {
    if (AI.running || !AI.queue.length) return;
    var job = AI.queue.shift();
    AI.running = job; updateBusy();
    var result = 'failure';
    try {
      await savesDone();                        // 저장 중이면 저장이 끝난 뒤 실행
      var old = store.updated_at;
      result = await Core.runAI(job.mode, job.inputs);
      if (result === 'success') {
        var cur = await Core.reloadUntilChanged(CHAT, clone(CHAT_FALLBACK), old);
        setStore(cur);
      }
    } catch (e) { handleErr(e); result = 'failure'; }
    if (job.mode === 'chat') chatFailed = result !== 'success';
    AI.running = null;
    job.resolve(result);
    renderChat(); if ($('#tabLetters').classList.contains('on')) renderLetters();
    updateBusy();
    pumpAI();
  }
  var D_CHAT_BUSY = false;
  function busyWith(mode, date) {
    if (mode === 'chat' && D_CHAT_BUSY) return true;
    var all = (AI.running ? [AI.running] : []).concat(AI.queue);
    return all.some(function (j) { return j.mode === mode && (!date || j.inputs.date === date); });
  }
  function updateBusy() {
    var s = '';
    if (busyWith('chat')) s = '입력 중…';
    else if (busyWith('letter')) s = '편지 쓰는 중…';
    else if (busyWith('reply')) s = '답글 쓰는 중…';
    else if (busyWith('memory')) s = '기억 정리 중…';
    else if (busyWith('feed') || busyWith('feedpost') || (typeof D_FEED_BUSY !== 'undefined' && D_FEED_BUSY)) s = '타임라인 보는 중…';
    $('#hSub').textContent = s || headSub();
    var st = (store.status || {}).text || '';
    var hs = $('#hStat');
    if (!hs && $('#hSub')) {                    // 옛 화면(index.html)이 캐시에 남아 있어도 안 깨지게
      hs = document.createElement('small'); hs.id = 'hStat'; hs.className = 'hstat hide';
      $('#hSub').insertAdjacentElement('afterend', hs);
    }
    if (hs) { hs.textContent = st; hs.classList.toggle('hide', !st || !!s); }
  }
  function headSub() {
    var md = store.mood || {}, mt = md.t ? ((md.e ? md.e + ' ' : '') + md.t) : '';
    return [ddayText(), mt].filter(Boolean).join(' · ');
  }

  // 저장 추적 (modifyJSON 이 끝나기 전엔 AI 를 부르지 않음)
  var saving = [];
  function track(p) { saving.push(p); var rm = function () { saving = saving.filter(function (x) { return x !== p; }); }; p.then(rm, rm); return p; }
  function savesDone() { return Promise.all(saving.map(function (p) { return p.catch(function () {}); })); }
  function saveChat(mutate, message) { return track(Core.modifyJSON(CHAT, clone(CHAT_FALLBACK), mutate, message)).then(function (d) { setStore(d); return d; }); }

  // ---------------------------------------------------------------- 채팅 그리기
  var list = $('#list');
  function msgHTML(m, prev, next, opts) {
    opts = opts || {};
    var me = m.from === 'me';
    var shown = oocStrip(m.text);
    var group = function (a, b) { return a && b && a.from === b.from && a.at.slice(0, 16) === b.at.slice(0, 16); };
    var first = !group(prev, m), last = !group(m, next);
    var inner = '', parts = [];
    var photo = PHOTO_RE.exec((m.text || '').trim());      // (사진: …) — 세가가 보낸 것도, 내가 글로 보낸 것도 사진 카드로
    if (m.sticker) parts.push('<img class="stk" src="stickers/' + esc(m.sticker) + '.svg" alt="이모티콘">');
    else if (m.callLog || m.call) parts.push(callCardHTML(m));
    else if (m.card) parts.push(cardHTML(m.card));
    else if (photo) parts.push('<div class="photo pd" data-pid="' + esc(m.id) + '">' + sceneSVG(photo[1], m.at, m.id) + '<span>' + esc(photo[1]) + '</span></div>');
    else {
      if (m.img) parts.push('<img class="pic ' + (m.land ? 'land' : 'port') + '" data-img="' + esc(m.img) + '" alt="사진">');
      if (shown) parts.push('<div class="bub' + (m.img ? '' : ' top') + '">' + linkify(esc(shown)) + (first && !m.img ? '<i class="deco"></i>' : '') + '</div>');
      else if (!m.img && hasOOC(m.text)) parts.push('<span class="chip" data-ooc="1">OOC</span>');
      else if (!m.img) parts.push('<div class="bub top">' + esc(m.text || '') + '</div>');
    }
    inner = parts.length > 1 ? '<div class="stack">' + parts.join('') + '</div>' : parts.join('');
    var rx = me ? m.react_ai : m.react_me;
    var meta = '<div class="meta">' + (rx ? '<span class="react" data-react="1">' + esc(rx) + '</span>' : '') + (m.fav ? '<span class="fav">♥</span>' : '') +
      (opts.retry ? '<button class="retry" data-retry="1" aria-label="다시 요청">↻</button>' : '') +
      (last ? '<span>' + esc(hm(m.at)) + '</span>' : '') + '</div>';
    return '<div class="msg ' + (me ? 'me' : 'ai') + (first ? ' first' : '') + '" data-mid="' + esc(m.id) + '">' +
      (!me ? (first ? '<div class="av"></div>' : '<div class="av blank"></div>') : '') +
      '<div class="col">' + (!me && first ? '<div class="name">' + esc(aiName()) + '</div>' : '') +
      '<div class="line">' + inner + meta + '</div></div></div>';
  }
  function bubblesHTML(rows, opts) {
    var h = '', day = '';
    rows.forEach(function (m, i) {
      var d = (m.at || '').slice(0, 10);
      if (d !== day) { h += '<div class="day"><span>' + esc(dayLabel(d)) + '</span></div>'; day = d; }
      h += msgHTML(m, rows[i - 1], rows[i + 1], opts && opts.retryId === m.id ? { retry: true } : null);
    });
    return h;
  }
  function unanswered() {    // AI 가 아직 답하지 않은 내 메시지 (OOC 만 있던 것은 빼고)
    var upto = store.answered_upto || '';
    return store.chat.filter(function (r) { return r.from === 'me' && r.at > upto && r.call !== 'end' && (oocStrip(r.text) || r.img || r.sticker || r.card || r.call === 'start'); });
  }
  function renderChat(keepPos) {
    var atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
    var prevH = list.scrollHeight, prevTop = list.scrollTop;
    var all = store.chat;
    var start = Math.max(0, all.length - renderCount);
    var rows = collapseCalls(all.slice(start));
    var pend = unanswered().filter(function (r) { return !r.incall; });
    var typing = busyWith('chat');
    var retryId = null;
    if (!typing && pend.length) {
      var lastMine = pend[pend.length - 1];
      if (chatFailed || ageMs(lastMine.at) > 3 * 60 * 1000) retryId = lastMine.id;
    }
    var h = start > 0 ? '<div class="more">위로 올리면 더 보여요</div>' : '';
    h += bubblesHTML(rows, { retryId: retryId });
    if (typing) h += '<div class="msg ai first typing"><div class="av"></div><div class="col"><div class="name">' + esc(aiName()) + '</div><div class="line"><div class="bub"><i></i><i></i><i></i></div></div></div></div>';
    if (!all.length && !typing) h = '<div class="empty">' + esc(aiName()) + '에게 첫 메시지를 보내 보세요</div>';
    list.innerHTML = h;
    $$('#list .av:not(.blank)').forEach(paintAvatar);
    loadImages(list);
    if (keepPos) list.scrollTop = prevTop + (list.scrollHeight - prevH);
    else if (atBottom || keepPos === false) scrollBottom();
  }
  function scrollBottom() { requestAnimationFrame(function () { list.scrollTop = list.scrollHeight; }); }
  function loadImages(root) {
    $$('img[data-img]', root).forEach(function (el) {
      Core.imageURL(el.dataset.img).then(function (u) { if (u) el.src = u; }).catch(function () {});
    });
  }
  list.addEventListener('scroll', function () {
    if (list.scrollTop < 40 && renderCount < store.chat.length) { renderCount += 200; renderChat(true); }
  });
  var lastTap = { id: null, t: 0 };
  list.addEventListener('click', function (e) {
    var img = e.target.closest('img[data-img]');
    if (img && img.src) return showImage(img.src);
    var pd = e.target.closest('.photo.pd');
    if (pd) return showPhoto(pd.dataset.pid);
    if (e.target.closest('[data-redial]')) return startCall();
    var vmc = e.target.closest('[data-vm]'); if (vmc) { vmc.classList.toggle('open'); return; }
    var cl = e.target.closest('.callcard.log');
    if (cl) { var cc = cl.dataset.cid; return openCallScreen(cc, callEnded(cc) || ageMs(callRows(cc)[0].at) > 3 * 3600 * 1000); }
    if (e.target.closest('[data-retry]')) { chatFailed = false; renderChat(); return runChat(); }
    var rb = e.target.closest('[data-react]');
    if (rb) { var mm = findMsg(rb.closest('[data-mid]').dataset.mid); if (mm && mm.from === 'ai') return reactPicker(mm.id); return; }
    var chip = e.target.closest('[data-ooc]');
    if (chip) {                                  // 두 번 누르면 원문 수정 창
      var id = chip.closest('[data-mid]').dataset.mid, now = Date.now();
      if (lastTap.id === id && now - lastTap.t < 400) { lastTap.id = null; editMsg(id); }
      else lastTap = { id: id, t: now };
    }
  });
  list.addEventListener('dblclick', function (e) { var chip = e.target.closest('[data-ooc]'); if (chip) editMsg(chip.closest('[data-mid]').dataset.mid); });
  longPress(list, '.msg[data-mid]:not(.typing) .bub, .msg[data-mid] .photo, .msg[data-mid] .pic, .msg[data-mid] .chip, .msg[data-mid] .stk, .msg[data-mid] .gcard', function (el) {
    openMsgMenu(el.closest('[data-mid]').dataset.mid);
  });

  function findMsg(id) { return store.chat.filter(function (m) { return m.id === id; })[0]; }
  function openMsgMenu(id) {
    var m = findMsg(id); if (!m) return;
    var items = [
      { label: m.fav ? '♥ 하트 빼기' : '♡ 하트', fn: function () { toggleFav(id); } },
      { label: '수정', fn: function () { editMsg(id); } },
      { label: '복사', fn: function () { copyText(m.text || ''); } },
      { label: '삭제', danger: true, fn: function () { deleteMsg(id); } }
    ];
    if (m.from === 'ai') items.splice(1, 0, { label: '😊 반응 달기', fn: function () { reactPicker(id); } });
    menu(m.sticker ? '(이모티콘)' : (m.text || '(사진)'), items);
  }
  var REACTS = ['❤️', '😂', '🥺', '😢', '😮', '👍', '🔥', '😡'];
  function reactPicker(id) {
    var m = findMsg(id); if (!m) return;
    var box = $('#menuIn'), wrap = $('#menu');
    box.innerHTML = '<div class="prev">' + esc(m.text || '(사진)') + '</div><div class="emoji-row">' +
      REACTS.map(function (e) { return '<button data-e="' + e + '" class="' + (m.react_me === e ? 'on' : '') + '">' + e + '</button>'; }).join('') + '</div>' +
      (m.react_me ? '<button data-e="">반응 지우기</button>' : '');
    wrap.classList.remove('hide');
    wrap.onclick = function (ev) {
      var b = ev.target.closest('button[data-e]');
      if (b || ev.target === wrap) { wrap.classList.add('hide'); wrap.onclick = null; }
      if (b) setReact(id, b.dataset.e);
    };
  }
  async function setReact(id, e) {
    var m = findMsg(id); if (!m) return;
    var old = m.react_me;
    if (e) m.react_me = e; else delete m.react_me;
    renderChat(true);
    try { await saveChat(function (d) { d.chat.forEach(function (x) { if (x.id === id) { if (e) x.react_me = e; else delete x.react_me; } }); }, '반응'); renderChat(true); }
    catch (er) { if (old) m.react_me = old; else delete m.react_me; renderChat(true); handleErr(er); }
  }
  async function toggleFav(id) {
    var m = findMsg(id); if (!m) return;
    var v = !m.fav;
    m.fav = v; renderChat(true);
    try { await saveChat(function (d) { d.chat.forEach(function (x) { if (x.id === id) { if (v) x.fav = true; else delete x.fav; } }); }, '하트'); renderChat(true); }
    catch (e) { m.fav = !v; renderChat(true); handleErr(e); }
  }
  async function editMsg(id) {
    var m = findMsg(id); if (!m) return;
    var t = await ask({ title: '메시지 수정', input: m.text || '', ok: '저장' });
    if (t == null || t === m.text) return;
    try { await saveChat(function (d) { d.chat.forEach(function (x) { if (x.id === id) x.text = t; }); }, '수정'); renderChat(true); toast('고쳤어요'); }
    catch (e) { handleErr(e); }
  }
  async function deleteMsg(id) {
    if (!(await ask({ text: '이 말풍선을 지울까요?', ok: '삭제', danger: true }))) return;
    try { await saveChat(function (d) { d.chat = d.chat.filter(function (x) { return x.id !== id; }); }, '삭제'); renderChat(true); }
    catch (e) { handleErr(e); }
  }

  // ---------------------------------------------------------------- 보내기
  var input = $('#input'), attached = null, sendTimer = null, lastKey = 0;
  var REPLY_WAIT = 7000;            // 마지막으로 보내고 7초 동안 더 안 보내면 그때 한꺼번에 답장
  function scheduleReply() {
    clearTimeout(sendTimer);
    sendTimer = setTimeout(function () {
      sendTimer = null;
      if (input.value.trim() && Date.now() - lastKey < 20000) return scheduleReply();   // 아직 치는 중이면 기다림
      runChat();
    }, directOn() ? 5000 : REPLY_WAIT);
  }
  input.addEventListener('input', function () { lastKey = Date.now(); if (sendTimer) scheduleReply(); });
  function autosize() {
    input.style.height = 'auto'; input.style.height = Math.min(140, input.scrollHeight) + 'px';
    $('#btnSend').disabled = !input.value.trim() && !attached;
  }
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); send(); }
  });
  input.addEventListener('focus', function () { if (!matchMedia('(pointer: fine)').matches) document.body.classList.add('kb'); setTimeout(scrollBottom, 250); });
  input.addEventListener('blur', function () { document.body.classList.remove('kb'); });
  $('#btnSend').addEventListener('mousedown', function (e) { e.preventDefault(); });   // 보내도 키보드 유지
  $('#btnSend').addEventListener('click', send);
  $('#btnPlus').addEventListener('click', function () { $('#file').click(); });
  $('#file').addEventListener('change', function (e) {
    var f = e.target.files[0]; e.target.value = ''; if (!f) return;
    clearAttach(); attached = { file: f, url: URL.createObjectURL(f) };
    $('#attachImg').src = attached.url; $('#attach').classList.remove('hide'); autosize();
  });
  $('#attachX').addEventListener('click', clearAttach);
  function clearAttach() { if (attached) URL.revokeObjectURL(attached.url); attached = null; $('#attach').classList.add('hide'); autosize(); }

  var sending = false;
  async function send() {
    var text = input.value.replace(/\s+$/, '');
    if ((!text.trim() && !attached) || sending) return;
    sending = true; $('#btnSend').disabled = true;
    var att = attached, m = { id: uid('m'), from: 'me', text: text.trim() ? text : '', at: stamp() };
    input.value = ''; autosize();
    try {
      if (att) {
        toast('사진 올리는 중…', 8000);
        var up = await track(Core.uploadImage(att.file, 'chat'));
        m.img = up.path; m.land = up.land;
        clearAttach(); toast('', 1);
      }
      m.at = stamp();
      store.chat.push(m); renderChat(false);
      await saveChat(function (d) { if (!d.chat.some(function (x) { return x.id === m.id; })) { d.chat.push(m); if (oocStrip(m.text) || m.img) msgPoint(d); } }, '메시지');
      renderChat();
      if (!oocStrip(m.text) && !m.img) { toast('다음 답부터 반영돼요'); return; }     // OOC 만 → 저장만
      scheduleReply();                                                                // 조금 더 안 보내면 답장
    } catch (e) {
      store.chat = store.chat.filter(function (x) { return x.id !== m.id; }); renderChat();
      if (!input.value) input.value = text; autosize();
      handleErr(e);
    } finally { sending = false; autosize(); }
  }
  // ---------------------------------------------------------------- 이모티콘
  var STK = [];
  fetch('stickers/stickers.json', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : []; }).then(function (j) { STK = j || []; paintStk(); }).catch(function () {});
  function paintStk() {
    var p = $('#stkPanel'); if (!p) return;
    $('#btnStk').classList.toggle('hide', !STK.length);
    p.innerHTML = STK.filter(function (x) { return !x.gacha || owned(x.id); }).map(function (x) { return '<button type="button" data-stk="' + esc(x.id) + '" aria-label="' + esc(x.label) + '"><img src="stickers/' + esc(x.id) + '.svg" alt=""></button>'; }).join('');
  }
  $('#btnStk').addEventListener('mousedown', function (e) { e.preventDefault(); });   // 키보드가 먼저 닫히며 화면이 밀려 탭이 빗나가지 않게
  $('#btnStk').addEventListener('click', function () {
    var p = $('#stkPanel'); p.classList.toggle('hide');
    if (!p.classList.contains('hide')) { input.blur(); document.body.classList.remove('kb'); scrollBottom(); }
  });
  $('#stkPanel').addEventListener('click', function (e) { var b = e.target.closest('[data-stk]'); if (b) { $('#stkPanel').classList.add('hide'); sendSticker(b.dataset.stk); } });
  async function sendSticker(sid) {
    var m = { id: uid('m'), from: 'me', text: '', sticker: sid, at: stamp() };
    store.chat.push(m); renderChat(false);
    try {
      await saveChat(function (d) { if (!d.chat.some(function (x) { return x.id === m.id; })) { d.chat.push(m); msgPoint(d); } }, '이모티콘');
      renderChat();
      scheduleReply();
    } catch (e) { store.chat = store.chat.filter(function (x) { return x.id !== m.id; }); renderChat(); handleErr(e); }
  }



  // ---------------------------------------------------------------- 사진 일기: (사진: 설명) → 그림
  //   설명 글의 낱말(장소 · 시간 · 날씨 · 소품)을 보고 납작한 그림을 그려요. 같은 글이면 항상 같은 그림.
  var SC_BG = [
    ['room', /(^|[^가-힣])방(?=$|[^가-힣]|에|이|안|으로)|침대|이불|책상|소파|거실|침실|작업실|베개|담요/g],
    ['cafe', /카페|커피숍|디저트 ?가게|빵집|레스토랑|식당|테이블|라떼/g],
    ['sea', /바다|해변|파도|항구|포지타노|(^|[^가-힣])섬(?=$|[^가-힣]|에|이)|모래사장|배 위|요트|수평선/g],
    ['mountain', /(^|[^가-힣])산(?=$|[^가-힣]|에|이|을|속|길|꼭대기|위)|설산|알프스|융프라우|봉우리|스키|하이킹|설경|만년설|그린델발트/g],
    ['field', /목장|초원|풀밭|들판|잔디|언덕|양떼|젖소|울타리|농장/g],
    ['forest', /숲|나무|공원|산책로|정원/g],
    ['city', /도시|거리|빌딩|야경|시내|골목|기차역|타워|도쿄|서울|[0-9]+층|창밖|간판|네온|광장/g]
  ];
  var SC_ITEM = [
    ['sheep', /양(?!말|념|보|파|쪽|손|이 )/], ['cow', /젖소|소가|소 한|소 두|누운 소|게으른 소/], ['snowman', /눈사람/],
    ['cherry', /체리/], ['strawberry', /딸기/], ['cat', /고양이|냥이/], ['cake', /케이크|디저트|파르페|타르트/],
    ['cup', /커피|라떼|코코아|핫초코|차 한|찻잔|머그|우유/], ['book', /책|동화|일기장/], ['flower', /꽃|장미|튤립/],
    ['ring', /반지|커플링/], ['heart', /하트/], ['lolli', /사탕|막대사탕/]
  ];
  function sceneOf(text, at) {
    var t = String(text || '').replace(/고양이/g, '냥이').replace(/산책|책상/g, function (w) { return w === '산책' ? '걷기' : '데스크'; }), best = null;
    SC_BG.forEach(function (b, i) {
      var ms = t.match(b[1]); if (!ms) return;
      var pos = t.search(b[1]);
      if (!best || ms.length > best.n || (ms.length === best.n && pos < best.pos)) best = { k: b[0], n: ms.length, pos: pos };
    });
    var h = +String(at || '').slice(11, 13);
    var time = /밤|야경|별빛|달빛|자정|새벽|한밤/.test(t) ? 'night' : /노을|해질|석양|저녁|해 질/.test(t) ? 'sunset' : /아침|햇살|일출|해 뜨|모닝|이른/.test(t) ? 'morning' : /낮|오후|점심|한낮/.test(t) ? 'day'
      : (h >= 20 || h < 5) ? 'night' : h < 9 ? 'morning' : h >= 17 ? 'sunset' : 'day';
    var weather = /눈(?=이 |이$|송이|발|보라|이 내|이 와|이 오|이 쌓|덮|길|밭|꽃|사람)|함박눈|첫눈|설경|눈 내|눈 오|눈 쌓|눈 덮|하얀 눈/.test(t) ? 'snow' : /비(?=가|오|내|에 젖|소리|바람)|비 오|비 내|빗|우산|장마|소나기/.test(t) ? 'rain' : /흐림|흐린|구름|안개|잿빛/.test(t) ? 'cloud' : 'clear';
    var items = SC_ITEM.filter(function (x) { return x[1].test(t); }).map(function (x) { return x[0]; }).slice(0, 3);
    return { bg: best ? best.k : (weather === 'snow' ? 'mountain' : 'field'), time: time, weather: weather, items: items };
  }
  function seeded(str) { var s = 0; for (var i = 0; i < str.length; i++) s = (s * 31 + str.charCodeAt(i)) >>> 0; return function () { s = (s * 1103515245 + 12345) >>> 0; return (s >>> 8) / 16777216; }; }
  var SKY = { morning: ['#ffe2cc', '#bfe0ff'], day: ['#86c9ff', '#d8f0ff'], sunset: ['#ffb08a', '#ffe0b0'], night: ['#18213f', '#34406f'] };
  function scItem(k, x, y, s, night) {
    var g = '<g transform="translate(' + x + ' ' + y + ') scale(' + s + ')">', e = '</g>';
    switch (k) {
      case 'sheep': return g + '<g fill="#fff" stroke="#d6d0d8" stroke-width="1">' + [[-10, -4], [0, -8], [10, -4], [-12, 4], [12, 4], [0, 6]].map(function (p) { return '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="8"/>'; }).join('') + '</g><rect x="-9" y="10" width="4" height="9" fill="#4a3c40"/><rect x="5" y="10" width="4" height="9" fill="#4a3c40"/><ellipse cx="15" cy="-4" rx="6" ry="7" fill="#4a3c40"/>' + e;
      case 'cow': return g + '<rect x="-20" y="-12" width="36" height="20" rx="8" fill="#fff"/><ellipse cx="-8" cy="-4" rx="6" ry="5" fill="#3d3438"/><ellipse cx="7" cy="2" rx="5" ry="4" fill="#3d3438"/><rect x="-16" y="6" width="4" height="10" fill="#fff"/><rect x="8" y="6" width="4" height="10" fill="#fff"/><rect x="12" y="-18" width="16" height="14" rx="5" fill="#fff"/><rect x="18" y="-8" width="11" height="6" rx="3" fill="#ffb8c8"/>' + e;
      case 'snowman': return g + '<circle cx="0" cy="4" r="13" fill="#fff" stroke="#d6d0d8"/><circle cx="0" cy="-15" r="9" fill="#fff" stroke="#d6d0d8"/><rect x="-9" y="-9" width="18" height="4" rx="2" fill="#ff6f8f"/><circle cx="-3" cy="-16" r="1.4" fill="#333"/><circle cx="3" cy="-16" r="1.4" fill="#333"/><path d="M0 -13 l6 1.5 -6 1.5z" fill="#ff9a3c"/>' + e;
      case 'cherry': return g + '<path d="M-5 0 Q-2 -16 8 -20 M5 2 Q6 -12 8 -20" stroke="#5a8a3f" stroke-width="2" fill="none"/><circle cx="-6" cy="4" r="7" fill="#e0234a"/><circle cx="6" cy="6" r="7" fill="#c81d3f"/>' + e;
      case 'strawberry': return g + '<path d="M0 14 C-14 6 -14 -6 -8 -8 C-4 -10 4 -10 8 -8 C14 -6 14 6 0 14z" fill="#f0506f"/><path d="M0 -8 l-8 -5 6 0 2 -5 2 5 6 0z" fill="#6fb35a"/><circle cx="-4" cy="0" r="1" fill="#ffe7b8"/><circle cx="4" cy="2" r="1" fill="#ffe7b8"/><circle cx="0" cy="7" r="1" fill="#ffe7b8"/>' + e;
      case 'cat': return g + '<ellipse cx="0" cy="6" rx="12" ry="10" fill="' + (night ? '#f2e6d8' : '#4a3c40') + '"/><circle cx="0" cy="-8" r="9" fill="' + (night ? '#f2e6d8' : '#4a3c40') + '"/><path d="M-8 -12 l1 -9 6 5z M8 -12 l-1 -9 -6 5z" fill="' + (night ? '#f2e6d8' : '#4a3c40') + '"/><circle cx="-3" cy="-8" r="1.6" fill="#ffd36e"/><circle cx="3" cy="-8" r="1.6" fill="#9fd6ff"/><path d="M12 8 q10 -2 8 -14" stroke="' + (night ? '#f2e6d8' : '#4a3c40') + '" stroke-width="4" fill="none" stroke-linecap="round"/>' + e;
      case 'cake': return g + '<rect x="-14" y="-6" width="28" height="18" rx="3" fill="#fff3e6"/><rect x="-14" y="-6" width="28" height="6" rx="3" fill="#ffb8cf"/><rect x="-14" y="4" width="28" height="3" fill="#ffd1df"/><circle cx="0" cy="-10" r="4" fill="#f0506f"/>' + e;
      case 'cup': return g + '<rect x="-10" y="-8" width="18" height="18" rx="4" fill="#fff"/><path d="M8 -4 q7 0 7 5 t-7 5" stroke="#fff" stroke-width="3" fill="none"/><rect x="-8" y="-6" width="14" height="4" rx="2" fill="#b98068"/><path d="M-4 -12 q-3 -4 0 -8 M2 -12 q-3 -4 0 -8" stroke="#fff" stroke-width="1.6" fill="none" opacity=".8"/>' + e;
      case 'book': return g + '<path d="M0 -8 q-10 -5 -18 -2 v20 q8 -3 18 2z" fill="#fff8f0"/><path d="M0 -8 q10 -5 18 -2 v20 q-8 -3 -18 2z" fill="#ffe3ec"/><path d="M-14 -2 h9 M-14 3 h9 M5 -2 h9" stroke="#d9b9a0" stroke-width="1.4"/>' + e;
      case 'flower': return g + '<path d="M0 0 v18" stroke="#6fb35a" stroke-width="2.4"/>' + [0, 72, 144, 216, 288].map(function (a) { return '<ellipse cx="0" cy="-7" rx="4" ry="6" fill="#ff8fb1" transform="rotate(' + a + ')"/>'; }).join('') + '<circle r="3.4" fill="#ffd36e"/>' + e;
      case 'ring': return g + '<circle cx="0" cy="4" r="9" fill="none" stroke="#e7e9f0" stroke-width="3.5"/><path d="M-5 -6 l2.5 -4 h5 l2.5 4 -5 5z" fill="#ff9fc0"/>' + e;
      case 'heart': return g + '<path d="M0 8 C-12 -2 -10 -12 -3 -11 Q0 -10 0 -7 Q0 -10 3 -11 C10 -12 12 -2 0 8z" fill="#ff6f9f"/>' + e;
      case 'lolli': return g + '<rect x="-1.5" y="0" width="3" height="20" fill="#fff"/><circle cx="0" cy="-6" r="10" fill="#ff7f9f"/><path d="M0 -6 m-6 0 a6 6 0 1 1 6 6 a3.6 3.6 0 1 1 -3.6 -3.6" stroke="#fff" stroke-width="2" fill="none"/>' + e;
    }
    return '';
  }
  function sceneSVG(text, at, id) {
    var sc = sceneOf(text, at), R = seeded((id || '') + text), night = sc.time === 'night', i, h = '';
    var sky = SKY[sc.time], W = 320, H = 200;
    if (sc.weather === 'cloud' || sc.weather === 'rain') sky = night ? ['#1c2236', '#3a4258'] : ['#a9b6c8', '#dde3ec'];
    var gid = 'g' + Math.floor(R() * 1e9);
    h += '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + sky[0] + '"/><stop offset="1" stop-color="' + sky[1] + '"/></linearGradient></defs>';
    var indoor = sc.bg === 'room' || sc.bg === 'cafe';
    var skyRect = indoor ? [150, 24, 140, 96] : [0, 0, W, H];
    var outside = '<rect x="' + skyRect[0] + '" y="' + skyRect[1] + '" width="' + skyRect[2] + '" height="' + skyRect[3] + '" fill="url(#' + gid + ')"/>';
    // 해 · 달 · 별
    var sx = indoor ? 250 : 60 + R() * 200, sy = indoor ? 52 : (sc.time === 'sunset' ? 112 : sc.time === 'morning' ? 70 : 44);
    if (night) {
      for (i = 0; i < (indoor ? 5 : 14); i++) outside += '<circle cx="' + (skyRect[0] + R() * skyRect[2]) + '" cy="' + (skyRect[1] + R() * skyRect[3] * .6) + '" r="' + (0.8 + R() * 1.2) + '" fill="#fff" opacity="' + (.5 + R() * .5) + '"/>';
      if (sc.weather === 'clear') outside += '<circle cx="' + sx + '" cy="' + sy + '" r="14" fill="#fff6d6"/><circle cx="' + (sx + 7) + '" cy="' + (sy - 4) + '" r="12" fill="' + sky[0] + '"/>';
    } else if (sc.weather === 'clear') outside += '<circle cx="' + sx + '" cy="' + sy + '" r="' + (sc.time === 'sunset' ? 24 : 18) + '" fill="#fff3c4"/>';
    if (sc.weather !== 'clear' || (!night && R() < .7)) {
      var cc = sc.weather === 'clear' ? '#fff' : night ? '#4a5270' : '#eef1f6';
      for (i = 0; i < (indoor ? 1 : 3); i++) { var cx = skyRect[0] + 20 + R() * (skyRect[2] - 60), cy = skyRect[1] + 18 + R() * 30;
        outside += '<g fill="' + cc + '" opacity=".95"><ellipse cx="' + cx + '" cy="' + cy + '" rx="22" ry="9"/><ellipse cx="' + (cx + 12) + '" cy="' + (cy - 6) + '" rx="13" ry="9"/></g>'; }
    }
    // 배경
    var land = night ? .55 : 1, g = '';
    function dim(c) { return night ? 'color-mix(in srgb, ' + c + ' 55%, #1c2647)' : c; }
    if (sc.bg === 'mountain') {
      g += '<path d="M-10 150 L70 60 L130 125 L190 40 L280 140 L330 110 V200 H-10z" fill="' + dim('#a9b8d6') + '"/>';
      g += '<path d="M70 60 L52 80 L64 78 L74 86 L86 76z M190 40 L168 66 L182 62 L192 72 L206 60z" fill="#fff"/>';
      g += '<path d="M-10 160 Q80 140 160 158 T330 150 V200 H-10z" fill="' + dim(sc.weather === 'snow' ? '#f4f6fb' : '#9fd08a') + '"/>';
    } else if (sc.bg === 'field') {
      g += '<path d="M-10 130 Q70 100 150 124 T330 116 V200 H-10z" fill="' + dim('#b9e09a') + '"/><path d="M-10 156 Q90 136 180 152 T330 146 V200 H-10z" fill="' + dim(sc.weather === 'snow' ? '#f4f6fb' : '#93cf7c') + '"/>';
      for (i = 0; i < 9; i++) g += '<rect x="' + (14 + i * 36) + '" y="128" width="4" height="22" fill="' + dim('#c99a6b') + '"/>';
      g += '<rect x="10" y="133" width="300" height="3" fill="' + dim('#c99a6b') + '"/><rect x="10" y="142" width="300" height="3" fill="' + dim('#c99a6b') + '"/>';
    } else if (sc.bg === 'forest') {
      g += '<rect x="0" y="150" width="320" height="50" fill="' + dim(sc.weather === 'snow' ? '#f4f6fb' : '#8fca7a') + '"/>';
      for (i = 0; i < 11; i++) { var tx = i * 32 + R() * 10, th = 50 + R() * 40;
        g += '<path d="M' + tx + ' ' + (154 - th) + ' L' + (tx - 18) + ' 156 H' + (tx + 18) + 'z" fill="' + dim(i % 2 ? '#4f9a6a' : '#3f8a5e') + '"/>' + (sc.weather === 'snow' ? '<path d="M' + tx + ' ' + (154 - th) + ' l-6 14 h12z" fill="#fff"/>' : ''); }
    } else if (sc.bg === 'sea') {
      g += '<rect x="0" y="122" width="320" height="78" fill="' + dim('#4aa8d8') + '"/>';
      g += '<path d="M20 140 h80 M200 156 h90 M60 176 h110" stroke="#fff" stroke-width="2.4" opacity=".7"/>';
      g += '<path d="M-10 200 V96 Q40 84 90 130 L120 200z" fill="' + dim('#d9b48a') + '"/>';
      ['#ffd1c2', '#fff3b0', '#ffc2d6', '#fff', '#ffe0b0'].forEach(function (c, k) { g += '<rect x="' + (4 + (k % 3) * 22) + '" y="' + (104 + Math.floor(k / 3) * 18 + (k % 3) * 4) + '" width="16" height="13" fill="' + dim(c) + '"/>'; });
      g += '<path d="M228 136 h26 l-4 6 h-18z" fill="#fff"/><path d="M240 134 V112 L254 132z" fill="#fff"/>';
    } else if (sc.bg === 'city') {
      for (i = 0; i < 9; i++) { var bx = i * 36 - 6 + R() * 8, bh = 50 + R() * 70, bw = 28 + R() * 10;
        g += '<rect x="' + bx + '" y="' + (190 - bh) + '" width="' + bw + '" height="' + bh + '" fill="' + (night ? '#202a4c' : dim(['#e8a991', '#f0b8a0', '#d99f8a'][i % 3])) + '"/>';
        for (var wy = 200 - bh; wy < 180; wy += 14) for (var wx = bx + 5; wx < bx + bw - 6; wx += 10) if (R() < (night ? .45 : .2)) g += '<rect x="' + wx + '" y="' + wy + '" width="4" height="6" fill="' + (night ? (R() < .5 ? '#ffd36e' : '#ff9fc0') : '#fff') + '" opacity=".8"/>'; }
      g += '<rect x="0" y="186" width="320" height="14" fill="' + (night ? '#151c36' : dim('#c98d7a')) + '"/>';
    } else {  // 방 · 카페 (실내)
      var wall = sc.bg === 'cafe' ? '#f3dcc6' : '#ffe8ef', floor = sc.bg === 'cafe' ? '#c99a6b' : '#f2c9d6';
      g = '<rect width="320" height="200" fill="' + (night ? '#5a4a66' : wall) + '"/>' + outside + '<rect x="146" y="20" width="148" height="104" fill="none" stroke="#fff" stroke-width="8"/><path d="M220 20 V124 M146 72 H294" stroke="#fff" stroke-width="4"/>' +
        '<rect y="150" width="320" height="50" fill="' + (night ? '#4a3c56' : floor) + '"/>';
      if (sc.bg === 'room') g += '<rect x="10" y="118" width="120" height="44" rx="10" fill="' + (night ? '#8f7aa8' : '#fff') + '"/><rect x="10" y="108" width="40" height="22" rx="8" fill="' + (night ? '#a993bf' : '#ffd1df') + '"/><rect x="40" y="126" width="90" height="36" rx="8" fill="' + (night ? '#7a6694' : '#ffb8cf') + '"/>';
      else g += '<rect x="20" y="140" width="130" height="10" rx="3" fill="#8a5a4a"/><rect x="80" y="150" width="8" height="40" fill="#8a5a4a"/>';
      if (night) g += '<circle cx="60" cy="40" r="40" fill="#ffd36e" opacity=".15"/>';
    }
    if (sc.weather === 'snow') for (i = 0; i < (indoor ? 14 : 40); i++) g += '<circle cx="' + (indoor ? 150 + R() * 140 : R() * W) + '" cy="' + (indoor ? 24 + R() * 96 : R() * H) + '" r="' + (1.2 + R() * 1.6) + '" fill="#fff" opacity=".9"/>';
    if (sc.weather === 'rain') for (i = 0; i < (indoor ? 12 : 36); i++) { var rx = indoor ? 150 + R() * 136 : R() * W, ry = indoor ? 24 + R() * 86 : R() * H;
      g += '<path d="M' + rx + ' ' + ry + ' l-3 9" stroke="#dfe8f5" stroke-width="1.4" opacity=".8"/>'; }
    // 소품
    var spots = indoor ? (sc.bg === 'cafe' ? [[52, 128], [96, 128], [124, 128]] : [[160, 172], [210, 176], [260, 172]]) : [[70, 168], [160, 176], [250, 168]];
    sc.items.forEach(function (k, j) { g += scItem(k, spots[j][0], spots[j][1], indoor && sc.bg === 'cafe' ? .9 : 1.15, night); });
    return '<svg class="scene" viewBox="0 0 320 200" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">' + h + (indoor ? g : outside + g) + '</svg>';
  }


  // ---------------------------------------------------------------- 부재중 전화 · 글로 보는 통화
  //   통화 줄은 대화(chat)에 incall 표시를 달고 저장 → 채팅방엔 '📞 통화' 카드 하나로 접어서 보여 줌
  var CALL_WAIT = 3500;
  var MOODISH = /^[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F\u200D]{1,4}\s*[가-힣]{1,4}(\s[가-힣]{1,4})?$/u;   // 예전 통화에 섞여 들어간 '😊 기분 좋음' 줄은 숨김
  function callSaid(r) { return r.text && !(r.from === 'ai' && !r.sfx && MOODISH.test(r.text.trim())); }                       // 통화 중엔 3.5초만 기다렸다 답
  var call = { cid: null, shown: {}, timer: null, queue: [], playing: false };
  function callRows(cid) { return store.chat.filter(function (r) { return r.incall === cid; }); }
  function callEnded(cid) { return callRows(cid).some(function (r) { return r.call === 'end'; }); }
  function durText(a, b) {
    var s = Math.max(0, Math.round(((b ? Date.parse(b) : Date.now()) - Date.parse(a)) / 1000));
    var m = Math.floor(s / 60); s %= 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  var REACT_TXT = /^\s*[\[(`*]*\s*반응\s*[:：]\s*(\S{1,8}?)\s*[\])`*]*\s*$/;   // 예전에 말풍선으로 와 버린 [반응: 😳] → 내 메시지 반응으로
  function collapseCalls(rows) {
    var out = [], seen = {};
    rows.forEach(function (r) {
      if (r.from === 'ai' && !r.call && !r.incall && !r.card && ECHO_RE.test(String(r.text || '').trim())) return;   // 예전에 잘못 나간 설명 줄은 숨김
      var rm = r.from === 'ai' && !r.call && REACT_TXT.exec(r.text || '');
      if (rm) {
        for (var k = out.length - 1; k >= 0; k--) if (out[k].from === 'me') { if (!out[k].react_ai) out[k] = Object.assign({}, out[k], { react_ai: rm[1] }); break; }
        return;
      }
      if (!r.incall) return out.push(r);
      if (seen[r.incall]) return;
      seen[r.incall] = 1;
      var all = callRows(r.incall), en = all.filter(function (x) { return x.call === 'end'; })[0];
      out.push({ id: 'call_' + r.incall, from: 'me', text: '', at: all[0].at,
                 callLog: { cid: r.incall, start: all[0].at, end: en ? en.at : '', n: all.filter(callSaid).length } });
    });
    return out;
  }
  function callCardHTML(m) {
    if (m.callLog) {
      var c = m.callLog, live = !c.end && ageMs(c.start) < 3 * 3600 * 1000;
      return '<div class="callcard log" data-cid="' + esc(c.cid) + '"><i>📞</i><div><b>' + (live ? '통화 중' : '통화') + '</b><small>' +
        (c.end ? durText(c.start, c.end) : live ? '눌러서 돌아가기' : '연결 끊김') + ' · 대화 ' + c.n + '줄</small></div></div>';
    }
    if (m.call === 'missed') return '<div class="callcard missed"><i>📞</i><div><b>부재중 전화</b><small>' + esc(hm(m.at)) + '</small></div><button data-redial="1">다시 걸기</button></div>';
    if (m.call === 'vm') {
      var w = ''; var R = seeded(m.id || 'v');
      for (var i = 0; i < 16; i++) w += '<i style="height:' + (6 + Math.round(R() * 16)) + 'px"></i>';
      var sec = Math.max(4, Math.min(40, Math.round((m.text || '').length / 6)));
      return '<div class="vmcard" data-vm="1"><div class="vm-top"><span class="pl">▶</span><div class="wave">' + w + '</div><small>0:' + (sec < 10 ? '0' : '') + sec + '</small></div>' +
        '<p class="vm-text">🎙️ ' + esc(m.text || '') + '</p></div>';
    }
    return '';
  }
  function ensureCallScreen() {
    var el = $('#callScr'); if (el) return el;
    el = document.createElement('div'); el.id = 'callScr'; el.className = 'callscr hide';
    el.innerHTML = '<div class="cs-top"><div class="av cs-av"></div><h2 class="cs-name"></h2><div class="cs-tm"></div></div>' +
      '<div class="cs-lines"></div>' +
      '<div class="cs-input hide"><input type="text" placeholder="말하기…" enterkeyhint="send"><button class="cs-send">↑</button></div>' +
      '<div class="cs-btns"><button class="cs-talk" aria-label="말하기">💬</button><button class="cs-end" aria-label="끊기">📞</button></div>';
    document.body.appendChild(el);
    $('.cs-talk', el).onclick = function () { var ip = $('.cs-input', el); ip.classList.toggle('hide'); if (!ip.classList.contains('hide')) $('input', ip).focus(); };
    $('.cs-send', el).onclick = callSay;
    $('input', el).addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); callSay(); } });
    $('.cs-end', el).onclick = endCall;
    el.addEventListener('click', function (e) { if (el.classList.contains('ended') && !e.target.closest('.cs-lines')) closeCallScreen(); });
    return el;
  }
  function openCallScreen(cid, view) {
    var el = ensureCallScreen();
    call.cid = cid; call.view = !!view; call.shown = {}; call.queue = []; call.painted = {}; call.failed = false;
    call.linked = !!view || callRows(cid).some(function (r) { return r.from === 'ai'; }); call.linkAt = 0;
    callRows(cid).forEach(function (r) { if (r.from === 'ai' || view) call.shown[r.id] = 1; });
    $('.cs-name', el).textContent = aiName();
    paintAvatar($('.cs-av', el));
    el.classList.toggle('ended', !!view);
    $('.cs-btns', el).classList.toggle('hide', !!view);
    $('.cs-input', el).classList.add('hide');
    el.classList.remove('hide');
    clearInterval(call.timer);
    call.timer = setInterval(paintCall, 700);
    paintCall();
  }
  function closeCallScreen() { var el = $('#callScr'); if (el) el.classList.add('hide'); clearInterval(call.timer); call.cid = null; }
  function paintCall() {
    var el = $('#callScr'); if (!el || !call.cid) return;
    var rows = callRows(call.cid), st = rows[0], en = rows.filter(function (r) { return r.call === 'end'; })[0];
    var hasAi = rows.some(function (r) { return r.from === 'ai'; });
    if (hasAi && !call.linked) {               // 신호 가다가 '받는' 순간: 잠깐 '통화 연결됨' 보여 주고 말 시작
      call.linked = true; call.linkAt = Date.now();
      if (navigator.vibrate) navigator.vibrate(60);
      setTimeout(paintCall, 1700);
    }
    var linking = call.linkAt && Date.now() - call.linkAt < 1600;
    el.classList.toggle('ringing', !hasAi && !en && !call.view && !call.failed);
    el.classList.toggle('linking', !!linking);
    // 새로 온 캐릭터 말은 한 줄씩 차례로 (자막처럼)
    rows.forEach(function (r) { if (r.from === 'ai' && !call.shown[r.id] && call.queue.indexOf(r.id) < 0) call.queue.push(r.id); });
    if (call.queue.length && !call.playing && !linking) {
      call.playing = true;
      setTimeout(function () { call.shown[call.queue.shift()] = 1; call.playing = false; paintCall(); }, 1300);
    }
    var said = rows.filter(function (r) { return callSaid(r) && (r.from === 'me' || call.shown[r.id]); });
    var waiting = !en && (busyWith('chat') || directBusy || call.queue.length || (call.view ? false : unanswered().some(function (r) { return r.incall === call.cid; })));
    var aiFirst = rows.filter(function (r) { return r.from === 'ai'; })[0];
    $('.cs-tm', el).textContent = en ? '통화 종료 · ' + durText(st.at, en.at) : !hasAi ? (call.failed ? '연결 실패 · 끊고 다시 걸어 주세요' : '신호 가는 중' + '...'.slice(0, Math.floor(Date.now() / 700) % 4) + (ageMs(st.at) > 70000 ? ' (조금 오래 걸려요)' : '')) : linking ? '통화 연결됨' : '통화 중 · ' + durText(call.linkAt ? new Date(call.linkAt).toISOString() : aiFirst.at);
    var box = $('.cs-lines', el), atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    call.painted = call.painted || {};
    box.innerHTML = said.map(function (r) {
      var fresh = !call.painted[r.id]; call.painted[r.id] = 1;
      return '<p class="' + (r.from === 'me' ? 'me' : r.sfx ? 'sfx' : 'ai') + (fresh ? ' new' : '') + '">' + esc(r.sfx ? '(' + r.text + ')' : r.text) + '</p>'; }).join('') +
      (waiting && hasAi && !linking ? '<p class="ai dim">말하는 중…</p>' : '');
    if (atEnd) box.scrollTop = box.scrollHeight;
  }
  async function startCall() {
    if (call.cid && !callEnded(call.cid)) return openCallScreen(call.cid);
    var cid = uid('c');
    var m = { id: uid('m'), from: 'me', text: '', call: 'start', incall: cid, at: stamp() };
    store.chat.push(m);
    openCallScreen(cid);
    renderChat(false);
    try {
      var saving = saveChat(function (d) { if (!d.chat.some(function (x) { return x.id === m.id; })) d.chat.push(m); }, '전화 걸기');
      if (directOn()) callDirect();            // 바로 부를 땐 저장을 기다리지 않고 같이 (더 빨리 받음)
      await saving;
      if (!directOn()) runChat();
    } catch (e) { store.chat = store.chat.filter(function (x) { return x.id !== m.id; }); closeCallScreen(); renderChat(); handleErr(e); }
  }
  async function callSay() {
    var el = $('#callScr'), ip = $('.cs-input input', el), t = ip.value.trim();
    if (!t || !call.cid) return;
    ip.value = '';
    var m = { id: uid('m'), from: 'me', text: t, incall: call.cid, at: stamp() };
    store.chat.push(m); paintCall();
    try {
      await saveChat(function (d) { if (!d.chat.some(function (x) { return x.id === m.id; })) d.chat.push(m); }, '통화');
      clearTimeout(sendTimer); sendTimer = setTimeout(function () { sendTimer = null; callReply(); }, directOn() ? 1800 : CALL_WAIT);
    } catch (e) { store.chat = store.chat.filter(function (x) { return x.id !== m.id; }); paintCall(); handleErr(e); }
  }
  async function endCall() {
    var cid = call.cid; if (!cid) return closeCallScreen();
    var m = { id: uid('m'), from: 'me', text: '', call: 'end', incall: cid, at: stamp() };
    store.chat.push(m);
    closeCallScreen(); renderChat(false);
    toast('📞 통화 종료 · ' + durText(callRows(cid)[0].at, m.at));
    try { await saveChat(function (d) { if (!d.chat.some(function (x) { return x.id === m.id; })) d.chat.push(m); }, '전화 끊기'); }
    catch (e) { handleErr(e); }
  }
  (function addCallButton() {                 // 헤더에 📞 (옛 index.html 이 캐시에 있어도 되게 코드로 추가)
    if ($('#btnCall') || !$('#btnSearch')) return;
    var b = document.createElement('button'); b.className = 'ico'; b.id = 'btnCall'; b.setAttribute('aria-label', '전화 걸기'); b.textContent = '📞';
    $('#btnSearch').insertAdjacentElement('beforebegin', b);
    b.onclick = function () { if (cfg.call_on === false) return toast('설정에서 전화를 켜 주세요'); startCall(); };
  })();


  // ---------------------------------------------------------------- 타임라인 (공계 · 비계 · 내 계정)
  //   timeline.json 이 있는 앱에서만 탭이 생김. 글은 data/chat.json 의 feed 칸 (암호화).
  var TL = null, tlView = 'official', tlOpen = null, tlTimer = null, tlTrend = null, tlQuery = '', tlDetail = null;
  var FAN_E = ['🐰', '🌙', '🐱', '🍰', '🦊', '🌸', '🐻', '⭐', '🍓', '🐶', '🫧', '🎀'];
  fetch('timeline.json', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
    if (!j) return;
    TL = j; setupFeedTab();
  }).catch(function () {});
  function setupFeedTab() {
    if ($('#tabFeed')) return;
    var sec = document.createElement('section'); sec.className = 'tab'; sec.id = 'tabFeed';
    sec.innerHTML = '<header class="bar"><b class="bar-title">타임라인</b><button class="ico" id="tlNew" aria-label="새 글 불러오기">✨</button><button class="ico" id="tlWrite" aria-label="글쓰기">✏️</button></header>' +
      '<div class="tl-seg"><button data-tl="official">🌐 공계</button><button data-tl="secret">🔒 비계</button><button data-tl="mine">💗 내 계정</button><button data-tl="friends" hidden>👥 친구</button></div>' +
      '<div class="scroll" id="tlBody"></div>';
    var g = $('#tabGacha'); g.parentNode.insertBefore(sec, g);
    if (SNS) {                                    // SNS 앱: 타임라인이 첫 화면, 🔔 로 알림 켜고 끄기
      var bell = document.createElement('button'); bell.className = 'ico'; bell.id = 'tlSetBtn'; bell.setAttribute('aria-label', '설정'); bell.textContent = '⚙️';
      $('.bar', sec).insertBefore(bell, $('#tlNew', sec));
      var sb = document.createElement('button'); sb.className = 'ico'; sb.id = 'tlSearchBtn'; sb.setAttribute('aria-label', '검색'); sb.textContent = '🔍';
      $('.bar', sec).insertBefore(sb, bell);
      sb.onclick = function () { tlView = 'search'; tlTrend = null; tlDetail = null; renderFeed(); $('#tlBody').scrollTop = 0; };
      bell.onclick = openSnsSet;
      var fab = document.createElement('button'); fab.className = 'tl-fab'; fab.id = 'tlFab'; fab.setAttribute('aria-label', '글쓰기'); fab.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
      fab.onclick = function () { writePost(); }; sec.appendChild(fab);
      var hb = document.createElement('button'); hb.className = 'ph-tohome'; hb.textContent = '‹ 홈'; hb.onclick = phHome;
      $('.bar', sec).insertBefore(hb, $('.bar', sec).firstChild);
      document.addEventListener('visibilitychange', function () { if (!document.hidden && $('#phHome').hidden && $('#tabFeed').classList.contains('on')) setTimeout(snsAutoPost, 5000); });
    }
    $$('.tl-seg button', sec).forEach(function (x) { x.onclick = function () { if (tlView === 'search') $('#tlBody').innerHTML = ''; tlDetail = null; tlView = x.dataset.tl; tlOpen = null; tlTrend = null; renderFeed(); $('#tlBody').scrollTop = 0; }; });
    $('#tlNew').onclick = async function () {
      if (busyWith('feedpost') || busyWith('feed') || D_FEED_BUSY) return toast('이미 불러오는 중이에요');
      toast('✨ 타임라인 새로고침 중…' + (directOn('feed') ? '' : ' (30초~1분)'), 2500);
      if (await feedDirect('post')) return;
      if (directOn('feed')) return;          // SNS 는 앱 키로만 (GitHub 키는 안 씀)
      requestAI('feedpost').then(afterFeed); renderFeed();
    };
    $('#tlWrite').onclick = function () { writePost(); };
    $('#tlBody').addEventListener('click', feedClick);
    $('#tlBody').addEventListener('input', function (e) { if (e.target.id === 'tlQ') { tlQuery = e.target.value; tlTrend = null; renderSearch(); } });
  }
  function afterFeed(r) { if (r !== 'success') toast('타임라인을 불러오지 못했어요. 잠시 뒤 다시 해 주세요', 3000); renderFeed(); }
  function tlRaw(k) {         // timeline.json + 설정에서 바꾼 이름·아이디
    var a = Object.assign({}, (TL && TL[k]) || {}), o = (cfg.tl_names || {})[k] || {};
    ['name', 'handle'].forEach(function (x) { if (String(o[x] || '').trim()) a[x] = String(o[x]).trim(); });
    if (a.handle && a.handle.charAt(0) !== '@') a.handle = '@' + a.handle;
    return a;
  }
  // 👥 친구네 페어 (설정에서 소개 붙여넣기) · 🤝 맞팔
  function isFr(by) { return /^fr\d$/.test(by || ''); }
  function frList() { return (((cfg.tl_friends || {}).list) || []).filter(function (x) { return x && isFr(x.id) && String(x.name || '').trim(); }); }
  function frOf(by) { return frList().filter(function (x) { return x.id === by; })[0]; }
  function tlFollow() { var f = cfg.tl_follow || {}; return { om: !!f.om, sm: f.sm !== false }; }
  function mutuals(k) {          // k 와 서로 팔로우하는 계정들
    var fl = tlFollow(), out = [];
    if (k === 'official') { if (fl.om) out.push('mine'); frList().forEach(function (f) { if (f.f_off) out.push(f.id); }); }
    if (k === 'secret') { if (fl.sm) out.push('mine'); frList().forEach(function (f) { if (f.f_sec) out.push(f.id); }); }
    if (k === 'mine') { if (fl.om) out.push('official'); if (fl.sm) out.push('secret'); frList().forEach(function (f) { if (f.f_mine) out.push(f.id); }); }
    if (isFr(k)) { var me = frOf(k) || {}; if (me.f_off) out.push('official'); if (me.f_sec) out.push('secret'); if (me.f_mine) out.push('mine'); frList().forEach(function (f) { if (f.id !== k) out.push(f.id); }); }
    return out;
  }
  function tlFlLine(k) {         // 프로필: 팔로잉 · 팔로워 · 맞팔
    var m = mutuals(k), R = seeded('fl' + (acc(k).handle || k)), ing = m.length, er = m.length;
    if (k === 'official') { ing += 3 + Math.floor(R() * 20); er += 30000 + Math.floor(R() * 170000); }
    else if (k === 'mine' || isFr(k)) { ing += 20 + Math.floor(R() * 200); er += 15 + Math.floor(R() * 150); }
    return '<div class="tw-fl"><span><b>' + shortNum(ing) + '</b> 팔로잉</span><span><b>' + shortNum(er) + '</b> 팔로워</span></div>' +
      (m.length ? '<div class="tw-mut">🤝 맞팔 · ' + m.map(function (x) { return esc(acc(x).name); }).join(', ') + '</div>' : '');
  }
  function dFriends(forFeed) {    // 세가가 아는 친구네 (채팅·SNS 둘 다)
    var fr = frList(); if (!fr.length) return '';
    var u = cfg.user_name || '나', about = String((cfg.tl_friends || {}).about || '').trim().slice(0, 1500);
    var KN = { pub: '공계', ver: '공계·인증', sec: '비계·비공개' };
    var out = '# 아는 커플 (SNS 친구): ' + fr.map(function (f) { return f.name + '(' + acc(f.id).handle + ', id=' + f.id + ', ' + KN[f.kind || 'pub'] + ')'; }).join(' · ') + '\n' +
      '- 계정 종류: 공계는 누구나 보는 공개 계정(팬·남들 눈 의식, 소개에 숨긴다는 건 절대 안 드러냄), 비계는 가까운 사람만 보는 비공개 계정(속마음·꽁냥·짜증 솔직하게).\n' +
      (about ? '- 친구한테 받은 소개 (이 설정 그대로 행동):\n' + about.split('\n').map(function (l) { return '    ' + l; }).join('\n') + '\n' : '') +
      (fr.some(function (f) { return String(f.about || '').trim(); }) ? '- 계정별 소개 (위 전체 소개보다 우선. 이 계정이 어떤 계정인지 꼭 지켜):\n' : '') +
      fr.filter(function (f) { return String(f.about || '').trim(); }).map(function (f) { return '    ' + f.name + ' ' + acc(f.id).handle + ' (id=' + f.id + '): ' + String(f.about).trim().replace(/\s*\n\s*/g, ' / ').slice(0, 900) + '\n'; }).join('') +
      '- 맞팔: ' + fr.map(function (f) { return f.name + ' ↔ ' + [f.f_off ? '네 공계' : '', f.f_sec ? '네 비계' : '', f.f_mine ? u + ' 계정' : ''].filter(Boolean).concat(['서로']).join(', '); }).join(' / ') + '. 맞팔 아닌 사이는 서로 잘 모르는 척.\n' +
      '- 너는 상냥한 사람이 아니야. 이 커플한테도 친절하지 않아: 무심하고 퉁명, 귀찮아하고 칭찬에 인색해. 맞팔이어도 그냥 아는 사이 정도로 짧게 툭. 맞팔이 아니면 거의 상대 안 함. ' + u + '이(가) 그 사람들이랑 친해 보이면 살짝 못마땅해해도 좋아.\n' +
      '- 한 사람이 공계·비계처럼 여러 계정을 쓸 수 있어. 각 계정이 공개인지, 뭘 숨기는 계정인지 소개대로 지켜 (연애 숨기는 공계에 연애티 X — 그 사람 본인도, 연인도).\n' +
      '- 이 커플은 너희랑 다른 세계관 사람들이야. SNS 맞팔로 알게 된 사이. 그쪽 설정(직업·세계·배경)은 소개 그대로 두고 네 세계 것으로 바꾸지 마. 너희 세계 설정도 그쪽에 억지로 섞지 마.\n' +
      (forFeed ? fr.map(function (f) { return f.f_sec ? '- ' + f.name + '은(는) 네 비계랑도 맞팔이라 비계를 알아. 비계에선 너도 반말 속마음 그대로.\n' : '- ' + f.name + '은(는) 네 비계를 몰라. 비계에 오지도, 비계 얘기를 하지도 않아.\n'; }).join('') : '');
    return dJosa(out);
  }
  function acc(k) {
    if (isFr(k)) { var f = frOf(k) || {}, h = hNorm(f.handle); return { name: f.name || '친구', handle: h ? '@' + h : '' }; }
    var a = tlRaw(k);
    if (k === 'mine') return { name: a.name || cfg.user_name || '나', handle: a.handle || '@me' };
    return { name: a.name || aiName(), handle: a.handle || '' };
  }
  function tlAgo(at) {
    var s = Math.max(0, (Date.now() - Date.parse(at)) / 1000);
    if (s < 60) return '방금'; if (s < 3600) return Math.floor(s / 60) + '분'; if (s < 86400) return Math.floor(s / 3600) + '시간';
    var d = new Date(Date.parse(at)); return (d.getMonth() + 1) + '월 ' + d.getDate() + '일';
  }
  function shortNum(n) { n = +n || 0; return n >= 1e4 ? (n / 1e4).toFixed(n >= 1e5 ? 0 : 1).replace(/\.0$/, '') + '만' : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, '') + '천' : String(n); }
  function tlAv(by, c) {
    var h = tlAv0(by, c);
    return (by === 'fan' || /data-avk/.test(h)) ? h : h.replace('<i ', '<i data-avk="' + by + '" ');
  }
  function tlAv0(by, c) {
    if (by === 'official' || by === 'secret' || by === 'mine') {
      var u = tlAvURL(by);
      if (u) return '<i class="tl-av ' + by + ' pic" style="background-image:url(\'' + u + '\')"></i>';
      if (by === 'secret') return '<i class="tl-av secret blank"></i>';
      if (by === 'official') return '<i class="tl-av av official" data-ai="1"></i>';
      return '<i class="tl-av me">' + esc((acc('mine').name || '나').slice(0, 1)) + '</i>';
    }
    if (isFr(by)) { var fu = tlAvURL(by); return fu ? '<i class="tl-av pic" style="background-image:url(\'' + fu + '\')"></i>' : '<i class="tl-av frd">' + esc((acc(by).name || '?').slice(0, 1)) + '</i>'; }
    var R = seeded((c && c.handle) || 'f'); return '<i class="tl-av fan">' + FAN_E[Math.floor(R() * FAN_E.length)] + '</i>';
  }
  function tlName(by, c) {
    if (by === 'fan') return '<b>' + esc(c.name || '익명') + '</b><span>' + esc(c.handle || '') + '</span>';
    var fk = isFr(by) ? (frOf(by) || {}).kind : '';
    var a = acc(by), lock = by === 'secret' || fk === 'sec' ? '<svg class="tl-lock" viewBox="0 0 24 24" aria-label="비공개 계정"><path d="M7 10V7.5a5 5 0 0 1 10 0V10h1.2c.7 0 1.3.6 1.3 1.3v8.4c0 .7-.6 1.3-1.3 1.3H5.8c-.7 0-1.3-.6-1.3-1.3v-8.4c0-.7.6-1.3 1.3-1.3H7zm2.2 0h5.6V7.5a2.8 2.8 0 0 0-5.6 0V10z"/></svg>' : '';
    if (by === 'official' || fk === 'ver') lock = '<svg class="tl-check" viewBox="0 0 24 24" aria-label="인증된 계정"><path d="M12 1.8l2.4 1.8 3-.2 1 2.8 2.6 1.6-.7 2.9 1.2 2.7-2.3 1.9-.3 3-2.9.7-1.6 2.6-2.9-.9L9.6 22.4l-1.9-2.3-3-.3-.7-2.9-2.6-1.6.9-2.9L1.6 9.6l2.3-1.9.3-3 2.9-.7 1.6-2.6 2.9.9z" fill="#1d9bf0"/><path d="M7.5 12.2l3 3 6-6.2" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    return '<b>' + esc(a.name) + lock + '</b><span>' + esc(a.handle) + '</span>' + (by === 'mine' ? '<em class="tl-me">나</em>' : '');
  }
  var tlPics = {};                              // 계정별 프사 (설정에 암호화된 사진 경로 → 화면용 주소)
  function tlAvURL(by) {
    var path = cfg['tl_av_' + by]; if (!path) return '';
    var c = tlPics[by];
    if (c && c.path === path) return c.url || '';
    tlPics[by] = { path: path, url: '' };
    Core.imageURL(path).then(function (u) {
      if (tlPics[by].path !== path) return;
      if (!u) { delete tlPics[by]; return; }
      tlPics[by].url = u; renderFeed();
      $$('[data-avk="' + by + '"]').forEach(function (el) { el.outerHTML = tlAv(by); });   // 설정 화면 · 글쓰기 화면도
    }).catch(function () { setTimeout(function () { if (tlPics[by] && tlPics[by].path === path && !tlPics[by].url) delete tlPics[by]; }, 4000); });
    return '';
  }
  async function setTlAvatar(by, file) {
    try {
      var path = '';
      if (file) { toast('사진 올리는 중…', 8000); path = (await Core.uploadImage(file, 'profile')).path; }
      await track(Core.modifyJSON(CONFIG, {}, function (d) { d['tl_av_' + by] = path; }, '타임라인 프사'));
      cfg['tl_av_' + by] = path; delete tlPics[by];
      if (path) { try { tlPics[by] = { path: path, url: (await Core.imageURL(path)) || '' }; } catch (e2) { delete tlPics[by]; } }   // 바로 보이게
      toast(file ? '프사를 바꿨어요' : '기본 프사로 돌렸어요'); renderFeed();
      if ($('#snsSet')) { var keep = snsFrDraft(); await paintSnsSet(); snsFrDraft(keep); }
    } catch (e) { handleErr(e); }
  }
  function feedList() { if (tlView === 'friends') return (store.feed || []).filter(function (p) { return isFr(p.by); }).slice().reverse(); return (store.feed || []).filter(function (p) { return p.by === tlView || (p.by === 'mine' && mentionOf(p.text) === tlView) || (tlView === 'mine' && (p.by === 'official' || p.by === 'secret' || (isFr(p.by) && frOf(p.by)))); }).slice().reverse(); }   // 💗 내 계정 = 홈 탐라 (세가 공계·비계·친구네·내 글 시간순)
  // 멘션: 내 글에 @공계/@비계 아이디가 있으면 그 계정으로 답하고, 그 계정 타임라인에도 보여 줌
  function hNorm(h) { return String(h || '').replace(/^@/, '').toLowerCase(); }
  function mentionOf(t) {
    if (!TL) return null; t = String(t || '').toLowerCase();
    var s = hNorm(tlRaw('secret').handle), o = hNorm(tlRaw('official').handle);
    if (s && t.indexOf('@' + s) >= 0) return 'secret';
    if (o && t.indexOf('@' + o) >= 0) return 'official';
    return null;
  }
  function tlText(t) { return esc(t).replace(/@[0-9A-Za-z_.]+/g, function (m) { return '<b class="tl-at">' + m + '</b>'; }); }
  function forcedAcc(target) {    // 내 글(이나 내 글 댓글)에서 멘션한 계정이면 그 계정으로
    var f = null;
    (store.feed || []).forEach(function (p) {
      if (p.by !== 'mine') return;
      if (p.id === target) f = mentionOf(p.text);
      (p.comments || []).forEach(function (c) { if (c.id === target && c.by === 'mine') f = mentionOf(c.text) || mentionOf(p.text); });
    });
    return f;
  }
  function waitingOn(p) { return (p.by === 'mine' && !p.seen) || (p.comments || []).some(function (c) { return c.by === 'mine' && !c.replied; }); }
  // 트위터 느낌 아이콘 (선만 있는 SVG)
  var TW_SVG = function (d, fill) { return '<svg class="tw-i" viewBox="0 0 24 24" aria-hidden="true"><path d="' + d + '"' + (fill ? ' fill="currentColor" stroke="none"' : '') + '/></svg>'; };
  var TW_ICON = {
    reply: TW_SVG('M4.5 11.2c0-4 3.3-7.2 7.4-7.2h1.3c4.3 0 7.8 3.4 7.8 7.6 0 2.9-1.7 5.5-4.3 6.8l-5.8 3v-3.4h-.6C6.8 18 4.5 14.9 4.5 11.2z'),
    rt: TW_SVG('M4.5 9V7.5A2.5 2.5 0 0 1 7 5h10l-2.5-2.5M17 5l-2.5 2.5M19.5 15v1.5A2.5 2.5 0 0 1 17 19H7l2.5 2.5M7 19l2.5-2.5'),
    heart: TW_SVG('M12 20.3s-7.5-4.6-8.8-9.6C2.4 7.6 4.3 4.7 7.4 4.6c1.9 0 3.5 1.1 4.6 2.7 1.1-1.6 2.7-2.7 4.6-2.7 3.1.1 5 3 4.2 6.1-1.3 5-8.8 9.6-8.8 9.6z'),
    heartOn: TW_SVG('M12 20.3s-7.5-4.6-8.8-9.6C2.4 7.6 4.3 4.7 7.4 4.6c1.9 0 3.5 1.1 4.6 2.7 1.1-1.6 2.7-2.7 4.6-2.7 3.1.1 5 3 4.2 6.1-1.3 5-8.8 9.6-8.8 9.6z', 1),
    mark: TW_SVG('M6.5 3.5h11v17l-5.5-4-5.5 4z')
  };
  var trOpen = {};       // 독일어 글 '번역 보기' 펼친 것
  function trPart(k, ko) {
    if (!ko) return '';
    return trOpen[k] ? '<div class="tl-tr"><b>번역</b> ' + esc(ko) + '</div><button class="tl-trb" data-tr="' + esc(k) + '">원문만 보기</button>'
      : '<button class="tl-trb" data-tr="' + esc(k) + '">🌐 번역 보기</button>';
  }
  function renderFeed() {
    if (!$('#tabFeed')) return;
    if (tlView === 'friends') tlView = 'official';     // 친구 탭은 없앰 — 친구들은 공계·비계 답글로 나와요
    $$('.tl-seg button').forEach(function (x) { x.classList.toggle('on', x.dataset.tl === tlView); });
    $('#tabFeed').classList.toggle('dark', tlView === 'secret');
    if ($('#tlSearchBtn')) $('#tlSearchBtn').classList.toggle('on', tlView === 'search');
    if (tlView === 'search') return renderSearch();
    var list = feedList(), loading = busyWith('feedpost') || (D_FEED_BUSY && !(store.feed || []).some(waitingOn)) || (busyWith('feed') && !(store.feed || []).some(waitingOn));


    var dp = tlDetail && (store.feed || []).filter(function (x) { return x.id === tlDetail; })[0];
    if (tlDetail && !dp) tlDetail = null;
    if (dp) list = [dp];        // 글 하나 크게 + 답글 (트위터 글 상세)
    var h = dp ? '<div class="tw-trhd tw-dhd"><button class="ico" data-dback="1" aria-label="뒤로">←</button><div><b>게시물</b></div></div>' : tlView === 'friends' ? frList().map(function (f) {
      return '<div class="tl-prof fr">' + tlAv(f.id) + '<div class="tl-pn">' + tlName(f.id) + tlFlLine(f.id) + '</div><button class="tl-pbtn" data-atf="' + f.id + '">@ 멘션</button></div>'; }).join('') : '<div class="tl-prof">' + tlAv(tlView) + '<div class="tl-pn">' + tlName(tlView).replace('<em class="tl-me">나</em>', '') + tlFlLine(tlView) + '</div>' +
      (tlView !== 'mine' && acc(tlView).handle ? '<button class="tl-pbtn" data-at="1">@ 멘션</button>' : '') + (SNS ? '' : '<button class="tl-pbtn" data-pic="1">📷 프사</button>' + (cfg['tl_av_' + tlView] ? '<button class="tl-pbtn" data-picdel="1">기본</button>' : '')) + '</div>';
    if (!dp) h += loading ? '<p class="tl-load">✨ 타임라인 새로고침 중…</p>' : '';
    if (!list.length && tlView === 'friends') h += '<p class="empty" style="margin-top:20%">아직 친구네 글이 없어요<br>새 글을 불러올 때 가끔 올라와요</p>';
    else if (!list.length) h += '<p class="empty" style="margin-top:28%">' + (tlView === 'mine' ? '아직 내 글이 없어요<br>' + (SNS ? '오른쪽 아래 ＋' : '✏️') + '를 눌러 글을 써 보세요' : '아직 글이 없어요<br>✨를 누르면 새 글을 불러와요') + '</p>';
    list.forEach(function (p) {
      var cms = p.comments || [], open = true;
      var shown = dp ? cms : [];          // 목록에선 답글 숨김 → 글을 누르면 상세에서 다 보여 줌
      var likes = (p.by === 'secret' ? 0 : (p.likes || 0)) + (p.liked_me ? 1 : 0) + (p.liked_ai ? 1 : 0);      // 비계는 하트랑만: 남의 마음은 없음
      var plainRt = p.rt && !dCleanRt(p.text, p.rt), more = false;     // 본 글 밑엔 줄 없이 구분선
      var col = function (av, line) { return '<div class="tw-col">' + av + (line ? '<i class="tw-line"></i>' : '') + '</div>'; };
      h += '<article class="tl-post tw' + (p.rt ? ' has-rt' : '') + (dp ? ' detail' : '') + '" data-pid="' + esc(p.id) + '">' +
        (plainRt ? '<div class="tl-rtby">' + TW_ICON.rt + ' ' + esc(acc(p.by).name) + '님이 재게시함</div>' : '') +
        '<div class="tw-row">' +
        (plainRt ? col(tlAv('fan', p.rt), more) + '<div class="tl-main"><div class="tl-nm">' + tlName('fan', p.rt) + '<span> · ' + esc(tlAgo(p.at)) + '</span></div><div class="tl-tx">' + esc(p.rt.text) + '</div>' + trPart(p.id + ':rt', p.rt.ko)
          : col(tlAv(p.by), more) + '<div class="tl-main"><div class="tl-nm">' + tlName(p.by) + '<span> · ' + esc(tlAgo(p.at)) + '</span></div>' +
            '<div class="tl-tx">' + tlText(p.rt ? dCleanRt(p.text, p.rt) : p.text) + '</div>' + trPart(p.id, p.ko) +
            (p.rt ? '<div class="tl-quote"><div class="tl-nm">' + tlAv('fan', p.rt) + tlName('fan', p.rt) + '</div><div class="tl-tx">' + esc(p.rt.text) + '</div>' + trPart(p.id + ':rt', p.rt.ko) + '</div>' : '')) +
        (dp ? '<div class="tw-when">' + esc(twWhen(p.at)) + '</div>' : '') +
        '<div class="tl-act"><button data-cm="1" aria-label="댓글">' + TW_ICON.reply + '<span>' + (cms.filter(function (c) { return !c.reply_to; }).length || '') + '</span></button>' +
        '<button class="tw-off" aria-hidden="true" tabindex="-1">' + TW_ICON.rt + '</button>' +
        '<button data-like="1" class="' + (p.liked_me ? 'on' : '') + '" aria-label="마음">' + (p.liked_me ? TW_ICON.heartOn : TW_ICON.heart) + '<span>' + (likes ? shortNum(likes) : '') + '</span></button>' +
        '<button class="tw-off" aria-hidden="true" tabindex="-1">' + TW_ICON.mark + '</button></div>' +
        (p.liked_ai && p.by === 'mine' ? '<div class="tl-liked">' + TW_ICON.heartOn + ' ' + esc(aiName()) + iga(aiName()) + ' 좋아해요</div>' : '') + '</div></div>';
      // 답글 묶음: 다른 사람 답글마다 새 묶음, 그 답글에 이어 단 답글만 세로줄로 이어짐 (트위터처럼)
      var groups = [], gIds = null;
      shown.forEach(function (c) {
        if (gIds && c.reply_to && gIds[c.reply_to]) { groups[groups.length - 1].push(c); gIds[c.id] = 1; }
        else { groups.push([c]); gIds = {}; gIds[c.id] = 1; }
      });
      groups.forEach(function (g) {
        h += '<div class="tw-grp">';
        g.forEach(function (c, i) {
          h += '<div class="tw-row tw-c' + (c.by === 'mine' ? ' mine' : '') + '">' + col(tlAv(c.by, c), i < g.length - 1) +
            '<div class="tl-main"><div class="tl-nm">' + tlName(c.by, c) + (c.at ? '<span> · ' + esc(tlAgo(c.at)) + '</span>' : '') + '</div>' +
            '<div class="tl-tx">' + tlText(c.text) + '</div>' +
            '<div class="tl-act sm">' + (function () {     // 답글 수 = 이 답글에 바로 단 것만
              var n = cms.filter(function (x) { return x.reply_to === c.id; }).length, sp = '<span>' + (n || '') + '</span>';
              return c.by !== 'mine' ? '<button data-rep="' + esc(c.id) + '" aria-label="답글">' + TW_ICON.reply + sp + '</button>' : '<button class="tw-off" aria-hidden="true" tabindex="-1">' + TW_ICON.reply + sp + '</button>';
            })() +
            '<button class="tw-off" aria-hidden="true" tabindex="-1">' + TW_ICON.rt + '</button>' +
            '<button class="tw-off' + (c.liked_ai ? ' on' : '') + '" aria-hidden="true" tabindex="-1">' + (c.liked_ai ? TW_ICON.heartOn : TW_ICON.heart) + '</button></div></div></div>';
        });
        h += '</div>';
      });
      if (!open) h += '<button class="tl-more" data-more="1">답글 ' + (cms.length - 3) + '개 더 보기</button>';
      if (waitingOn(p)) h += '<p class="tl-wait">' + esc(aiName()) + iga(aiName()) + ' 보는 중…</p>';
      h += '</article>';
    });
    $('#tlBody').innerHTML = h;
    $$('#tlBody [data-ai]').forEach(paintAvatar);
  }
  // ---------------------------------------------------------------- 🔍 검색 · 트렌드 화면
  function twMini(a, nm, at, text, extra) {      // 트윗 한 줄 (검색 결과·트렌드 속 트윗)
    return '<div class="tw-row tw-c">' + '<div class="tw-col">' + a + (extra && extra.line ? '<i class="tw-line"></i>' : '') + '</div>' +
      '<div class="tl-main"><div class="tl-nm">' + nm + (at ? '<span> · ' + esc(at) + '</span>' : '') + '</div><div class="tl-tx">' + tlText(text) + '</div>' +
      (extra && extra.act ? extra.act : '') + '</div></div>';
  }
  function renderSearch() {
    var body = $('#tlBody');
    if (!$('#tlQ', body)) body.innerHTML = '<div class="tw-search"><svg class="tw-i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L20 20"/></svg><input id="tlQ" type="search" placeholder="검색" autocomplete="off" autocapitalize="off"></div><div id="tlSR"></div>';
    var q = $('#tlQ', body); if (q.value !== tlQuery) q.value = tlQuery;
    var out = '', tr = (store.trends || {}).items || [];
    if (tlTrend) {
      var t = tr.filter(function (x) { return x.label === tlTrend; })[0] || { label: tlTrend }, tp = (store.trend_posts || {})[tlTrend];
      out += '<div class="tw-trhd"><button class="ico" data-trback="1" aria-label="뒤로">←</button><div><b>' + esc(tlTrend) + '</b>' + (t.about ? '<span>' + esc(t.about) + '</span>' : '') + '</div>' +
        (tp && TREND_BUSY !== tlTrend ? '<button class="tl-pbtn" data-trre="1">새로 보기</button>' : '') + '</div>';
      if (TREND_BUSY === tlTrend) out += '<p class="tl-load">사람들이 뭐라는지 보는 중…</p>';
      else if (!tp) out += '<p class="empty">아직 아무도 안 떠들어요</p>';
      if (tp && TREND_BUSY !== tlTrend) tp.posts.forEach(function (q) {
        var rs = q.replies || [];
        out += '<div class="tw-grp">' + twMini(tlAv('fan', q), tlName('fan', q), '', q.text, { line: rs.length, act: '<div class="tl-act sm"><button class="tw-off">' + TW_ICON.reply + '<span>' + (rs.length || '') + '</span></button><button class="tw-off">' + TW_ICON.rt + '</button><button class="tw-off">' + TW_ICON.heart + '<span>' + (q.likes ? shortNum(q.likes) : '') + '</span></button></div>' }) +
          rs.map(function (r, i) { return twMini(tlAv('fan', r), tlName('fan', r), '', r.text, { line: i < rs.length - 1 }); }).join('') + '</div>';
      });
    } else if (tlQuery.trim()) {
      var k = tlQuery.trim().toLowerCase(), hit = [];
      (store.feed || []).forEach(function (p) {
        var who = p.rt && !p.text ? 'fan' : p.by, src = p.rt && !p.text ? p.rt : null;
        var txt = [p.text, p.ko, p.rt && p.rt.text, p.rt && p.rt.ko, acc(p.by).handle, acc(p.by).name].join(' ').toLowerCase();
        if (txt.indexOf(k) >= 0) hit.push([p.at, twMini(tlAv(who, src), tlName(who, src), tlAgo(p.at), (p.rt && !p.text ? p.rt.text : p.text) || '')]);
        (p.comments || []).forEach(function (c) {
          var ct = [c.text, c.name, c.handle, c.by === 'official' || c.by === 'secret' || c.by === 'mine' ? acc(c.by).handle : ''].join(' ').toLowerCase();
          if (ct.indexOf(k) >= 0) hit.push([c.at || p.at, twMini(tlAv(c.by, c), tlName(c.by, c), c.at ? tlAgo(c.at) : '', c.text)]);
        });
      });
      var th = tr.filter(function (t) { return (t.label + ' ' + t.about).toLowerCase().indexOf(k) >= 0; });
      if (th.length) out += '<div class="tw-trends">' + th.map(trRow).join('') + '</div>';
      hit.sort(function (a, b) { return a[0] < b[0] ? 1 : -1; });
      out += hit.length ? hit.slice(0, 40).map(function (x) { return '<div class="tw-grp">' + x[1] + '</div>'; }).join('') : (th.length ? '' : '<p class="empty">"' + esc(tlQuery.trim()) + '" 검색 결과가 없어요</p>');
    } else {
      out += '<div class="tw-trends"><h3>무슨 일이 일어나고 있나요?</h3>' + (tr.length ? tr.map(trRow).join('') : '<p class="empty" style="margin:18px 0">✨로 새 글을 불러오면 트렌드도 생겨요</p>') + '</div>';
    }
    $('#tlSR').innerHTML = out;
    $$('#tlSR [data-ai]').forEach(paintAvatar);
  }
  function trRow(t) {
    return '<button class="tw-tr' + (t.hot ? ' hot' : '') + '" data-trend="' + esc(t.label) + '"><span>' + esc(t.kind || '실시간 트렌드') + '</span><b>' + esc(t.label) + '</b>' +
      ((store.trend_posts || {})[t.label] ? '<em>' + (store.trend_posts[t.label].posts.length) + '개의 게시물</em>' : '') + '</button>';
  }
  function feedClick(e) {
    var tg = e.target.closest('[data-trend]');
    if (tg) return openTrend(tg.dataset.trend);
    if (e.target.closest('[data-trback]')) { tlTrend = null; return renderFeed(); }
    if (e.target.closest('[data-trre]')) return openTrend(tlTrend, true);
    if (e.target.closest('[data-pic]')) {
      var fi = document.createElement('input'); fi.type = 'file'; fi.accept = 'image/*';
      var who = tlView; fi.onchange = function () { if (fi.files[0]) setTlAvatar(who, fi.files[0]); }; fi.click(); return;
    }
    if (e.target.closest('[data-picdel]')) return setTlAvatar(tlView, null);
    var tb = e.target.closest('[data-tr]');
    if (tb) { trOpen[tb.dataset.tr] = !trOpen[tb.dataset.tr]; return renderFeed(); }
    if (e.target.closest('[data-at]')) return writePost('@' + hNorm(acc(tlView).handle) + ' ');
    var af = e.target.closest('[data-atf]'); if (af) return writePost('@' + hNorm(acc(af.dataset.atf).handle) + ' ');
    if (e.target.closest('[data-dback]')) { tlDetail = null; renderFeed(); $('#tlBody').scrollTop = tlScroll; return; }
    var art = e.target.closest('.tl-post'); if (!art) return;
    var p = (store.feed || []).filter(function (x) { return x.id === art.dataset.pid; })[0]; if (!p) return;
    if (e.target.closest('[data-more]')) { tlOpen = p.id; return renderFeed(); }
    if (e.target.closest('[data-like]')) {
      var v = !p.liked_me, at = stamp(); p.liked_me = v; renderFeed();
      return saveChat(function (d) { (d.feed || []).forEach(function (x) { if (x.id === p.id) { x.liked_me = v; if (v && !x.liked_me_at) { x.liked_me_at = at; x.like_told = false; } } }); }, '좋아요').catch(handleErr);
    }
    var rb = e.target.closest('[data-rep]');
    if (rb) return commentOn(p, (p.comments || []).filter(function (x) { return x.id === rb.dataset.rep; })[0]);
    if (e.target.closest('[data-cm]')) return commentOn(p);
    if (!tlDetail && !e.target.closest('button, a, input')) { tlScroll = $('#tlBody').scrollTop; tlDetail = p.id; renderFeed(); $('#tlBody').scrollTop = 0; }
  }
  var tlScroll = 0;
  function twWhen(at) {        // 오후 1:12 · 2026. 12. 22.
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(at || ''); if (!m) return '';
    var hh = +m[4], ap = hh < 12 ? '오전' : '오후', h12 = hh % 12 || 12;
    return ap + ' ' + h12 + ':' + m[5] + ' · ' + m[1] + '. ' + (+m[2]) + '. ' + (+m[3]) + '.';
  }
  // ✍️ 트위터(X) 글쓰기 화면: 새 글 / 답글
  var TWC_TOOLS = ['<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5z"/><circle cx="9" cy="9.5" r="1.6"/><path d="M4.5 17l5-5 3.5 3.5 2.5-2.5 4 4"/>',
    '<path d="M8 6l1.5-2h5L16 6h2.5A1.5 1.5 0 0 1 20 7.5v10a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5v-10A1.5 1.5 0 0 1 5.5 6z"/><circle cx="12" cy="12.5" r="3.5"/>',
    '<circle cx="12" cy="12" r="6"/><path d="M4 20L20 4"/>', '<rect x="4" y="6" width="16" height="12" rx="2.5"/><text x="12" y="14.6" font-size="6.5" font-weight="800" text-anchor="middle" fill="currentColor" stroke="none">GIF</text>',
    '<rect x="4" y="5.5" width="16" height="14" rx="2"/><path d="M4 9.5h16M8.5 3.5v4M15.5 3.5v4"/>', '<circle cx="6.5" cy="7.5" r="2"/><circle cx="6.5" cy="16.5" r="2"/><path d="M11 7.5h8M11 16.5h8"/>',
    '<path d="M12 21s-6-5.6-6-10.5A6 6 0 0 1 18 10.5C18 15.4 12 21 12 21z"/><circle cx="12" cy="10.5" r="2.2"/>'];
  function twCompose(o) {       // o: { reply:{by,c,text,at,handle}, pre, ph } → 쓴 글 (취소면 null)
    return new Promise(function (resolve) {
      var el = document.createElement('div'); el.className = 'twc' + (tlView === 'secret' ? ' dark' : '');
      var r = o.reply, tools = TWC_TOOLS.map(function (d) { return '<i><svg viewBox="0 0 24 24">' + d + '</svg></i>'; }).join('');
      el.innerHTML = '<div class="twc-top"><button class="twc-x" aria-label="닫기"><svg viewBox="0 0 24 24"><path d="M5 5l14 14M19 5L5 19"/></svg></button>' + (r ? '' : '<span class="twc-draft">임시 보관함</span>') + '<button class="twc-go" disabled>게시하기</button></div>' +
        '<div class="twc-body">' + (r ? '<div class="twc-orig"><div class="twc-col">' + tlAv(r.by, r.c) + '<u></u></div><div class="twc-main"><div class="tl-nm">' + tlName(r.by, r.c) + (r.at ? '<span> · ' + esc(tlAgo(r.at)) + '</span>' : '') + '</div><div class="tl-tx">' + tlText(String(r.text || '').slice(0, 280)) + '</div>' +
          (r.handle ? '<div class="twc-to"><b>@' + esc(r.handle) + '</b> 님에게 보내는 답글</div>' : '') + '</div></div>' : '') +
        '<div class="twc-me">' + tlAv('mine') + '<textarea class="twc-in" placeholder="' + esc(o.ph || (r ? '답글 게시하기' : '무슨 일이 일어나고 있나요?')) + '">' + esc(o.pre || '') + '</textarea></div>' +
        (r ? '' : '<p class="twc-tip">🔁 알티: <b>@rt 원문</b> · 앞에 한마디를 써도 돼요</p>') + '</div>' +
        (r ? '' : '<div class="twc-who"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.8 3 2.8 15 0 18M12 3c-2.8 3-2.8 15 0 18"/></svg>모든 사람이 답글을 달 수 있습니다</div>') +
        '<div class="twc-bar">' + tools + '<span class="twc-ring"></span></div>';
      document.body.appendChild(el);
      var ta = el.querySelector('.twc-in'), go = el.querySelector('.twc-go');
      var fit = function () { var vv = window.visualViewport; el.style.height = (vv ? vv.height : window.innerHeight) + 'px'; el.style.top = (vv ? vv.offsetTop : 0) + 'px'; };
      var upd = function () { go.disabled = !ta.value.trim() || (o.pre && ta.value.trim() === o.pre.trim()); ta.style.height = 'auto'; ta.style.height = Math.max(60, ta.scrollHeight) + 'px'; };
      var done = function (v) { if (window.visualViewport) { visualViewport.removeEventListener('resize', fit); visualViewport.removeEventListener('scroll', fit); } el.remove(); resolve(v); };
      if (window.visualViewport) { visualViewport.addEventListener('resize', fit); visualViewport.addEventListener('scroll', fit); }
      fit(); upd(); ta.addEventListener('input', upd);
      el.querySelector('.twc-x').onclick = function () { done(null); };
      go.onclick = function () { done(ta.value); };
      setTimeout(function () { ta.focus(); var n = ta.value.length; try { ta.setSelectionRange(n, n); } catch (e) {} }, 60);
    });
  }
  async function commentOn(p, to) {     // to: 답글 달 댓글 (그 사람 아이디를 앞에 붙여 줌)
    var h = to ? (to.by === 'official' || to.by === 'secret' || isFr(to.by) ? hNorm(acc(to.by).handle) : hNorm(to.handle)) : '';
    var src = to || p, sh = src.by === 'mine' ? '' : src.by === 'fan' ? hNorm(src.handle) : hNorm(acc(src.by).handle);
    var t = await twCompose({ reply: { by: src.by, c: src.by === 'fan' ? src : undefined, text: src.rt && !src.text ? src.rt.text : src.text, at: src.at, handle: sh } });
    t = (t || '').trim(); if (t && h && t.toLowerCase().indexOf('@' + h) !== 0) t = '@' + h + ' ' + t;   // 답글엔 상대 아이디를 붙여요 (트위터처럼)
    t = (t || '').trim(); if (!t || (h && t === '@' + h)) return;
    var c = { id: uid('f'), by: 'mine', text: t, at: stamp() };
    if (to) c.reply_to = to.id;
    p.comments = (p.comments || []).concat([c]); tlOpen = p.id; renderFeed();
    try {
      await saveChat(function (d) { (d.feed || []).forEach(function (x) { if (x.id === p.id && !(x.comments || []).some(function (y) { return y.id === c.id; })) x.comments = (x.comments || []).concat([c]); }); }, '댓글');
      feedReplySoon();
    } catch (e) { handleErr(e); }
  }
  async function writePost(pre) {
    var t = await twCompose({ pre: pre || '' });
    t = (t || '').trim(); if (!t) return;
    var p = { id: uid('p'), by: 'mine', text: t, at: stamp(), comments: [] };
    var rm = /(^|\s)@rt[\s:]+([\s\S]+)$/i.exec(t);       // '@rt 원문' → 알티 (앞에 쓴 말은 내 한마디)
    if (rm) {
      var rest = rm[2].trim(), hm2 = /^@([0-9A-Za-z_.]+)[\s:：]+/.exec(rest), mine2 = t.slice(0, rm.index).trim();
      if (hm2) rest = rest.slice(hm2[0].length).trim();
      if (rest) { p.text = mine2; p.rt = { name: hm2 ? hm2[1] : '누군가', handle: '@' + (hm2 ? hm2[1] : 'someone'), text: rest.slice(0, 400), likes: 30 + Math.floor(Math.random() * 3000) }; }
    }
    store.feed = (store.feed || []).concat([p]); if (!pre) { tlView = 'mine'; tlDetail = null; } renderFeed();
    try {
      await saveChat(function (d) { d.feed = d.feed || []; if (!d.feed.some(function (x) { return x.id === p.id; })) d.feed.push(p); }, '글쓰기');
      feedReplySoon();
    } catch (e) { handleErr(e); }
  }
  function feedReplySoon() {                   // 여러 개 달면 모아서 한 번에
    clearTimeout(tlTimer);
    tlTimer = setTimeout(feedKick, directOn('feed') ? 1500 : 2500);
  }
  function feedQueued() { return AI.queue.some(function (j) { return j.mode === 'feed'; }); }
  function feedKick() {                        // 답 못 받은 댓글·글이 있으면 (이미 줄 서 있는 게 없을 때) 세가를 부름 → 끝나고 또 남았으면 한 번 더
    clearTimeout(tlTimer);
    if (!TL || feedQueued() || D_FEED_BUSY || !(store.feed || []).some(waitingOn)) return;
    if (directOn('feed')) {
      feedDirect('reply').then(function (ok) {
        if (ok) { if ((store.feed || []).some(waitingOn)) setTimeout(feedKick, 800); }     // 실패해도 GitHub 로 안 넘김 (SNS 는 앱 키로만)
      });
      return;
    }
    requestAI('feed').then(function (r) {
      afterFeed(r);
      if (r === 'success' && (store.feed || []).some(waitingOn) && !feedQueued()) setTimeout(feedKick, 1000);
    });
    renderFeed();
  }


  // ---------------------------------------------------------------- ⚡ 폰에서 제미나이 바로 부르기 (1단계: 전화)
  //   설정에 넣은 제미나이 키(암호화돼서 config 에 저장)로 GitHub 를 거치지 않고 바로 부름. 실패하면 예전처럼 GitHub 로.
  var D_JOSA = [['이(가)', '이', '가'], ['은(는)', '은', '는'], ['을(를)', '을', '를'], ['와(과)', '과', '와'], ['아(야)', '아', '야']];
  function dJosa(s) {
    D_JOSA.forEach(function (j) {
      s = s.split(j[0]).map(function (part, i, arr) { return part; }).reduce(function (acc, part, i) {
        if (i === 0) return part;
        var ch = acc.slice(-1), code = ch.charCodeAt(0) - 0xAC00;
        var josa = (code >= 0 && code < 11172) ? (code % 28 ? j[1] : j[2]) : j[0];
        return acc + josa + part;
      }, '');
    });
    return s;
  }
  function dNames(s) { return dJosa(String(s || '').split('{ai}').join(aiName()).split('{user}').join(cfg.user_name || '나')); }
  var D_OOC = /\*\s*OOC\s*[:：]\s*([\s\S]*?)\s*\*/gi;
  function dSystem() {
    var pr = cfg.prompt || {}, parts = [];
    [['character', ''], ['user', '{user}에 대해'], ['examples', '말투 예시'], ['rules', '절대 규칙']].forEach(function (x) {
      var v = String(pr[x[0]] || '').trim(); if (v) parts.push((x[1] ? dNames(x[1]) + '\n' : '') + dNames(v));
    });
    parts.push(dNames('형식 규칙\n- 지금은 {ai}이(가) {user}와(과) 휴대폰 메신저로 대화하는 상황이야.\n- 행동 묘사(*…*, (웃음) 같은 괄호)는 쓰지 말고, 실제로 보낼 말만 써.\n- 아래 [대화] 안의 [시각] 표시는 참고용이야. 답에는 시각을 붙이지 마.\n- {user}은(는) 소리 나는 대로·귀엽게 줄여 써 (시러=싫어, 조아=좋아, 머=뭐, 마니=많이 등). 글자 그대로 말고 앞뒤 흐름으로 뜻을 읽어. 답하기 전에 {user}이(가) 방금 무슨 얘기를 하고 있었는지(주제·기분)부터 잡고, 그 흐름에 이어서 답해.'));
    var ooc = [];
    store.chat.forEach(function (r) { if (r.from === 'me') String(r.text || '').replace(D_OOC, function (_, m) { if (m.trim()) ooc.push(m.trim()); return ''; }); });
    var rr = dRareRule(); if (rr) parts.push(rr);
    if (ooc.length) parts.push(dNames('{user}의 지시 (OOC · 대화 밖에서 남긴 지시. 여기에 대답하거나 언급하지 말고, 모든 답에 그대로 따를 것. 서로 겹치면 나중 것 우선)\n') + ooc.map(function (t) { return '- ' + t; }).join('\n'));
    return parts.join('\n\n');
  }
  function dRareRule() {      // 아껴 쓸 말 (ai.py rare_rule 과 같음)
    var words = (cfg.rare_words || []).map(function (w) { return String(w || '').trim(); }).filter(Boolean);
    if (!words.length) return '';
    var ats = [], texts = [];
    for (var i = store.chat.length - 1; i >= 0; i--) {
      var r = store.chat[i]; if (r.from !== 'ai' || !r.text) continue;
      if (ats.indexOf(r.at) < 0) ats.push(r.at);
      if (ats.length > 10) break;
      texts.push(r.text);
    }
    (store.feed || []).slice(-10).forEach(function (p) {
      if (p.by === 'official' || p.by === 'secret') texts.push(p.text || '');
      (p.comments || []).slice(-4).forEach(function (c) { if (c.by === 'official' || c.by === 'secret') texts.push(c.text || ''); });
    });
    var blob = texts.join(' '), used = words.filter(function (w) { return blob.indexOf(w.replace(/[아야]$/, '')) >= 0; }), rest = words.filter(function (w) { return used.indexOf(w) < 0; }), out = [];
    if (used.length) out.push('- 이번에는 ' + used.map(function (w) { return "'" + w + "'"; }).join(', ') + ' (비슷한 말 포함) 절대 쓰지 마. 최근에 이미 썼어. 다른 호칭으로 부르거나 호칭 없이 말해.');
    if (rest.length) out.push('- ' + rest.map(function (w) { return "'" + w + "'"; }).join(', ') + ' — 말버릇이지만 아껴 써. 열 번 말할 때 한 번 정도만.');
    return dJosa('아껴 쓰는 말\n' + out.join('\n'));
  }
  function dView() {
    return store.chat.map(function (r) {
      var t = String(r.text || '').replace(D_OOC, '').trim();
      return Object.assign({}, r, { text: t });
    }).filter(function (r) { return !(r.from === 'me' && !r.text && !r.img && !r.sticker && !r.card && !r.call); });
  }
  function dHistory() {
    var n = +cfg.history || 30, days = +cfg.history_days || 3, u = cfg.user_name || '나', a = aiName();
    var cut = new Date(Date.now() - days * 864e5).toISOString().slice(0, 19), v = dView();
    var rows = v.filter(function (r) { return new Date(Date.parse(r.at)).toISOString().slice(0, 19) >= cut; }).slice(-n);
    if (!rows.length) rows = v.slice(-6);
    var lab = {}; (STK || []).forEach(function (x) { lab[x.id] = x.label; });
    return rows.map(function (r) {
      var t = '[' + r.at.slice(5, 16).replace('T', ' ') + '] ' + (r.from === 'ai' ? a : u) + ': ', c = r.card;
      if (r.img) t += '(사진을 보냄) ' + (r.text || '');
      else if (r.from === 'me' && PHOTO_RE.test(String(r.text || '').trim())) t += '(사진을 보냄 — 글로 적힌 사진: ' + PHOTO_RE.exec(String(r.text).trim())[1].replace(/[.。]+$/, '') + '. 진짜 사진을 받은 것처럼 보고 반응해)';
      else if (r.sticker) t += '(이모티콘: ' + (lab[r.sticker] || r.sticker) + ') ' + (r.text || '');
      else if (r.call === 'missed') t += dJosa('(전화를 걸었는데 ' + u + '이(가) 안 받음)');
      else if (r.call === 'vm') t += '(음성 메시지를 남김: ' + r.text + ')';
      else if (r.call === 'start') t += '(전화를 걺 — 통화 시작)';
      else if (r.call === 'end') t += '(전화를 끊음 — 통화 끝)';
      else if (r.incall) t += (r.sfx ? '[통화 너머 소리] ' : '[통화 중 말] ') + r.text;
      else if (c && r.from === 'ai') t += c.miss ? '(가챠를 뽑았는데 꽝이 나옴)' : c.handed ? dJosa('(갖고 있던 ' + (c.e || '') + " '" + (c.name || '') + "'을(를) 달라고 해서 줌)") : dJosa('(가챠를 뽑았는데 [' + (c.r || '') + '] ' + (c.e || '') + " '" + (c.name || '') + "'이(가) 나옴 → " + (c.gift ? '선물로 줌' : '자기가 가짐') + ')');
      else if (c) t += '(가챠에서 뽑은 \'' + (c.name || '') + '\'을(를) 보여 줌) ' + (r.text || '');
      else t += r.text;
      var e = r.from === 'me' ? r.react_ai : r.react_me;
      if (e) t += '  ← ' + dJosa((r.from === 'me' ? a : u) + '이(가)') + ' 이 메시지에 ' + e + ' 반응을 남김';
      return t.trim();
    }).join('\n');
  }
  function dDday(day) {
    var s = String(cfg.anniv_start || '').trim(); if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    return Math.round((Date.parse(day + 'T00:00:00Z') - Date.parse(s + 'T00:00:00Z')) / 864e5) + 1;
  }
  function dSpecial(day) {
    var out = [], n = dDday(day), md = day.slice(5), s = String(cfg.anniv_start || '').trim();
    if (n && n > 1 && n % 100 === 0) out.push('사귄 지 ' + n + '일째 되는 날');
    if (n && n > 1 && s.slice(5) === md) out.push('사귄 지 ' + (+day.slice(0, 4) - +s.slice(0, 4)) + '주년');
    if (String(cfg.bday_user || '').trim() === md) out.push(dJosa((cfg.user_name || '나') + '의 생일'));
    if (String(cfg.bday_ai || '').trim() === md) out.push(dJosa(aiName() + '의 생일 (네 생일)'));
    return out;
  }
  function dTodayNote(day) {
    var n = dDday(day), sp = dSpecial(day), bits = [];
    if (n && n > 0) bits.push('사귄 지 ' + n + '일째');
    if (sp.length) bits.push('오늘은 ' + sp.join(', ') + '!');
    for (var k = 1; k < 8; k++) {
      var past = new Date(Date.parse(day + 'T00:00:00Z') - k * 864e5).toISOString().slice(0, 10);
      dSpecial(past).forEach(function (x) { if (sp.indexOf(x) < 0) bits.push(x + ' → ' + (+past.slice(5, 7)) + '월 ' + (+past.slice(8)) + '일, ' + k + '일 전에 이미 지났어. 오늘은 그날이 아니야'); });
    }
    var d0 = Date.parse(day + 'T00:00:00Z'), lo = new Date(d0 - 864e5).toISOString().slice(0, 10), hi = new Date(d0 + 14 * 864e5).toISOString().slice(0, 10);
    (store.calendar || []).filter(function (e) { return e.date >= lo && e.date <= hi; }).sort(function (a, b) { return a.date < b.date ? -1 : 1; }).slice(0, 6).forEach(function (e) {
      var k = Math.round((Date.parse(e.date + 'T00:00:00Z') - d0) / 864e5), when = k === 0 ? '오늘' : k === 1 ? '내일' : k === -1 ? '어제' : k + '일 뒤';
      bits.push((e.by === 'ai' ? '네가 캘린더에 적어 둔 메모' : userName() + ' 캘린더 일정') + ': ' + (+e.date.slice(5, 7)) + '월 ' + (+e.date.slice(8)) + '일(' + when + ') ' + String(e.title || '').slice(0, 40));
    });
    return bits.length ? ' (' + bits.join(' · ') + ')' : '';
  }
  function dDateLabel(day) { var d = new Date(day + 'T00:00:00Z'); return d.getUTCFullYear() + '년 ' + (d.getUTCMonth() + 1) + '월 ' + d.getUTCDate() + '일 ' + '일월화수목금토'[d.getUTCDay()] + '요일'; }
  var D_SAFETY = ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_DANGEROUS_CONTENT', 'HARM_CATEGORY_SEXUALLY_EXPLICIT'].map(function (c) { return { category: c, threshold: 'BLOCK_ONLY_HIGH' }; });
  function directKeys() { return (cfg.direct_keys || []).map(function (k) { return String(k || '').trim(); }).filter(Boolean); }
  // ⚡ 바로 연결: off = 전부 GitHub · sns = 타임라인만 폰에서 · all = 톡·전화·타임라인 다 폰에서 (편지는 언제나 GitHub)
  function directMode() { var m = cfg.direct_mode; return m === 'off' || m === 'sns' || m === 'all' ? m : (cfg.direct_on === false ? 'off' : 'sns'); }
  function directOn(kind) { if (!directKeys().length) return false; var m = directMode(); return m === 'all' || (m === 'sns' && kind === 'feed'); }
  // 한 모델에 한 번 묻기 (키를 차례로). 성공하면 {text, model}, 아니면 이유를 던짐
  // 오늘 하루 한도 찬 (키, 모델)은 기억해서 바로 건너뜀 (구글 한도는 미국 서부 자정 = 한국 오후 5시에 다시 참)
  function qDay() { try { return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }); } catch (e) { return ''; } }
  function qSpent() { try { var o = JSON.parse(localStorage.getItem('d_spent2') || '{}'), d = qDay(), out = {}; Object.keys(o).forEach(function (k) { if (o[k] === d) out[k] = d; }); return out; } catch (e) { return {}; } }
  function qMark(k) { try { var o = qSpent(); o[k] = qDay(); localStorage.setItem('d_spent2', JSON.stringify(o)); } catch (e) {} }
  async function geminiOne(model, system, prompt, o, ctlBox) {
    var keys = directKeys(), last = '', spent = qSpent();
    for (var k = 0; k < keys.length; k++) {
      var qk = model + '|' + keys[k].slice(-6);
      if (spent[qk]) { last = 'HTTP 429 (할당량 · 오늘 이미)'; continue; }
      var body = { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: +cfg.temperature || 0.95, maxOutputTokens: o.max || 2048, thinkingConfig: { thinkingLevel: o.think || 'low' } },
        safetySettings: D_SAFETY };     // GitHub 쪽과 같은 안전 설정 (기본값은 더 깐깐해서 말투가 순해짐)
      if (o.json) body.generationConfig.responseMimeType = 'application/json';
      if (o.think === 'off') delete body.generationConfig.thinkingConfig;
      for (var tries = 0; tries < 3; tries++) {
        var ctl = new AbortController(); ctlBox.push(ctl);
        var tm = setTimeout(function () { ctl.abort(); }, o.timeout || 40000);
        try {
          var r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
            method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', 'x-goog-api-key': keys[k] }, body: JSON.stringify(body) });
          clearTimeout(tm);
          if (r.ok) {
            var j = await r.json(), c = ((j.candidates || [])[0] || {}).content || {};
            var txt = (c.parts || []).filter(function (p) { return !p.thought; }).map(function (p) { return p.text || ''; }).join('').trim();
            var fin = ((j.candidates || [])[0] || {}).finishReason || (j.promptFeedback || {}).blockReason || '';
            if (txt && fin !== 'MAX_TOKENS') return { text: txt, model: model };
            if (txt && o.json && /\}\s*$/.test(txt)) return { text: txt, model: model };
            last = '빈 답' + (fin ? ' [' + fin + ']' : ''); break;
          }
          var full = ''; try { full = await r.text(); } catch (e) {}
          var msg = full.slice(0, 300);
          if (r.status === 429 && full.indexOf('PerDay') >= 0) qMark(qk);     // 진짜 하루 한도일 때만 기억
          if (r.status === 400 && /think/i.test(msg) && body.generationConfig.thinkingConfig) { delete body.generationConfig.thinkingConfig; continue; }
          last = 'HTTP ' + r.status + (r.status === 400 && /API key/i.test(msg) ? ' (키가 맞지 않아요)' : r.status === 429 ? ' (할당량)' : r.status === 503 ? ' (붐빔)' : r.status === 404 ? ' (모델 이름)' : '');
          if (r.status === 503 && tries === 0) { await sleep(1500); continue; }
          break;
        } catch (e) { clearTimeout(tm); last = e.name === 'AbortError' ? '느림' : '연결 안 됨 (' + e.message + ')'; break; }
      }
      if (/느림|붐빔/.test(last)) break;
    }
    throw new Error(model + ': ' + last);
  }
  // 첫 모델이 몇 초 안에 답이 없으면 다음 모델도 같이 출발 → 먼저 온 답을 씀 (느린 날에도 빨리)
  async function geminiDirect(system, prompt, o) {
    o = o || {};
    var mm = cfg.models || {}, list = [].concat(mm.light || [], mm.main || []).map(function (x) { return String(x || '').trim(); }).filter(Boolean);
    list = list.filter(function (x, i) { return list.indexOf(x) === i; });
    var ctls = [], errs = [], done = false, HEDGE = o.hedge || 7000;
    try {
      var res = await new Promise(function (resolve, reject) {
        var started = 0, failed = 0, timer = null;
        function launch() {
          if (done || started >= list.length) return;
          var m = list[started++];
          clearTimeout(timer); timer = setTimeout(launch, HEDGE);
          geminiOne(m, system, prompt, o, ctls).then(function (r) { if (!done) { done = true; clearTimeout(timer); resolve(r); } })
            .catch(function (e) { errs.push(e.message); failed++; if (done) return; if (started < list.length) launch(); else if (failed >= started) { done = true; clearTimeout(timer); reject(new Error(errs.join(' / '))); } });
        }
        if (!list.length) return reject(new Error('모델 이름이 없어요'));
        launch();
      });
      directLog('성공 · ' + res.model);
      return res;
    } catch (e) {
      directLog('실패 · ' + e.message);
      var er = new Error('제미나이를 바로 부르지 못했어요 (' + e.message + ')'); er.direct = true; throw er;
    } finally { done = true; ctls.forEach(function (c) { try { c.abort(); } catch (x) {} }); }
  }
  function directLog(t) { try { localStorage.setItem('direct_last', hm(stamp()) + ' ' + t); } catch (e) {} }
  var D_MOODISH = /^[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F\u200D]{1,4}\s*[가-힣]{1,4}(\s[가-힣]{1,4})?$/u;
  var D_LINE = function (key) { return new RegExp('^[ \\t]*[`*_\\[(]*[ \\t]*(?:' + key + ')[ \\t]*[`*_\\])]*[ \\t]*[:：].*$', 'gm'); };
  function callLines(text, cid, model, at) {
    text = String(text || '');
    ['반응', '기분', '상태(?:[ \\t]*메시지)?', '(?:비밀[ \\t]*)?메모', '가챠', '선물', '돌보기'].forEach(function (k) { text = text.replace(D_LINE(k), ''); });
    text = text.replace(/\[\s*이모티콘\s*[:：][^\]]*\]/g, '');
    var name = aiName().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), rows = [];
    text.split(/\n+/).forEach(function (l) {
      l = l.trim().replace(new RegExp('^' + name + '\\s*[:：]\\s*'), '').trim().replace(/^["“”]+|["“”]+$/g, '').trim();
      l = l.replace(/\*([^*\n]+)\*/g, '($1)');
      if (!l || D_MOODISH.test(l)) return;
      l.split(/(\([^()\n]{1,60}\))/).forEach(function (part) {
        part = part.trim(); if (!part || /^\(\s*사진/.test(part)) return;
        var sfx = part.charAt(0) === '(' && part.slice(-1) === ')';
        var t = sfx ? part.slice(1, -1).trim().replace(/\.+$/, '') + '.' : part;
        var row = { id: uid('a'), from: 'ai', text: t, at: at, model: model, incall: cid, direct: true };
        if (sfx) row.sfx = true;
        rows.push(row);
      });
    });
    return rows.slice(0, 6);
  }
  var directBusy = false;
  async function callDirect() {
    var cid = call.cid; if (!cid || directBusy) return;
    var upto = store.answered_upto || '';
    var pending = store.chat.filter(function (r) { return r.from === 'me' && r.incall === cid && r.at > upto && r.call !== 'end'; });
    if (!pending.length) return;
    directBusy = true; paintCall();
    try {
      var u = cfg.user_name || '나', now = new Date(), day = stamp().slice(0, 10), hm2 = stamp().slice(11, 16);
      var first = pending.some(function (r) { return r.call === 'start'; });
      var prompt = dJosa('지금은 ' + dDateLabel(day) + ' ' + hm2 + dTodayNote(day) + '. ') +
        (first ? dJosa(u + '이(가) 방금 너한테 전화를 걸었어. 네가 받았어. 먼저 말을 꺼내.\n\n') : dJosa(u + '와(과) 전화 통화 중이야. ' + u + '이(가) 방금 한 말에 이어서 말해.\n\n')) +
        '# 기억\n' + (((store.memory || {}).summary) || '(아직 없음)') + '\n\n' +
        '# 대화 (마지막이 방금 한 말)\n' + dHistory() + '\n\n' +
        '# 쓰는 법 (전화 통화)\n' +
        '- 문자가 아니라 전화로 말하는 거야. 실제로 소리 내어 말하듯이, 자연스러운 구어체로.\n' +
        '- 한 번에 1~3문장. 한 줄에 한 문장씩 줄을 바꿔. 길게 연설하지 마.\n' +
        '- 이모티콘, 사진, 이모지는 쓰지 마. 기분 표시 줄도 쓰지 마.\n' +
        '- 가끔(한 번에 0~2개) 전화 너머로 들리는 목소리 톤이나 소리를 괄호 한 줄로 따로 써. 듣는 사람 입장의 짧은 묘사로, 마침표로 끝내 (예: (기분이 좋아 보이는 목소리다.) (부스럭 소리가 난다.) (작게 웃는 소리가 들린다.) (멀리서 바람 소리가 난다.)). 매번 쓰진 말고 어울릴 때만.\n' +
        dJosa('- 상대 목소리나 주변 소리(바람, 눈, 사람들 소리)에 반응해도 좋아. ' + u + '이(가) 끊자고 하면 너답게 아쉬워하며 인사해.');
      var res = await geminiDirect(dSystem(), prompt, { max: 2048, timeout: 25000 });
      var at = stamp(), rows = callLines(res.text, cid, res.model, at);
      if (!rows.length) throw new Error('빈 답');
      var top = pending.map(function (r) { return r.at; }).sort().pop();
      store.chat = store.chat.concat(rows); store.answered_upto = top > (store.answered_upto || '') ? top : store.answered_upto;
      paintCall(); renderChat(false);
      await saveChat(function (d) {
        var have = {}; d.chat.forEach(function (x) { have[x.id] = 1; });
        rows.forEach(function (x) { if (!have[x.id]) d.chat.push(x); });
        if (top > (d.answered_upto || '')) d.answered_upto = top;
      }, '통화 (바로)');
    } catch (e) {
      console.log('[바로 부르기 실패 → GitHub 로]', e.message);
      directBusy = false;
      toast('⚡ 바로 연결 실패: ' + String(e.message).replace('제미나이를 바로 부르지 못했어요 ', '').slice(0, 80) + ' → 천천히 연결할게요', 5000);
      runChat.fallback = true; runChat();
      return;
    } finally { directBusy = false; paintCall(); }
    var more = store.chat.some(function (r) { return r.from === 'me' && r.incall === cid && r.at > (store.answered_upto || '') && r.call !== 'end'; });
    if (more) callDirect();
  }
  function callReply() { if (directOn()) callDirect(); else runChat(); }


  // ---------------------------------------------------------------- ⚡ 2단계: 채팅 답장도 폰에서 바로
  //   GitHub 의 make_chat 과 같은 규칙 (반응 · 이모티콘 · 메모 · 가챠 · 사진 · 기분 · 상태 · 타임라인). 사진을 보낸 메시지는 GitHub 로.
  function dC(k, d) { var v = cfg[k]; return (v == null || v === '' || (Array.isArray(v) && !v.length)) ? d : v; }
  var D_REACT_CHOICES = '❤️ 🥰 😂 🥺 😢 😮 😳 😤 🤭 👍 🔥 🫶 😴 🙄';
  var D_MOOD_CHOICES = '😊 기분 좋음 / 🥰 설렘 / 😌 평온 / 😴 졸림 / 🥺 보고 싶음 / 😤 삐짐 / 😢 서운 / 😳 부끄 / 🙄 귀찮음 / 😏 장난기 / 🔥 신남 / 😰 걱정';
  var D_PHOTO_RULE = '- 아주 가끔(대화 여러 번에 한 번 정도), 상황에 어울릴 때만 사진을 보낼 수 있어. 그때는 말풍선 하나를 통째로 (사진: 무엇을 찍은 사진인지 짧은 설명) 형식으로 써. 괄호는 사진에만 써.';
  var D_PHOTO_DETAIL = '- 사진을 보낼 때는 설명에 장소, 시간대, 날씨, 사진에 보이는 것을 구체적으로 넣어. 이 설명으로 그림이 그려져 (예: (사진: 눈 덮인 그린델발트 목장, 아침, 양 두 마리랑 누워 있는 게으른 젖소)).';
  var D_KEYLINE = function (key) { return new RegExp('^[ \\t]*[`*_\\[(]*[ \\t]*(?:' + key + ')[ \\t]*[`*_\\])]*[ \\t]*[:：][ \\t]*[`*_]*[ \\t]*(.+?)[ \\t]*[`*_\\])]*[ \\t]*$', 'gm'); };
  function dTake(text, key) { var re = D_KEYLINE(key), got = [], m; while ((m = re.exec(text))) got.push(m[1].trim()); return { text: text.replace(D_KEYLINE(key), ''), got: got }; }
  var D_STK = /\[\s*이모티콘\s*[:：]\s*([^\]\s]+)\s*\]/;
  var D_PHOTO = /\(\s*사진\s*[:：]\s*([^()]+?)\s*\)/g;
  function dStickers() { return (STK || []).filter(function (x) { return !x.gacha || owned(x.id); }); }
  function dFeedDigest(n) {
    var u = cfg.user_name || '나', lab = { official: '공계', secret: '비계', mine: u + ' 계정' };
    return (store.feed || []).slice(-n).map(function (p) {
      var rt = p.rt, body = rt ? '알티 — ' + rt.handle + ': ' + String(rt.text).slice(0, 90) + (p.text ? ' / 한마디: ' + p.text.slice(0, 60) : '') : String(p.text || '').slice(0, 120);
      if (p.ko) body += dJosa(' (독일어로 쓴 글. 뜻: ' + String(p.ko).slice(0, 100) + ' — ' + u + '은(는) 못 알아볼 거라 생각하고 씀)');
      var l = '[' + p.at.slice(5, 16).replace('T', ' ') + '] (' + (lab[p.by] || (isFr(p.by) ? '친구 ' + acc(p.by).name : p.by)) + ') ' + body;
      (p.comments || []).filter(function (c) { return ['mine', 'official', 'secret'].indexOf(c.by) >= 0 || isFr(c.by); }).slice(-3).forEach(function (c) {
        l += '\n    ↳ ' + (c.by === 'mine' ? u : c.by === 'official' ? '네 공계' : c.by === 'secret' ? '네 비계' : '친구 ' + acc(c.by).name) + ': ' + String(c.text).slice(0, 80);
      });
      return l;
    }).join('\n') || '(아직 글 없음)';
  }
  function dClean(text) {
    text = text.replace(/\*[^*\n]+\*/g, '');
    return text.split('\n').map(function (l) {
      var t = l.trim();
      var isPhoto = /^\(\s*사진\s*[:：][^()]+\)$/.test(t);
      if (/^\([^()]*\)$/.test(t) && !isPhoto) return null;
      t = t.replace(/^\[[0-9: \-]+\]\s*/, '');
      if (!isPhoto) t = t.replace(/\s*\((?!\s*사진\s*[:：])[^()\n]{1,20}\)\s*/g, ' ').trim();
      return t;
    }).filter(function (x) { return x !== null; }).join('\n').trim();
  }
  // 대화 기록 속 설명 줄 '(가챠를 뽑았는데 …)' 같은 걸 모델이 따라 쓴 말풍선은 버림
  var ECHO_RE = /^\(\s*(가챠|이모티콘|전화를|음성 메시지|사진을 보냄|갖고 있던)[^()]*\)$/;
  function dNarr(b) {          // ai.py is_narration 과 같음
    b = String(b || '').trim();
    if (!/(?:[었았였했겠냈졌왔갔봤섰쳤켰렸웠]다|이다|는다|한다|된다|있다|없다|같다|뿐이다|기분이다|참아냈다)[.…\s]*$/.test(b) || PHOTO_RE.test(b)) return false;
    var esc2 = function (x) { return String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); };
    return new RegExp(esc2(userName()) + '[가이를의는은에]|' + esc2(aiName()) + '[가이를의는은]|(?:^|\\s)(?:그는|그녀|제\\s|자신의|저도\\s모르게)').test(b) || b.length > 45;
  }
  function dBubbles(text) {
    var limit = +dC('max_bubbles', 4), name = aiName().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = dClean(text).replace(D_PHOTO, function (_, d) { return '\n(사진: ' + d.trim() + ')\n'; });
    var parts = text.split(/\n+/).map(function (p) { return p.trim().replace(new RegExp('^' + name + '\\s*[:：]\\s*'), '').trim().replace(/^["“”]+|["“”]+$/g, '').trim(); }).filter(function (p) { return p && !ECHO_RE.test(p); });
    var np = parts.filter(function (p) { return !dNarr(p); }); if (np.length) parts = np;     // 소설 지문(3인칭 서술)은 말풍선에서 뺌
    var solo = function (x) { return /^\(\s*사진\s*[:：][^()]+\)$/.test(x) || new RegExp('^' + D_STK.source + '$').test(x); };
    if (cfg.one_sentence) {
      var out = []; parts.forEach(function (p) { out = out.concat(solo(p) ? [p] : p.split(/(?<=[.!?…~])\s+(?=\S)/).map(function (x) { return x.trim(); }).filter(Boolean)); }); parts = out;
    }
    while (parts.length > limit) {
      var i = -1; for (var k = parts.length - 1; k > 0; k--) if (!solo(parts[k]) && !solo(parts[k - 1])) { i = k; break; }
      if (i < 0) { parts = parts.slice(0, limit); break; }
      parts.splice(i - 1, 2, parts[i - 1] + ' ' + parts[i]);
    }
    return parts.length ? parts : ['…'];
  }
  function dRows(texts, at, model) {
    var ok = {}; dStickers().forEach(function (x) { ok[x.id] = 1; });
    var rows = [];
    texts.forEach(function (b) {
      var m = new RegExp('^\\s*' + D_STK.source + '\\s*$').exec(b);
      if (m) { if (ok[m[1]] && cfg.sticker_on !== false) rows.push({ id: uid('a'), from: 'ai', text: '', sticker: m[1], at: at, model: model, direct: true }); return; }
      b = b.replace(new RegExp(D_STK.source, 'g'), '').replace(/[ \t]{2,}/g, ' ').trim();
      if (b) rows.push({ id: uid('a'), from: 'ai', text: b, at: at, model: model, direct: true });
    });
    return rows.length ? rows : [{ id: uid('a'), from: 'ai', text: '…', at: at, model: model, direct: true }];
  }
  function dRoll() {
    var R = [['miss', 15], ['N', 50], ['R', 25], ['SR', 8], ['SSR', 2]], x = Math.random() * 100, rar = 'N';
    for (var i = 0; i < R.length; i++) { x -= R[i][1]; if (x < 0) { rar = R[i][0]; break; } }
    if (rar === 'miss') return { miss: true, id: 'miss', r: '', e: '💨', name: '꽝', desc: '빈 캡슐' };
    var pool = GACHA.items.filter(function (it) { return it.r === rar; }); if (!pool.length) pool = GACHA.items.filter(function (it) { return it.r === 'N'; });
    var it = pool[Math.floor(Math.random() * pool.length)];
    return { id: it.id, type: it.type || '', r: it.r || '', e: it.e || '', name: it.name || '', desc: it.desc || '' };
  }
  async function chatDirect() {
    var upto = store.answered_upto || '';
    var pending = dView().filter(function (r) { return r.from === 'me' && r.at > upto && r.call !== 'end' && !r.incall; });
    if (!pending.length) return true;
    if (pending.some(function (r) { return r.img; })) return false;                          // 사진은 GitHub 가 열어 봄
    var u = cfg.user_name || '나', day = stamp().slice(0, 10), hm2 = stamp().slice(11, 16), R = Math.random;
    var letters = store.letters || {}, lk = Object.keys(letters).sort().pop();
    var p = dJosa('지금은 ' + dDateLabel(day) + ' ' + hm2 + dTodayNote(day) + '. ' + u + '이(가) 메시지를 보냈어. 이어서 답장해.\n\n') +
      '# 기억 (지금까지 알게 된 것)\n' + (((store.memory || {}).summary) || '(아직 없음)') + '\n\n' +
      '# 최근 편지\n' + (lk && letters[lk].body ? String(letters[lk].body).slice(0, 400) : '(없음)') + '\n\n' + dPhoneDigest() +
      '# 대화 (마지막이 방금 온 메시지)\n' + dHistory() + '\n\n' +
      '# 쓰는 법\n' + dNames(((cfg.prompt || {}).chat || '').trim() || '짧은 말풍선 1~3개. 메신저처럼 자연스럽게.') + '\n' +
      '- 말풍선마다 줄을 바꿔. 메시지 본문만, 최대 ' + dC('max_bubbles', 4) + '줄.\n' + dNames(((cfg.prompt || {}).photo || '').trim() || D_PHOTO_RULE);
    var stks = dStickers();
    if (stks.length && cfg.sticker_on !== false) p += '\n- 가끔(대화 대여섯 번에 한 번쯤) 말풍선 하나 대신 이모티콘을 보낼 수 있어. 그때는 한 줄을 통째로 `[이모티콘:아이디]`로 써. 쓸 수 있는 이모티콘: ' + stks.map(function (x) { return x.id + ' = ' + x.label; }).join(' / ');
    if (cfg.react_on !== false) {
      var recent = store.chat.filter(function (r) { return r.react_ai; }).map(function (r) { return r.react_ai; }).slice(-4);
      p += dJosa('\n- ' + u + '의 마지막 메시지에 마음이 움직였을 때만(대화 서너 번에 한 번쯤) 맨 첫 줄에 `반응: (이모지 하나)`를 써. 메신저에서 말풍선에 이모지 반응을 다는 거야. 그 메시지 내용과 네 감정에 딱 맞는 걸 골라 (예: ' + D_REACT_CHOICES + '). 안 달 거면 그 줄은 아예 쓰지 마.');
      if (recent.length) p += '\n- 최근에 단 반응: ' + recent.join(' ') + ' — 같은 이모지만 반복하지 말고 상황에 맞게 바꿔.';
    }
    if (cfg.memo_on !== false && R() < 1 / 5) p += dJosa('\n- 이번 답장에는 꼭, 대사를 다 쓴 뒤 기분 줄 바로 앞에 `메모: (속마음 한두 문장)`을 따로 한 줄로 써 (기분 줄이 있어도 메모를 빼먹지 마). ' + u + '에게는 말하지 않은 지금의 속마음이야 (비밀 일기 같은 것). ' + u + '은(는) 이 메모를 절대 볼 수 없다고 생각하고 솔직하게, 네 말투로. 말풍선 대사에는 메모 얘기를 하지 마.');
    var pulled = null;
    if (cfg.gacha_ai_on !== false && GACHA.items.length && R() < 1 / 5) {
      pulled = dRoll();
      p += pulled.miss ? '\n- 방금 너도 심심해서 가챠(뽑기)를 한 번 돌렸는데 꽝이 나왔어. 답장 중에 네 성격대로 짧게 한마디 해 (투덜대거나, 아쉬워하거나).'
        : dJosa('\n- 방금 너도 가챠(뽑기)를 한 번 돌렸는데 [' + pulled.r + '] ' + pulled.e + " '" + pulled.name + "'(" + pulled.desc + ')이(가) 나왔어. 답장 중에 네 성격대로 자연스럽게 그 얘기를 해. 대부분은 네가 갖고 자랑하지만, 마음에 들거나 ' + u + '이(가) 좋아할 것 같으면 ' + u + '에게 선물해도 돼. 대사를 다 쓴 뒤 기분 줄 앞에 `가챠: 선물` 또는 `가챠: 내 거`를 따로 한 줄로 써.');
    }
    var ai_inv = ((store.gacha || {}).ai_inv) || {}, coll = Object.keys(ai_inv).filter(function (k) { return ai_inv[k] > 0 && GACHA.byId[k]; });
    if (coll.length) p += dJosa('\n- 네가 가챠로 뽑아서 갖고 있는 것: ' + coll.map(function (k) { var it = GACHA.byId[k]; return k + ' = ' + (it.e || '🧸') + ' ' + it.name + (ai_inv[k] > 1 ? ' ×' + ai_inv[k] : ''); }).join(' / ') +
      '. ' + u + '이(가) 이 중에 뭘 달라고 조르거나 갖고 싶어 하면, 네 성격대로 반응하고(투덜대거나 놀려도 되지만 결국 주는 경우가 많아) 줄 거면 대사를 다 쓴 뒤 기분 줄 앞에 `선물: 아이디`를 따로 한 줄로 써. 안 줄 거면 그 줄은 쓰지 마.');
    var liked = TL ? (store.feed || []).filter(function (q) { return q.by === 'secret' && q.liked_me && q.like_told === false; }).slice(-2) : [];
    if (liked.length) p += dJosa('\n- ' + u + '이(가) 네 비계 글 ' + liked.map(function (q) { return '"' + String(q.text || (q.rt || {}).text || '').slice(0, 50) + '"' + (q.rt && !q.text ? ' (알티한 글)' : ''); }).join(' / ') + '에 마음(좋아요)을 찍었어. 이번 답장 어딘가에서 네 성격대로 자연스럽게 아는 척해 (예: 너 그거 마음 찍었더라). 대화 흐름이 어색하지 않게.');
    if (TL && (store.feed || []).length) p += dJosa('\n- 참고로 요즘 네 SNS(공계·비계)와 ' + u + ' 계정에 올라온 글이야. ' + u + '이(가) 그 얘기를 하면 알아듣고 자연스럽게 받아쳐:\n') + dFeedDigest(5).split('\n').map(function (l) { return '  ' + l; }).join('\n');
    if (store.pet) p += dJosa('\n- 둘이 같이 키우는 아기(네 폰 기록에 상태가 있어) 얘기가 나왔거나 네가 직접 챙겨 줬다면, 대사 뒤 기분 줄 앞에 `돌보기: 밥` (밥/씻기/놀기/재우기 중 하나) 줄을 따로 쓸 수 있어. 진짜 챙겨 준 걸로 기록돼. 같은 돌봄은 하루 한 번만 기록되니까, 오늘 이미 챙겼으면 쓰지 마.');
    if (cfg.mood_on !== false) p += '\n- 맨 마지막 줄에는 지금 네 기분을 `기분: (이모지 하나) (두세 글자)`로 써. 상태·메모·가챠·선물 줄을 쓰라고 했으면 그 줄들은 전부 기분 줄 앞에 따로따로 쓰고, 하나도 빼먹지 마. 화면 위에 작게 표시돼 (예: ' + D_MOOD_CHOICES + '). 대사에서 기분 얘기를 따로 할 필요는 없어.';
    if (cfg.status_on !== false && R() < 1 / 6) p += dJosa('\n- 이번엔 메신저 프로필 상태 메시지도 꼭 바꿔. 대사 다 쓴 뒤, 기분 줄 바로 앞에 `상태: (20자 안쪽 한 줄)`을 따로 한 줄로 써. 지금 네 상황이나 기분을 네 말투로, 지금 것과 다르게 (지금 상태 메시지: ' + (((store.status || {}).text) || '(없음)') + '). 대사에서 상태 메시지 얘기는 하지 마.');
    if (cfg.photo_diary_on !== false) {
      p += '\n' + D_PHOTO_DETAIL;
      if (R() < 1 / 8) p += '\n- 이번 답장에는 지금 네가 있는 곳이나 보고 있는 걸 찍은 사진 한 장을 같이 보내. 말풍선 하나를 (사진: ...)으로 쓰고, 나머지는 평소처럼 대답.';
      p += dJosa('\n- ' + u + '이(가) 사진을 보여 달라거나 지금 뭐 하는지 보여 달라고 하면 (사진: ...)으로 보내 줘.');
    }
    if (pending.length > 1) p += dJosa('\n- 네 마지막 답장 뒤로 ' + u + '이(가) 메시지를 ' + pending.length + '개 보냈어. 전부 다 읽고, 하나씩 따로 대꾸하지 말고 한 흐름으로 자연스럽게 답해.');
    p += '\n- 네가 바로 앞에서 이미 한 말은 되풀이하지 말고, 대화를 이어 가.';
    var cards = pending.filter(function (r) { return r.card; }).map(function (r) { return r.card; });
    if (cards.length) {
      p += dJosa('\n- ' + u + '이(가) 가챠(뽑기)에서 뽑은 걸 너한테 보여 줬어. 네 성격대로 그 물건에 반응해 줘.');
      if (cards.some(function (c) { return c.r === 'SSR'; })) p += ' 특히 SSR 카드는 아주 드물게 나오는 특별 카드야. 카드 설명의 주제로, 평소보다 진심이 담긴 특별한 말을 해 줘 (평소엔 잘 안 하는 말이면 더 좋아).';
    }
    var res = await geminiDirect(dSystem(), p, { max: 4096, timeout: 60000, hedge: 18000, think: ((cfg.think || {}).chat) || 'high' });   // GitHub 와 같은 생각 단계 → 같은 세가
    var at = stamp(), text = res.text, emoji = null, t;
    t = dTake(text, '반응'); text = t.text; if (t.got[0] && !/[0-9A-Za-z가-힣ㄱ-ㅎ]/.test(t.got[0])) emoji = t.got[0].split(/\s+/)[0];
    t = dTake(text, '선물'); text = t.text; var handed = t.got;
    t = dTake(text, '가챠'); text = t.text; var gives = t.got;
    t = dTake(text, '(?:비밀[ \\t]*)?메모'); text = t.text; var memos = t.got;
    t = dTake(text, '기분'); text = t.text; var moods = t.got;
    t = dTake(text, '상태(?:[ \\t]*메시지)?'); text = t.text; var sts = t.got;
    t = dTake(text, '돌보기'); text = t.text; var cares = t.got.map(function (w) { return /밥|먹|간식|우유/.test(w) ? 'feed' : /씻|목욕/.test(w) ? 'wash' : /놀|장난/.test(w) ? 'play' : /재우|잠|재워/.test(w) ? 'sleep' : null; }).filter(Boolean).slice(0, 2);
    var rows = dRows(dBubbles(text.trim()), at, res.model);
    var upd = { rows: rows, upto: pending.map(function (r) { return r.at; }).sort().pop() };
    if (emoji && cfg.react_on !== false) upd.react = [pending[pending.length - 1].id, emoji];
    if (memos.length && cfg.memo_on !== false) upd.memo = { id: uid('n'), at: at, text: memos.join(' ').slice(0, 400) };
    if (moods.length) { var mm = moods[moods.length - 1], me = /^(\S+?)\s+(.+)$/.exec(mm); upd.mood = me && !/[0-9A-Za-z가-힣ㄱ-ㅎ]/.test(me[1]) ? { e: me[1], t: me[2].slice(0, 8), at: at } : { e: '', t: mm.slice(0, 8), at: at }; }
    if (sts.length) upd.status = { text: sts[sts.length - 1].replace(/^["'“”]+|["'“”]+$/g, '').slice(0, 40), at: at };
    upd.photos = rows.filter(function (r) { return PHOTO_RE.test((r.text || '').trim()); }).map(function (r) { return { id: r.id, at: r.at, text: PHOTO_RE.exec(r.text.trim())[1] }; });
    if (liked.length) upd.likeTold = liked.map(function (q) { return q.id; });
    if (pulled) {
      var give = !pulled.miss && gives.some(function (g) { return /선물|준|줄/.test(g) && g.indexOf('내') < 0; });
      rows.unshift({ id: uid('a'), from: 'ai', text: '', card: Object.assign({}, pulled, { gift: give, by: 'ai' }), at: at, model: res.model, direct: true });
      if (!pulled.miss) upd.gachaAi = { id: pulled.id, gift: give };
    }
    if (handed[0]) {
      var h = handed[0], hit = coll.indexOf(h) >= 0 ? h : coll.filter(function (k) { var n = GACHA.byId[k].name; return n.indexOf(h) >= 0 || h.indexOf(n) >= 0; })[0];
      if (hit) { var it = GACHA.byId[hit]; rows.push({ id: uid('a'), from: 'ai', text: '', card: { id: it.id, type: it.type || '', r: it.r || '', e: it.e || '', name: it.name, desc: it.desc || '', gift: true, by: 'ai', handed: true }, at: at, model: res.model, direct: true }); upd.give = hit; }
    }
    function applyTo(d) {
      if (upd.upto <= (d.answered_upto || '')) return false;            // 그 사이 다른 데서 이미 답함
      var have = {}; d.chat.forEach(function (x) { have[x.id] = 1; });
      upd.rows.forEach(function (x) { if (!have[x.id]) d.chat.push(x); });
      d.answered_upto = upd.upto;
      if (upd.react) d.chat.forEach(function (x) { if (x.id === upd.react[0]) x.react_ai = upd.react[1]; });
      if (upd.memo) d.memos = (d.memos || []).concat([upd.memo]).slice(-300);
      if (upd.mood) { d.mood = upd.mood; if (upd.mood.e) { d.mood_log = d.mood_log || {}; d.mood_log[String(upd.mood.at || stamp()).slice(0, 10)] = upd.mood.e; } }
      if (upd.status) d.status = upd.status;
      if (cares.length && d.pet) cares.forEach(function (c) { petAct(d, c, 'ai', at); });
      if (upd.photos.length) { var hv = {}; (d.photos || []).forEach(function (x) { hv[x.id] = 1; }); d.photos = (d.photos || []).concat(upd.photos.filter(function (x) { return !hv[x.id]; })).slice(-300); }
      if (upd.likeTold) (d.feed || []).forEach(function (q) { if (upd.likeTold.indexOf(q.id) >= 0) q.like_told = true; });
      var g = null;
      if (upd.gachaAi || upd.give) { g = d.gacha = d.gacha || {}; g.inv = g.inv || {}; g.ai_inv = g.ai_inv || {}; }
      if (upd.gachaAi) {
        var gid = upd.gachaAi.id;
        if (upd.gachaAi.gift) { if (g.inv[gid]) g.pt = (g.pt == null ? 30 : g.pt) + 3; g.inv[gid] = (g.inv[gid] || 0) + 1; }
        else g.ai_inv[gid] = (g.ai_inv[gid] || 0) + 1;
      }
      if (upd.give && g.ai_inv[upd.give] > 0) {
        g.ai_inv[upd.give]--; if (!g.ai_inv[upd.give]) delete g.ai_inv[upd.give];
        if (g.inv[upd.give]) g.pt = (g.pt == null ? 30 : g.pt) + 3; g.inv[upd.give] = (g.inv[upd.give] || 0) + 1;
      }
      return true;
    }
    var local = JSON.parse(JSON.stringify(store));
    if (applyTo(local)) setStore(local);
    renderChat(); updateBusy();
    await saveChat(function (d) { applyTo(d); }, '답장 (바로)');      // 주의: mutate 가 값을 돌려주면 그 값이 저장됨 → 아무것도 돌려주지 않게
    var memEvery = +dC('memory_every', 40), mu = ((store.memory || {}).upto) || '';                      // 기억 정리는 뒤에서 GitHub 가 (안 기다림)
    if (store.chat.filter(function (r) { return r.at > mu; }).length >= memEvery && !busyWith('memory')) requestAI('memory');
    return true;
  }


  // ---------------------------------------------------------------- ⚡ 3단계: 타임라인도 폰에서 바로 (새 글 · 댓글 답글)
  function dFeedRules() {
    var u = cfg.user_name || '나', o = tlRaw('official'), sc = tlRaw('secret'), me = tlRaw('mine');
    return dJosa('# SNS 설정\n' +
      '- 공계 ' + (o.handle || '') + ' (' + (o.name || '') + '): ' + (o.about || '공개 계정. 반듯하고 공식적인 말투, 사생활은 숨김.') + '\n' +
      '- 비계 ' + (sc.handle || '') + ': ' + (sc.about || '진짜 속마음을 쓰는 비밀 계정. 꾸밈없는 혼잣말.') + ' ' + u + '도 이 계정을 알고 보고 있어.\n' +
      '- ' + u + '의 계정 ' + (me.handle || '') + ': ' + u + '이(가) 쓰는 계정. 팬들은 이 사람이 너와 특별한 관계라는 걸 몰라.\n' +
      '- 팬들: ' + ((TL && TL.fans) || '팬들은 요즘 네게 진심인 여자가 생긴 것 같다고 눈치챈 정도. 누군지는 몰라.') + '\n' +
      '- 직급: 너는 팀장이 아니라 그냥 팀원이야. 팬·동료·누구도 너를 \'팀장님\'이나 다른 직급으로 부르지 않아. 팬들은 이름·닉네임으로 불러.\n') + dFriends(true);
  }
  function dJSON(text) { var m = /\{[\s\S]*\}/.exec(text || ''), j; try { j = JSON.parse(m ? m[0] : text); } catch (e) { throw new Error('결과를 읽지 못했어요'); } frNorm(j); return j; }
  function frWho(v) {             // AI가 "도윤" · "@doyun_k" · "fr1=도윤" · "fr1(도윤)" 처럼 써도 fr1 로
    var t = String(v == null ? '' : v).trim(); if (!t || /^(official|secret|mine|fan)$/.test(t) || (isFr(t) && frOf(t))) return null;
    var m = /fr\d/.exec(t); if (m && frOf(m[0])) return m[0];
    var k = t.replace(/^@/, '').split(/[\s=(·,]/)[0].toLowerCase(), hit = null;
    frList().forEach(function (f) { if (!hit && (k === String(f.name).trim().toLowerCase() || k === hNorm(f.handle).toLowerCase() || t === String(f.name).trim())) hit = f.id; });
    if (/공계|official/i.test(t)) return 'official'; if (/비계|secret/i.test(t)) return 'secret';
    return hit;
  }
  function frNorm(o) {
    if (!frList().length || !o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach(frNorm);
    ['who', 'account'].forEach(function (k) { if (typeof o[k] === 'string') { var w = frWho(o[k]); if (w) o[k] = w; } });
    Object.keys(o).forEach(function (k) { if (o[k] && typeof o[k] === 'object') frNorm(o[k]); });
  }
  function dHandle(h, d) { return '@' + String(h || d).replace(/[^0-9A-Za-z_.]/g, '').slice(0, 24).replace(/^@/, ''); }
  function dHead() { var day = stamp().slice(0, 10); return dJosa('지금은 ' + dDateLabel(day) + ' ' + stamp().slice(11, 16) + dTodayNote(day) + '.\n\n'); }
  var D_TOPIC_OFF = ['업무 공지나 안내', '오늘 일정이나 짧은 근황', '계절·날씨 인사', '팬들한테 짧은 감사', '동료나 현장 이야기', '주의 당부 (안전·건강)', '일하다 찍은 사진에 붙일 한 줄', '작은 성과나 끝낸 일 보고'];
  var D_TOPIC_FAN = ['추파 댓글 읽다가 피곤해짐', '모르는 사람이 사진 찍어 올린 게 싫음', '사생활 캐묻는 댓글', "'진심인 여자 생겼다'는 수군거림이 거슬리는데 내심 싫지만은 않음", '알림이 너무 많이 와서 폰 던지고 싶음', '받은 선물이나 편지 처리 곤란', '길에서 알아보고 말 거는 사람', '팬들이 {u}을(를) 알아챌까 봐 신경 쓰임', '공계 관리하라는 잔소리', '동료가 팬 댓글 보여 주면서 놀림', '팬들이 멋대로 지어낸 소문', '이상하게 잘생기게 그린 팬아트', '공계에선 웃는 척해야 하는 게 지침', '{u}이(가) 팬 댓글 보고 질투할까 봐 / 질투하면 귀엽겠다'];
  var D_TOPIC_SEC = ['오늘 먹은 것이나 먹고 싶은 것', '잠이 안 오는 밤', '날씨나 계절', '일하다 본 사소한 장면', '{u}이(가) 했던 말이 갑자기 떠오름', '{u}한테 사 주고 싶은 것', '혼자 하는 다짐', '피곤함이나 몸 상태', '어릴 적 기억 한 조각', '간밤에 꾼 꿈', '{u}이(가) 보고 싶음', '팬 말고 다른 사소한 짜증', '혼자 웃긴 일', '{u} 몰래 준비하는 것 (힌트만)', '{u}의 버릇이나 귀여운 점', '조용히 듣는 노래 분위기 (가사 인용 없이)'];
  function dFeedVariety() {     // 글이 매번 비슷해지지 않게 (ai.py feed_variety 와 같음)
    var u = cfg.user_name || '나', pick = function (a) { return a[Math.floor(Math.random() * a.length)]; };
    var recent = (store.feed || []).filter(function (p) { return (p.by === 'official' || p.by === 'secret') && String(p.text || '').trim(); }).slice(-8);
    var s1 = pick(D_TOPIC_SEC), s2 = pick(D_TOPIC_SEC.filter(function (x) { return x !== s1; }));
    var x = Math.random();
    if (x < 0.35) s1 = '공계 팬 때문에 피곤한 마음 — 이번엔 ' + pick(D_TOPIC_FAN);
    else if (x < 0.55) s1 = '독일어 고백 — {u}은(는) 독일어를 Ich liebe dich 말고는 모르니까 못 알아볼 거라 생각하고, 독일어로만 솔직한 마음을 씀. 한국어 단어는 섞지 마. text 는 독일어, ko 에 자연스러운 한국어 번역';
    var out = "- 이번 글 주제: 공계는 '" + pick(D_TOPIC_OFF) + "', 비계는 '" + s1 + "' (두 개면 하나는 '" + s2 + "'). 주제에 맞춰서 새로 써.\n" + (Math.random() < 0.4 ? '- 알티를 한다면 이번엔 독일어 감성 글로 (지어낸 독일 계정, rt.text 는 독일어, rt.ko 에 한국어 번역).\n' : '');
    if (recent.length) out += '- 아래는 최근에 네가 쓴 글이야. 주제·첫마디·문장 구조·단어(예: 귀찮다, 짜증, 그 녀석)가 이것들과 겹치면 안 돼. 완전히 다른 결로:\n' +
      recent.map(function (p) { return '    (' + (p.by === 'official' ? '공계' : '비계') + ') ' + String(p.text).slice(0, 80); }).join('\n') + '\n';
    return dJosa(dNames(out.replace(/\{u\}/g, u)));
  }
  function dCleanRt(t, rt) { t = String(t || '').trim(); return /^(알티|RT|리트윗)\s*[—\-:]/i.test(t) || (rt && t && String(rt.text || '').indexOf(t) >= 0) ? '' : t; }
  var FR_ON = false, FRP_ON = false;
  async function feedPostDirect() {
    var u = cfg.user_name || '나', feed = store.feed || [];
    var frO = frList().filter(function (f) { return f.f_off; }), frS = frList().filter(function (f) { return f.f_sec; });
    FR_ON = (frO.length || frS.length) > 0 && Math.random() < 0.6;
    var frM = frList(); FRP_ON = frM.length > 0 && Math.random() < 0.85;
    var fnm = function (ls) { return ls.map(function (f) { return f.id + '=' + f.name + ' ' + acc(f.id).handle; }).join(', ') || '(없음)'; };
    var p = dHead() + '# 기억\n' + (((store.memory || {}).summary) || '(아직 없음)') + '\n\n# 최근 ' + u + '와의 대화\n' + dHistory() + '\n\n# 지금까지 올라온 SNS 글\n' + dFeedDigest(8) + '\n\n' + dPhoneDigest() + dFeedRules() +
      '\n# 할 일\n지금 SNS에 새로 올릴 글을 정해 줘: 공계 1개, 비계 1~2개.\n' + dFeedVariety() + dJosa(
      (dPhoneDigest() ? '- 위 "네 폰 기록"(둘이 키우는 아이, 쇼핑, 위치, 검색, 캘린더 일정 등)은 비계 글에만 가끔(세 번에 한 번쯤) 자연스럽게 묻어나게 (예: 새벽에 애 밥 주러 일어남 / 딸기우유 24팩 시킴. 누구 때문에). 공계에는 절대 쓰지 마. 팬들은 몰라.\n' : '') +
      '- 요즘 ' + u + '와 나눈 대화와 네 일상, 감정이 자연스럽게 묻어나게. 이미 올린 글과 겹치지 않게. 한 글은 200자 안쪽.\n' +
      '- 공계 글: ' + u + '와의 관계는 절대 드러내지 마. likes 는 팬이 많은 계정답게 수천~수만.\n' +
      '- 공계 글에는 팬·시민·동료가 단 댓글 fans 를 3~5개. 사람마다 말투를 다르게, name 은 그럴듯한 닉네임, handle 은 @로 시작하는 영어 아이디. 그중 1~2개는 너한테 대놓고 추파를 던지는 댓글(외모 칭찬, 밥 먹자, 연락처 등). 다른 팬은 \'요즘 달라졌다\', \'진심인 여자 생긴 듯\' 하고 수군거려도 좋아.\n' +
      '- 추파 댓글에는 네가 공계로 짧고 딱딱하게 선을 긋는 답글 reply 를 달아. 매번 다른 말로, 최근 답글이랑 겹치지 않게. 답글 안 다는 댓글은 reply 를 빈칸으로.\n' +
      '- 비계에서는 가끔(세 번에 한 번쯤) 다른 사람 글을 알티(재게시)해. 마음에 와닿는 문장, 사랑이나 그리움에 관한 짧고 좋은 글, 위로가 되는 말 같은 것. 글쓴이는 지어낸 계정(rt.name, rt.handle)이고 문장도 네가 새로 지어내. 실제 사람·책·노래 가사는 인용하지 마. 그냥 알티면 text 를 비우고, 한마디 얹는 인용이면 text 에 짧게 (예: 이거 딱 그녀석 얘기네).\n' +
      '- 비계는 ' + u + '하고만 노는 계정이라 다른 사람 반응은 없어 (likes 는 0). 단, 비계 맞팔 친구의 friends 답글은 예외.\n' +
      '- 비계 글: 꾸밈없는 혼잣말, 짧게. 위에서 정한 주제로. ' + u + '이(가) 볼 걸 알고 쓰는 듯한 느낌이 가끔 나도 좋아. 혼자 쓰는 계정이라 가끔(다섯 번에 한 번쯤) 거친 말이나 가벼운 욕(아 씨, 젠장 정도)이 섞여도 돼. fans 는 빈칸.\n') +
      '- trends: 지금 네 세계관 속 SNS 실시간 트렌드 4~5개. 1~2개는 네 공계 글·팬 반응·요즘 소문과 엮인 것 (예: 공계 해시태그, \'세가 반말\', \'세가 요즘 달라짐\' 같은 팬들 화제), 나머지는 네 세계관의 다른 소식·유행·동네 일. label 은 짧게 (해시태그 가능), kind 는 \'실시간 트렌드\' / \'트렌드 중\' / \'(분야) · 트렌드\' 같은 작은 표시, about 은 무슨 얘긴지 한 줄.\n' +
      (FR_ON ? dJosa('- 👥 이번엔 맞팔 친구들이 네 글에 멘션 답글을 꼭 달아 (빼먹지 마): 그 post 에 friends 배열. 공계 글엔 공계 맞팔 친구(' + fnm(frO) + ')만, 비계 글엔 비계 맞팔 친구(' + fnm(frS) + ')만. 해당 친구가 없는 글엔 friends 를 빈 배열로. 글 1~2개에만.\n' +
        '  첫 답글은 맞팔 친구가 달고, 공계 글이면 핑퐁엔 다른 친구(' + fnm(frList()) + ')도 끼어도 돼.\n' +
        '  friends 는 순서대로 이어지는 답글 줄기야: 첫 번째는 네 글에 단 답글, 그다음부터는 바로 앞 답글에 단 답글. 친구끼리 한두 번 (필요하면 두세 번) 핑퐁, 총 2~4개. 트위터 답글처럼 text 는 상대 @아이디 로 시작.\n' +
        '  중간이나 끝에 너(그 글의 계정: who=official 또는 secret)가 퉁명하게 짧게 한마디 끼어도 돼. 친구들은 소개 설정 그대로의 말투로. ' + u + ' 답글은 쓰지 마.\n') : '') +
      '- JSON 으로만 답해: {"trends":[{"label":"...","kind":"...","about":"..."}],"posts":[{"account":"official 또는 secret","text":"...","likes":숫자,"fans":[{"name":"...","handle":"@...","text":"...","reply":""}],"ko":"","rt":{"name":"","handle":"","text":"","ko":""}}]} (ko 는 독일어로 썼을 때만 한국어 번역. rt 는 알티할 때만 채우고, 아니면 빈칸)';
    if (FRP_ON) p = p.replace('\n- JSON 으로만 답해: {', dJosa('\n- 💞 이번엔 친구 커플도 자기 계정에 글을 올려 (' + u + ' 홈 타임라인에 뜸): friend_posts 에 2~3개 (꼭 넣어). who 는 ' + fnm(frM) + '. 멘션 말고 퍼블트(공개 혼잣말 트윗)로 — 글 text 는 @ 로 시작하지 마. 각 계정 소개 그대로 그 계정다운 글로 (레이싱 얘기만 하는 공계면 그 얘기만, 비계면 속마음·꽁냥 등). 계정별 소개가 최우선이야: 한 사람이 공계·비계 등 여러 계정을 가질 수 있으니 소개를 보고 같은 사람인지 파악해. 연애·사생활을 숨기는 계정(공계 등)은 연애티·꽁냥 글 금지, 그 계정 글엔 연인도 연애티 나는 답글 금지(아는 사이·팬처럼만). 꽁냥·연인 핑퐁은 연애를 드러내도 되는 계정(비계 등)에서만. likes 는 수십~수백.\n' +
      '  각 글의 replies 는 순서대로 이어지는 답글 줄기 (첫 번째는 그 글에 단 답글, 다음은 바로 앞 답글에 단 답글): 소개상 자연스러운 사람(연인·친구·같은 세계 사람)과 핑퐁 한두 번 (필요하면 두세 번), 총 1~4개. text 는 상대 @아이디 로 시작.\n' +
      '  너는 그 친구랑 공계 맞팔이면 official, 비계 맞팔이면 secret 으로 가끔 퉁명하게 한마디 껴도 돼 (안 껴도 됨). ' + u + ' 답글은 쓰지 마.') + '\n- JSON 으로만 답해: {"friend_posts":[{"who":"fr1","text":"...","likes":숫자,"replies":[{"who":"fr2","text":"@..."}]}],');
    if (FR_ON) p = p.replace('"fans":[{"name"', '"friends":[{"who":"fr1","text":"@..."},{"who":"fr2","text":"@..."}],"fans":[{"name"');
    var res = await geminiDirect(dSystem(), p, { max: 8192, timeout: 45000, hedge: 10000, json: true });
    var j = dJSON(res.text), base = Date.now();
    var isRt = function (q) { return q.account === 'secret' && q.rt && String(q.rt.text || '').trim(); };
    var lst = (j.posts || []).filter(function (q) { return (q.text || isRt(q)) && (q.account === 'official' || q.account === 'secret'); }).slice(0, 3);
    if (!lst.length) throw new Error('올릴 글이 없대요');
    var posts = lst.map(function (q, i) {
      var t0 = base - 7 * 60000 * (lst.length - 1 - i), at = stampAt(t0), cm = [];
      if (q.account === 'official') (q.fans || []).slice(0, 6).forEach(function (f, k) {
        if (!f || !f.text) return;
        var fat = stampAt(t0 + 40000 * (k + 1)), cid = uid('f');
        cm.push({ id: cid, by: 'fan', name: String(f.name || '익명').slice(0, 30), handle: dHandle(f.handle, 'user'), text: String(f.text).slice(0, 300), at: fat });
        if (String(f.reply || '').trim()) cm.push({ id: uid('f'), by: 'official', text: String(f.reply).trim().slice(0, 300), at: fat, reply_to: cid });
      });
      if (FR_ON) {                 // 👥 친구 멘션 답글 줄기 (핑퐁)
        var okW = (q.account === 'official' ? frO : frS).map(function (f) { return f.id; }), prev = null, ft = t0 + 40000 * (cm.length + 2);
        var okAny = q.account === 'official' ? frList().map(function (f) { return f.id; }) : okW;   // 공계는 공개라 핑퐁엔 다른 친구도 낄 수 있음
        (q.friends || []).filter(function (r) { return r && String(r.text || '').trim(); }).slice(0, 5).forEach(function (r) {
          if (!prev ? okW.indexOf(r.who) < 0 : (okAny.indexOf(r.who) < 0 && r.who !== q.account)) return;
          var c = { id: uid('f'), by: r.who, text: String(r.text).trim().slice(0, 300), at: stampAt(ft + 70000 * (cm.length)) }; if (prev) c.reply_to = prev; prev = c.id; cm.push(c);
        });
      }
      var post = { id: uid('p'), by: q.account, text: (isRt(q) ? dCleanRt(q.text, q.rt) : String(q.text || '').trim()).slice(0, 600), at: at, likes: q.account === 'official' ? Math.max(0, q.likes | 0) : 0, comments: cm, model: res.model, direct: true };
      if (String(q.ko || '').trim() && post.text) post.ko = String(q.ko).trim().slice(0, 600);
      if (isRt(q)) { post.rt = { name: String(q.rt.name || '익명').slice(0, 30), handle: dHandle(q.rt.handle, 'someone'), text: String(q.rt.text).trim().slice(0, 400), likes: 800 + Math.floor(Math.random() * 60000) }; if (String(q.rt.ko || '').trim()) post.rt.ko = String(q.rt.ko).trim().slice(0, 400); }
      return post;
    });
    if (FR_ON && !posts.some(function (x) { return x.comments.some(function (c) { return isFr(c.by); }); })) {   // 빼먹었으면 친구 답글만 한 번 더
      var tp = posts.filter(function (x) { return x.by === 'official' ? frO.length : frS.length; })[0];
      if (tp) try { await frThreadDirect(tp, tp.by === 'official' ? frO : frS); } catch (e) { console.log('friend thread', e && e.message); }
    }
    var frPosts = FRP_ON ? frMakePosts(j.friend_posts, base, res.model) : [];
    if (FRP_ON && !frPosts.length) try { frPosts = await frPostsDirect(frM, base); } catch (e) { console.log('friend posts', e && e.message); }   // 빼먹었으면 한 번 더
    posts = posts.concat(frPosts);
    var trends = dCleanTrends(j.trends);
    await saveChat(function (d) { d.feed = d.feed || []; var have = {}; d.feed.forEach(function (x) { have[x.id] = 1; }); posts.forEach(function (x) { if (!have[x.id]) d.feed.push(x); }); d.feed.sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; }); d.feed = d.feed.slice(-150); if (trends.length) dTrendsApply(d, { trends: trends }); }, '타임라인 새 글 (바로)');
  }
  function frMakePosts(list, base, model) {
    return (list || []).filter(function (q) { return q && frOf(q.who) && String(q.text || '').trim(); }).slice(0, 3).map(function (q, i) {
      var t0 = base - (9 + 13 * i) * 60000, me = frOf(q.who), prev = null, cm = [];
      (q.replies || []).filter(function (r) { return r && String(r.text || '').trim(); }).slice(0, 5).forEach(function (r) {
        if (!(frOf(r.who) || (r.who === 'official' && me.f_off) || (r.who === 'secret' && me.f_sec))) return;
        var c = { id: uid('f'), by: r.who, text: String(r.text).trim().slice(0, 300), at: stampAt(t0 + 80000 * (cm.length + 1)) }; if (prev) c.reply_to = prev; prev = c.id; cm.push(c);
      });
      return { id: uid('p'), by: q.who, text: String(q.text).trim().replace(/^(@[0-9A-Za-z_.]+[\s,]*)+/, '').trim().slice(0, 500) || String(q.text).trim().slice(0, 500), at: stampAt(t0), likes: Math.max(0, q.likes | 0), comments: cm, model: model, direct: true };
    });
  }
  async function frPostsDirect(frM, base) {      // 친구네 글만 따로 (본 호출이 빼먹었을 때)
    var u = cfg.user_name || '나', fnm = frM.map(function (f) { return f.id + '=' + f.name + ' ' + acc(f.id).handle; }).join(', ');
    var recent = (store.feed || []).filter(function (p) { return isFr(p.by); }).slice(-6).map(function (p) { return '- ' + acc(p.by).name + ': ' + String(p.text).slice(0, 80); }).join('\n');
    var pr = dFriends(true) + '\n# 할 일\n친구 커플이 자기 계정에 올린 새 글 2~3개를 만들어 줘 (' + u + ' 홈 타임라인에 뜸). who 는 ' + fnm + '.\n' +
      '- 멘션 말고 퍼블트(공개 혼잣말 트윗)로. 글 text 는 @ 로 시작하지 마. 각 계정 소개 그대로 그 계정다운 글로 (공계는 소개에 적힌 얘기만, 비계면 속마음·꽁냥·짜증 등). 계정별 소개가 최우선이야: 한 사람이 공계·비계 등 여러 계정을 가질 수 있으니 소개를 보고 같은 사람인지 파악해. 연애·사생활을 숨기는 계정(공계 등)은 연애티·꽁냥 글 금지, 그 계정 글엔 연인도 연애티 나는 답글 금지(아는 사이·팬처럼만). 꽁냥·연인 핑퐁은 연애를 드러내도 되는 계정(비계 등)에서만. 최근 글이랑 겹치지 않게.\n' + (recent ? '- 최근 친구네 글:\n' + recent + '\n' : '') +
      '- 각 글의 replies 는 순서대로 이어지는 답글 줄기: 소개상 자연스러운 사람과 핑퐁 한두 번 (연애 숨기는 계정이면 연애티 없이) (필요하면 두세 번), 총 1~4개. text 는 상대 @아이디 로 시작. 너(세가)는 맞팔일 때만 가끔 official/secret 으로 퉁명하게 한마디. ' + u + ' 답글은 쓰지 마.\n' +
      '- JSON 으로만: {"friend_posts":[{"who":"fr1","text":"...","likes":숫자,"replies":[{"who":"fr2","text":"@..."}]}]}';
    var res = await geminiDirect(dSystem(), dJosa(pr), { max: 6144, timeout: 50000, hedge: 12000, json: true });
    return frMakePosts(dJSON(res.text).friend_posts, base, res.model);
  }
  async function frThreadDirect(post, first) {     // 새 글 하나에 친구 멘션 답글 줄기 (핑퐁)
    var u = cfg.user_name || '나', all = frList(), fnm = function (ls) { return ls.map(function (f) { return f.id + '=' + f.name + ' ' + acc(f.id).handle; }).join(', '); };
    var pr = dFriends(true) + '\n# 할 일\n네가 방금 ' + (post.by === 'official' ? '공계' : '비계') + '에 올린 글: "' + (post.text || (post.rt && post.rt.text) || '') + '"\n' +
      '이 글에 맞팔 친구들이 단 멘션 답글 줄기를 만들어 줘. 첫 답글은 ' + fnm(first) + ' 중에서.' + (post.by === 'official' ? ' 그 뒤 핑퐁엔 ' + fnm(all) + ' 누구든.' : ' 그 뒤도 이 친구들만.') + '\n' +
      '- 순서대로 이어지는 답글: 첫 번째는 네 글에 단 답글, 그다음은 바로 앞 답글에 단 답글. 친구끼리 한두 번 (필요하면 두세 번) 핑퐁, 총 2~4개. text 는 상대 @아이디 로 시작.\n' +
      '- 친구들은 소개 설정 그대로의 말투로. 중간이나 끝에 너(who=' + post.by + ')가 퉁명하게 짧게 한마디 끼어도 돼. ' + u + ' 답글은 쓰지 마.\n' +
      '- JSON 으로만: {"friends":[{"who":"fr1","text":"@..."},{"who":"fr2","text":"@..."}]}';
    var res = await geminiDirect(dSystem(), dJosa(pr), { max: 4096, timeout: 45000, hedge: 12000, json: true }), j = dJSON(res.text);
    var okW = first.map(function (f) { return f.id; }), okAny = post.by === 'official' ? all.map(function (f) { return f.id; }) : okW, prev = null, t0 = Date.parse(post.at) + 120000;
    (j.friends || []).filter(function (r) { return r && String(r.text || '').trim(); }).slice(0, 5).forEach(function (r) {
      if (!prev ? okW.indexOf(r.who) < 0 : (okAny.indexOf(r.who) < 0 && r.who !== post.by)) return;
      var c = { id: uid('f'), by: r.who, text: String(r.text).trim().slice(0, 300), at: stampAt(Math.min(Date.now(), t0 + 70000 * post.comments.length)) }; if (prev) c.reply_to = prev; prev = c.id; post.comments.push(c);
    });
  }
  function stampAt(ms) { return stamp(new Date(ms)); }
  var D_DRAMA_P = 0.3, D_DRAMA_GAP_H = 20;     // 내 글에 팬들이 시비 거는 사건 (ai.py DRAMA_ 와 같음)
  var D_DRAMA_RULE = "- 🔥 이번엔 사건이 있어: 공계 팬 몇 명이 (공계에서 네가 {u}한테만 말투가 다른 걸 보고) {u}의 계정을 찾아냈어. " +
    "{u}의 글 (target={t})에 팬들이 의심·시비 댓글 drama.fans 를 2~3개 달아 (예: 세가님 여친이세요? 설마 / 솔직히 안 어울림 / 뭐 하는 분이에요?). " +
    "사람마다 말투 다르게. 살짝 얄밉고 질투 섞인 정도로, 심한 욕설·외모 비하·협박은 빼.\n" +
    "- 너는 공계에 공지 글 drama.notice 하나를 올려: 억측·사생활 캐기 자제해 달라고, 딱딱하고 짧게 ({u}을(를) 직접 언급하진 마). " +
    "drama.notice_fans 는 그 공지에 달린 팬 반응 2~3개 (수군거림, 사과, 더 의심 등).\n" +
    "- 비계에는 drama.secret 글 하나: 그 팬들 때문에 열 받은 혼잣말. 비계는 너 혼자 쓰는 계정이라 거친 말, 가벼운 욕도 OK (예: 아 씨, 미친 거 아냐 정도). {u}이(가) 상처받았을까 걱정하는 마음이 묻어나도 좋아.\n" +
    "- {u}의 글에 다는 네 답글(replies)도 평소처럼 하나. 공계로 감싸 줄지, 비계로 따로 챙길지 네가 골라.\n";
  var D_DRAMA_JSON = ',"drama":{"trend":"팬들 사이에 뜬 화제 키워드 (예: 세가 여친설)","target":"...","fans":[{"name":"...","handle":"@...","text":"..."}],"notice":"...","notice_fans":[{"name":"...","handle":"@...","text":"..."}],"secret":"..."}';
  function dDramaTarget(items) {
    var last = store.drama_at || '';
    if (last && Date.now() - Date.parse(last) < D_DRAMA_GAP_H * 36e5) return null;
    var cand = items.filter(function (it) { return it[0] === 'post' && it[1].by === 'mine' && mentionOf(it[1].text) !== 'secret'; }).map(function (it) { return it[1]; });
    return cand.length && Math.random() < D_DRAMA_P ? cand[cand.length - 1] : null;
  }
  async function feedReplyDirect() {
    var u = cfg.user_name || '나', items = [];
    (store.feed || []).forEach(function (p) {
      if (p.by === 'mine' && !p.seen) items.push(['post', p, null]);
      (p.comments || []).forEach(function (c) { if (c.by === 'mine' && !c.replied) items.push(['comment', p, c]); });
    });
    items = items.slice(-6); if (!items.length) return;
    var dt = dDramaTarget(items), frMut = frList().filter(function (f) { return f.f_mine; });
    var lab = { official: '네 공계', secret: '네 비계', mine: u + '의 계정' };
    var blocks = items.map(function (it) {
      var p = it[1], c = it[2];
      var thread = (p.comments || []).slice(-8).map(function (x) { return '    ' + (x.by === 'official' ? '네 공계' : x.by === 'secret' ? '네 비계' : x.by === 'mine' ? u : isFr(x.by) ? '친구 ' + acc(x.by).name + '(' + x.by + ')' : (x.name || '팬')) + ': ' + String(x.text || '').slice(0, 100); }).join('\n');
      if (c && c.reply_to) {                 // 답글: 어느 댓글에 단 건지
        var to = (p.comments || []).filter(function (x) { return x.id === c.reply_to; })[0];
        if (to) c = Object.assign({}, c, { text: '(↩ ' + ({ official: '네 공계', secret: '네 비계' }[to.by] || (isFr(to.by) ? '친구 ' + acc(to.by).name : '') || to.name || '팬') + ' 댓글 "' + String(to.text || '').slice(0, 60) + '"에 단 답글) ' + c.text });
      }
      var mt = mentionOf(it[0] === 'post' ? p.text : c.text), mnote = mt ? ' (' + u + '이(가) ' + (mt === 'secret' ? '네 비계를 멘션함 → 꼭 secret 으로 답해' : '네 공계를 멘션함 → 꼭 official 로 답해. 팬들도 다 봐') + ')' : '';
      if (it[0] === 'post' && p.rt) return dJosa('[target=' + p.id + '] ' + u + '이(가) 자기 계정에 다른 사람 글을 알티(재게시)했어' + (p.text ? ', 한마디 붙여서: "' + p.text + '"' : '') + mnote + '\n  원글 (' + (p.rt.handle || '누군가') + '): "' + p.rt.text + '"\n  → ' + u + '이(가) 왜 이걸 알티했을지 생각하고, 알티한 글 내용에 반응해 줘.\n  댓글:\n' + (thread || '    (없음)'));
      if (it[0] === 'post') return dJosa('[target=' + p.id + '] ' + u + '이(가) 자기 계정에 새 글을 올렸어' + mnote + ': "' + p.text + '"\n  댓글:\n' + (thread || '    (없음)'));
      var pt = p.rt ? '(알티한 글 ' + (p.rt.handle || '') + ': ' + p.rt.text + ')' + (p.text ? ' 네 한마디: ' + p.text : '') : p.text;
      if (isFr(p.by)) return dJosa('[target=' + c.id + '] 친구 ' + acc(p.by).name + '(' + p.by + ')의 글 "' + String(p.text).slice(0, 200) + '"에 ' + u + '이(가) 댓글을 달았어: "' + c.text + '"\n  → 이건 ' + acc(p.by).name + '이(가) 답해 (account=' + p.by + ', 그 사람 말투로). 너는 안 끼어도 돼.\n  지금까지 댓글:\n' + (p.comments || []).slice(-8).map(function (x) { return '    ' + (x.by === 'mine' ? u : x.by === 'official' ? '네 공계' : isFr(x.by) ? acc(x.by).name : (x.name || '팬')) + ': ' + String(x.text || '').slice(0, 100); }).join('\n'));
      var fw = frPostOf(c.id), fnote = fw ? '\n  → 친구 ' + acc(fw).name + ' 답글에 단 거라 ' + acc(fw).name + '이(가) 답해 (account=' + fw + ', 그 사람 말투로). 네가 퉁명하게 한마디 더 끼고 싶으면 replies 를 하나 더 (account=' + p.by + ').' : '';
      return dJosa('[target=' + c.id + '] ' + lab[p.by] + ' 글 "' + String(pt).slice(0, 200) + '"에 ' + u + '이(가) 댓글을 달았어' + (p.by === 'mine' ? mnote : '') + ': "' + c.text + '"' + fnote + '\n  지금까지 댓글:\n' + thread);
    });
    var pr = dHead() + '# 기억\n' + (((store.memory || {}).summary) || '(아직 없음)') + '\n\n# 최근 ' + u + '와의 대화\n' + dHistory() + '\n\n' + dPhoneDigest() +
      (dPhoneDigest() ? dJosa('(폰 기록 속 아이·쇼핑 같은 둘만의 일은 비계 답글에서만 언급해. 공계에선 절대 X)\n\n') : '') + dFeedRules() +
      '\n# 지금 답할 것\n' + blocks.join('\n\n') + '\n\n# 쓰는 법\n' + dJosa(
      '- target 마다 답글을 하나씩 (짧게, 1~2문장). account 는 그 글의 계정 그대로 (네 공계 글이면 official, 네 비계 글이면 secret). ' + u + '의 글에는 공계·비계 중 어울리는 걸 네가 골라 (다른 사람 눈을 의식하면 official, 진심이면 secret). like 는 좋아요를 누를지.\n' +
      '- 공계에서도 ' + u + '한테만은 말투가 확 부드러워져 (반말, 다정함이 새어 나옴). 팬들 앞이라 티를 덜 내려고 해도 숨겨지지 않는 느낌.\n' +
      '- 비계에서는 꾸밈없이 진심으로.\n' +
      '- 공계에서 ' + u + '에게 답했다면, 그걸 본 팬 댓글 fans 를 0~2개 (예: ?? 저분한테만 왜 반말이세요). 팬들은 ' + u + '이(가) 그 사람이라는 건 몰라.\n' +
      (dt ? D_DRAMA_RULE.replace(/\{u\}/g, u).replace('{t}', dt.id) : '') +
      (frMut.length ? '- 👥 ' + u + ' 계정과 맞팔인 친구(' + frMut.map(function (f) { return f.id + '=' + f.name; }).join(', ') + ')는 ' + u + '의 새 글에 자주 댓글을 달아 (두 번에 한 번 이상, 1~2명) → friends 에. ' + u + '이(가) 글에서 그 친구 아이디를 멘션했으면 그 친구는 꼭 달아. 소개 설정 그대로의 말투로.\n' : '')) +
      '- JSON 으로만 답해: {"replies":[{"target":"...","account":"official 또는 secret' + (frList().length ? ' (친구 글 댓글이면 그 친구 id)' : '') + '","text":"...","like":true}],"fans":[{"target":"...","name":"...","handle":"@...","text":"..."}]' + (frMut.length ? ',"friends":[{"target":"...","who":"fr1","text":"..."}]' : '') + (dt ? D_DRAMA_JSON : '') + '}';
    var res = await geminiDirect(dSystem(), pr, { max: 3072, timeout: 40000, hedge: 9000, json: true });
    var j = dJSON(res.text), at = stamp(), ok = {};
    items.forEach(function (it) { ok[(it[2] || it[1]).id] = 1; });
    var seenT = {};
    var reps = (j.replies || []).filter(function (r) { if (!ok[r.target] || !String(r.text || '').trim() || seenT[r.target]) return false; seenT[r.target] = 1; return true; }).map(function (r) {
      var fm = forcedAcc(r.target), fp = frPostOf(r.target);
      if (fp && !fm && r.account !== 'official' && r.account !== 'secret') fm = fp;      // 친구 글 댓글엔 그 친구가
      return { target: r.target, account: fm || (isFr(r.account) && frOf(r.account) ? r.account : r.account === 'secret' ? 'secret' : 'official'), text: String(r.text).trim().slice(0, 300), like: !!r.like, id: uid('f'), at: at };
    });
    var fans = (j.fans || []).filter(function (f) { return ok[f.target] && String(f.text || '').trim(); }).slice(0, 3).map(function (f) {
      return { target: f.target, name: String(f.name || '익명').slice(0, 30), handle: dHandle(f.handle, 'user'), text: String(f.text).trim().slice(0, 300), id: uid('f'), at: at };
    });
    var frc = (j.friends || []).filter(function (f) { return ok[f.target] && frMut.some(function (x) { return x.id === f.who; }) && String(f.text || '').trim(); }).slice(0, 2).map(function (f) {
      return { target: f.target, by: f.who, text: String(f.text).trim().slice(0, 300), id: uid('f'), at: at };
    });
    var done = reps.length ? reps.map(function (r) { return r.target; }) : Object.keys(ok);
    var dr = dt && j.drama && typeof j.drama === 'object' ? j.drama : null, dfans = [], dadd = [];
    if (dr) {
      var fan = function (f) { return { id: uid('f'), by: 'fan', name: String(f.name || '익명').slice(0, 30), handle: dHandle(f.handle, 'user'), text: String(f.text).trim().slice(0, 300), at: at }; };
      var ok2 = function (f) { return f && String(f.text || '').trim(); };
      dfans = (dr.fans || []).filter(ok2).slice(0, 3).map(fan);
      if (String(dr.notice || '').trim()) dadd.push({ id: uid('p'), by: 'official', text: String(dr.notice).trim().slice(0, 400), at: at, likes: 3000 + Math.floor(Math.random() * 37000), drama: true, comments: (dr.notice_fans || []).filter(ok2).slice(0, 3).map(fan), model: res.model, direct: true });
      if (String(dr.secret || '').trim()) dadd.push({ id: uid('p'), by: 'secret', text: String(dr.secret).trim().slice(0, 400), at: at, likes: 0, drama: true, comments: [], model: res.model, direct: true });
    }
    await saveChat(function (d) {
      if (dfans.length || dadd.length) {
        d.drama_at = at; d.feed = d.feed || [];
        if (dr && String(dr.trend || '').trim()) dTrendsApply(d, { hot: { label: String(dr.trend).trim().slice(0, 40), kind: '🔥 지금 뜨는 중', about: '공계 팬들 사이에서 화제', hot: true, at: at } });
        var hv = {}; d.feed.forEach(function (x) { hv[x.id] = 1; }); dadd.forEach(function (x) { if (!hv[x.id]) d.feed.push(x); });
      }
      (d.feed || []).forEach(function (p) {
        if (dt && p.id === dt.id) { p.comments = p.comments || []; dfans.forEach(function (f) { if (!p.comments.some(function (c) { return c.id === f.id; })) p.comments.push(f); }); }
        if (done.indexOf(p.id) >= 0) p.seen = true;
        var cms = p.comments = p.comments || [], ids = {}; ids[p.id] = 1; cms.forEach(function (c) { ids[c.id] = 1; if (done.indexOf(c.id) >= 0) c.replied = true; });
        reps.forEach(function (r) {
          if (!ids[r.target] || cms.some(function (c) { return c.id === r.id; })) return;
          var c = { id: r.id, by: r.account, text: r.text, at: r.at }; if (r.target !== p.id) c.reply_to = r.target; cms.push(c);
          if (r.like) { if (r.target === p.id) p.liked_ai = true; else cms.forEach(function (x) { if (x.id === r.target) x.liked_ai = true; }); }
        });
        frc.forEach(function (f) { if (ids[f.target] && p.by === 'mine' && !cms.some(function (c) { return c.id === f.id; })) { var c = { id: f.id, by: f.by, text: f.text, at: f.at }; if (f.target !== p.id) c.reply_to = f.target; cms.push(c); } });
        fans.forEach(function (f) { if (ids[f.target] && p.by === 'official' && !cms.some(function (c) { return c.id === f.id; })) cms.push({ id: f.id, by: 'fan', name: f.name, handle: f.handle, text: f.text, at: f.at }); });
      });
    }, '타임라인 답글 (바로)');
  }
  function frPostOf(target) {      // 그 댓글이 친구 글이나 친구 답글에 단 거면 그 친구 id
    var w = null; (store.feed || []).forEach(function (p) { (p.comments || []).forEach(function (c) {
      if (c.id !== target) return;
      if (isFr(p.by)) w = p.by;
      var to = c.reply_to && (p.comments || []).filter(function (x) { return x.id === c.reply_to; })[0];
      if (to && isFr(to.by)) w = to.by;
    }); }); return w;
  }
  var D_FEED_BUSY = false;
  // ---------------------------------------------------------------- 🔍 트렌드 (ai.py trends_apply · make_trend 와 같음)
  function dCleanTrends(lst) {
    return (lst || []).slice(0, 6).filter(function (t) { return t && String(t.label || '').trim(); }).map(function (t) {
      return { label: String(t.label).trim().slice(0, 40), kind: String(t.kind || '실시간 트렌드').trim().slice(0, 30), about: String(t.about || '').trim().slice(0, 120) };
    });
  }
  function dTrendsApply(d, o) {
    var tr = d.trends || {}, items = tr.items || [], cut = new Date(Date.now() - 864e5).toISOString();
    var hot = items.filter(function (t) { return t.hot && new Date(Date.parse(t.at || 0) || 0).toISOString() > cut; });
    if (o.trends) items = o.trends.filter(function (t) { return !hot.some(function (h) { return h.label === t.label; }); });
    if (o.hot) hot = [o.hot].concat(hot.filter(function (h) { return h.label !== o.hot.label; }));
    if (o.trends || o.hot) d.trends = { at: stamp(), items: hot.concat(items).slice(0, 7) };
    if (o.posts) {
      var tp = d.trend_posts = d.trend_posts || {}; tp[o.posts.label] = { at: stamp(), posts: o.posts.posts };
      Object.keys(tp).sort(function (a, b) { return (tp[a].at || '') < (tp[b].at || '') ? -1 : 1; }).slice(0, -12).forEach(function (k) { delete tp[k]; });
      if (d.trend_req === o.posts.label) delete d.trend_req;
    }
  }
  async function trendDirect(label) {
    var u = cfg.user_name || '나', t = (((store.trends || {}).items) || []).filter(function (x) { return x.label === label; })[0] || { label: label, about: '' };
    var p = '# 기억\n' + (((store.memory || {}).summary) || '(아직 없음)') + '\n\n# 지금까지 올라온 SNS 글\n' + dFeedDigest(8) + '\n\n' + dFeedRules() +
      "\n# 할 일\n지금 SNS 트렌드 '" + t.label + "' (" + (t.about || '') + ')를 누르면 보이는, 이 얘기로 떠드는 사람들의 트윗 6~8개를 만들어 줘.\n' + dJosa(
      '- 사람마다 닉네임·말투·입장을 다르게 (팬, 안티, 구경꾼, 정보통인 척하는 사람, 아무 말 하는 사람 등). handle 은 @로 시작하는 영어 아이디.\n' +
      '- 그중 2~3개 트윗에는 replies 로 서로 말싸움하는 답글을 1~3개씩 (예: 반박 → 재반박 → 비꼬기). 유치하고 웃기게 싸워. 심한 욕·혐오·외모 비하·협박은 빼.\n' +
      '- ' + u + '이(가) 진짜 누군지, 너와 무슨 사이인지는 아무도 확실히 몰라 (추측만). 너 자신(공계·비계)은 등장하지 마.\n- likes 는 0~수천.\n') +
      '- JSON 으로만 답해: {"posts":[{"name":"...","handle":"@...","text":"...","likes":숫자,"replies":[{"name":"...","handle":"@...","text":"..."}]}]}';
    var res = await geminiDirect(dSystem(), p, { max: 4096, timeout: 45000, hedge: 10000, json: true });
    var j = dJSON(res.text);
    var posts = (j.posts || []).filter(function (q) { return q && String(q.text || '').trim(); }).slice(0, 9).map(function (q) {
      return { name: String(q.name || '익명').slice(0, 30), handle: dHandle(q.handle, 'user'), text: String(q.text).trim().slice(0, 300), likes: Math.max(0, q.likes | 0),
        replies: (q.replies || []).filter(function (r) { return r && String(r.text || '').trim(); }).slice(0, 4).map(function (r) { return { name: String(r.name || '익명').slice(0, 30), handle: dHandle(r.handle, 'user'), text: String(r.text).trim().slice(0, 300) }; }) };
    });
    if (!posts.length) throw new Error('트윗이 없대요');
    await saveChat(function (d) { dTrendsApply(d, { posts: { label: label, posts: posts } }); }, '트렌드 (바로)');
  }
  var TREND_BUSY = null;
  async function openTrend(label, again) {
    tlTrend = label; tlView = 'search'; renderFeed(); $('#tlBody').scrollTop = 0;
    if (!again && ((store.trend_posts || {})[label])) return;
    if (TREND_BUSY) return;
    TREND_BUSY = label; renderFeed();
    try {
      if (directOn('feed')) {
        try { await trendDirect(label); } catch (e) { toast('⚡ ' + snsFailText(e), 4000); }
        return;
      }
      await saveChat(function (d) { d.trend_req = label; if (again && d.trend_posts) delete d.trend_posts[label]; }, '트렌드 요청');
      var r = await requestAI('feed'); if (r !== 'success') toast('트렌드를 불러오지 못했어요', 3000);
    } catch (e) { handleErr(e); }
    finally { TREND_BUSY = null; renderFeed(); }
  }

  // ================================================================ 세가 폰 (sns.html): 아이폰 홈 화면 + 작은 앱들
  //   폰은 앱 키(⚡)만 씀. 메모는 나만 봄, 캘린더 일정은 세가도 앎 (톡 프롬프트에 들어감).
  var PH = { app: null, month: null, day: null, memo: null, wallURL: '', wallPath: '' };
  var PH_ICON = {
    tl: { name: '타임라인', bg: 'linear-gradient(160deg,#4cb2ff,#1d7fe0)', html: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.6" fill="none" stroke="#fff" stroke-width="2.2"/><path d="M15.6 12v1.3a2.4 2.4 0 0 0 4.8 0V12a8.4 8.4 0 1 0-3.3 6.7" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/></svg>' },
    memo: { name: '메모', bg: 'linear-gradient(160deg,#fff 0 38%,#ffe27a 38%,#f5c518)', html: '<svg viewBox="0 0 24 24"><path d="M6 13h12M6 16.5h9" stroke="#c9a10c" stroke-width="1.6" stroke-linecap="round"/></svg>' },
    photo: { name: '사진', bg: '#fff', html: '<svg viewBox="0 0 24 24">' + ['#ff9f0a', '#ffd60a', '#30d158', '#64d2ff', '#0a84ff', '#bf5af2', '#ff375f', '#ff453a'].map(function (c, i) { return '<ellipse cx="12" cy="7.2" rx="2.6" ry="4.6" fill="' + c + '" opacity=".85" transform="rotate(' + (i * 45) + ' 12 12)"/>'; }).join('') + '</svg>' },
    cal: { name: '캘린더', bg: '#fff', html: '' },
    shop: { name: '쇼핑', bg: 'linear-gradient(160deg,#ffb259,#ff7a1a)', html: '<svg viewBox="0 0 24 24"><path d="M6 8h12l-1 12H7z" fill="#fff"/><path d="M9 8V6.5a3 3 0 0 1 6 0V8" fill="none" stroke="#fff" stroke-width="1.8"/></svg>' },
    loc: { name: '위치', bg: 'linear-gradient(160deg,#ff8fb8,#ff4f8b)', html: '<svg viewBox="0 0 24 24"><path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11z" fill="#fff"/><circle cx="12" cy="10" r="2.4" fill="#ff4f8b"/></svg>' },
    web: { name: '브라우저', bg: '#fff', html: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="#0a84ff" stroke-width="1.6"/><path d="M15.5 8.5 13 13l-4.5 2.5L11 11z" fill="#ff3b30"/><path d="M8.5 15.5 11 11l2 2z" fill="#0a84ff"/></svg>' },
    vid: { name: '유튭', bg: 'linear-gradient(160deg,#ff9ec4,#ff5c8a)', html: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7.5" fill="none" stroke="#fff" stroke-width="1.8"/><path d="M10.4 8.9v6.2l5.1-3.1z" fill="#fff"/></svg>' },
    gos: { name: '썰판', bg: 'linear-gradient(160deg,#ff6a6a,#e8263c)', html: '<svg viewBox="0 0 24 24"><path d="M4.5 6.5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H11l-4 3.5v-3.5h-.5a2 2 0 0 1-2-2z" fill="#fff"/><path d="M12 7.3c-.6 1.6-2 2.2-2 3.9a2 2 0 0 0 4 0c0-.9-.4-1.4-.8-1.9-.1.7-.5 1-.9 1 .3-1.2.2-2.2-.3-3z" fill="#e8263c"/></svg>' },
    pet: { name: '우리 알', bg: 'linear-gradient(160deg,#fff1c9,#ffc8d8)', html: '<svg viewBox="0 0 24 24"><ellipse cx="12" cy="13" rx="6.5" ry="8" fill="#fff" stroke="#f0c9a8" stroke-width=".8"/><circle cx="9.6" cy="10.5" r="1.2" fill="#ffb3c8"/><circle cx="14" cy="15.5" r="1.5" fill="#ffd77a"/><path d="M8.5 12.6l1.6 1.2 1.3-1.5 1.4 1.4 1.3-1.2 1.4 1.1" fill="none" stroke="#c99a7a" stroke-width=".8"/></svg>' },
    calls: { name: '전화', bg: 'linear-gradient(160deg,#6ee27c,#2fb84a)', html: '<svg viewBox="0 0 24 24"><path d="M7.2 3.8l2.3 3.3c.4.6.3 1.3-.2 1.8L8 10.1c.9 2.2 3.6 4.9 5.9 5.9l1.2-1.3c.5-.5 1.2-.6 1.8-.2l3.3 2.3c.6.4.8 1.2.4 1.8l-1 1.7c-.5.8-1.4 1.2-2.3 1C10.5 20.2 3.8 13.5 2.7 6.7c-.2-.9.2-1.8 1-2.3l1.7-1c.6-.4 1.4-.2 1.8.4z" fill="#fff"/></svg>' },
    sms: { name: '문자', bg: 'linear-gradient(160deg,#6ee27c,#2fb84a)', html: '<svg viewBox="0 0 24 24"><path d="M12 4.5c-4.7 0-8.5 3-8.5 6.8 0 2.2 1.3 4.2 3.3 5.4-.2 1.2-.8 2.3-1.6 3.1 1.8 0 3.4-.7 4.6-1.7.7.1 1.4.2 2.2.2 4.7 0 8.5-3 8.5-6.9S16.7 4.5 12 4.5z" fill="#fff"/></svg>' },
    set: { name: '설정', bg: 'linear-gradient(160deg,#a5adb8,#6b7480)', html: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.2" fill="none" stroke="#fff" stroke-width="2"/><path d="M12 3.5v2.6M12 17.9v2.6M3.5 12h2.6M17.9 12h2.6M6 6l1.8 1.8M16.2 16.2 18 18M6 18l1.8-1.8M16.2 7.8 18 6" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg>' }
  };
  var PH_GRID = ['memo', 'photo', 'cal', 'pet', 'shop', 'loc', 'web', 'vid', 'gos', 'calls', 'sms'], PH_DOCK = ['tl', 'set'];
  function phDock() {          // 아래 독에 둘 앱 (최대 4개, 설정에서 고름). 설정은 독이나 화면 어딘가에 꼭 있음
    var ph = store.phone || {}, d = ((ph.dock_v2 && ph.dock) || ['calls', 'sms', 'tl', 'set']).filter(function (k) { return PH_ICON[k]; }).slice(0, 4);
    return d.length ? d : ['tl', 'set'];
  }
  function phInit() {
    document.body.classList.add('ph-on');
    var home = document.createElement('div'); home.id = 'phHome'; home.className = 'ph-home';
    home.innerHTML = '<div class="ph-wall" id="phWall"></div><div class="ph-clock"><div class="ph-date" id="phDate"></div><div class="ph-time" id="phTime"></div></div>' +
      '<div class="ph-wg" id="phWg"></div><div class="ph-grid" id="phGrid"></div><div class="ph-dots"><i></i></div><div class="ph-dock" id="phDock"></div>';
    document.body.appendChild(home);
    var app = document.createElement('div'); app.id = 'phApp'; app.className = 'ph-app'; app.hidden = true;
    app.innerHTML = '<header class="ph-bar"><button class="ph-back" id="phBack">‹ 홈</button><b id="phTitle"></b><button class="ph-act" id="phAct"></button></header><div class="ph-body" id="phBody"></div>';
    document.body.appendChild(app);
    $('#phBack').onclick = phBack;
    home.addEventListener('click', function (e) {
      var b = e.target.closest('[data-ph]'); if (b) { b.classList.add('tap'); setTimeout(function () { b.classList.remove('tap'); phOpen(b.dataset.ph); }, 90); }
      if (e.target.closest('[data-phev]')) phOpen('cal');
    });
    $('#phBody').addEventListener('click', phClick);
    setInterval(function () { if (!$('#phHome').hidden) phClock(); }, 15000);
    phHome();
  }
  function phClock() {
    var n = new Date();
    $('#phTime').textContent = n.getHours() + ':' + ('0' + n.getMinutes()).slice(-2);
    $('#phDate').textContent = (n.getMonth() + 1) + '월 ' + n.getDate() + '일 ' + '일월화수목금토'[n.getDay()] + '요일';
  }
  function phIcon(k) {
    var a = PH_ICON[k], inner = a.html;
    if (k === 'cal') { var n = new Date(); inner = '<span class="ph-calw">' + '일월화수목금토'[n.getDay()] + '요일</span><span class="ph-cald">' + n.getDate() + '</span>'; }
    return '<button class="ph-ic" data-ph="' + k + '"><span class="ph-sq" style="background:' + a.bg + '">' + inner + '</span><span class="ph-nm">' + a.name + '</span></button>';
  }
  function phUpcoming() {        // 다가오는 일정 (캘린더 + 기념일), 가까운 순
    var t = today(), out = (store.calendar || []).filter(function (e) { return e.date >= t; }).map(function (e) { return [e.date, e.title]; });
    nextSpecials().forEach(function (x) { out.push(x); });
    return out.sort(function (a, b) { return a[0] < b[0] ? -1 : 1; });
  }
  function phDday(d) { var n = Math.round((Date.parse(d + 'T00:00:00Z') - Date.parse(today() + 'T00:00:00Z')) / 864e5); return n === 0 ? '오늘' : n > 0 ? 'D-' + n : 'D+' + (-n); }
  function phHome() {
    $('#phHome').hidden = false; $('#phApp').hidden = true; PH.app = null;
    document.body.classList.add('ph-on');
    phClock(); phWall();
    var st = (store.status || {}).text || '', md = store.mood || {}, nx = phUpcoming()[0];
    $('#phWg').innerHTML = '<div class="ph-w"><i class="av ph-wav" data-ai="1"></i><div><b>' + esc(aiName()) + '</b><span>' + esc(st || (md.t ? (md.e || '') + ' ' + md.t : '…')) + '</span></div></div>' +
      (nx ? '<button class="ph-w ev" data-phev="1"><div><b>' + esc(phDday(nx[0])) + '</b><span>' + esc(nx[1]) + '</span></div></button>' : '');
    $$('#phWg [data-ai]').forEach(paintAvatar);
    var dock = phDock();
    $('#phGrid').innerHTML = PH_GRID.concat(PH_DOCK).filter(function (k) { return dock.indexOf(k) < 0; }).map(phIcon).join('');
    $('#phDock').innerHTML = dock.map(phIcon).join('');
    phBadge();
  }
  function phWall() {
    var p = cfg.ph_wall || '';
    if (p !== PH.wallPath) { PH.wallPath = p; PH.wallURL = ''; if (p) Core.imageURL(p).then(function (u) { if (PH.wallPath === p) { PH.wallURL = u || ''; phWall(); } }).catch(function () {}); }
    $('#phWall').style.backgroundImage = PH.wallURL ? 'url("' + PH.wallURL + '")' : '';
    $('#phWall').classList.toggle('custom', !!PH.wallURL);
  }
  function phOpen(k) {
    if (k === 'tl') { $('#phHome').hidden = true; $('#phApp').hidden = true; document.body.classList.remove('ph-on'); goTab('tabFeed'); renderFeed(); setTimeout(snsAutoPost, 3000); return; }
    if (k === 'set') { openSnsSet(); return; }
    PH.app = k; PH.memo = null;
    if (k === 'cal') { PH.month = today().slice(0, 7); PH.day = today(); PH.noted = false; }
    $('#phHome').hidden = true; $('#phApp').hidden = false;
    phPaint();
    if (k === 'pet') { PH.petDex = false; PH.petCared = false; }
    if (k === 'calls' || k === 'sms') { PH.sms = null; PH.callTab = 'all'; }
    if (k === 'memo' && (store.memos || []).some(function (x) { return /^m/.test(x.id || ''); })) {      // 예전에 세가 비밀 메모 칸에 섞여 들어간 내 메모 옮기기
      saveChat(function (d) { var mv = (d.memos || []).filter(function (x) { return /^m/.test(x.id || ''); }); d.memos = (d.memos || []).filter(function (x) { return !/^m/.test(x.id || ''); }); d.my_memos = (d.my_memos || []).concat(mv); }, '내 메모 옮기기').then(phPaint).catch(function () {});
    }
    if (k === 'gos') { PH.post = null; PH.gosTab = 'all'; if (!(store.board || {}).gos_at || Date.now() - Date.parse(store.board.gos_at) > 6 * 36e5) gosGen(false); return; }
    if ((k === 'calls' || k === 'sms') && phStale(k, 6)) phGen2(k);
    var stale = { shop: 12, loc: 2, web: 6, vid: 8 }[k];         // 오래됐으면 열 때 한 번 새로 (앱 키 한 번 씀)
    if (stale && phStale(k, stale)) phGen(k);
  }
  function phBack() {
    if (PH.app === 'memo' && PH.memo) return phMemoSave(true);
    if (PH.app === 'gos' && PH.post) { PH.post = null; return phPaint(); }
    if (PH.app === 'sms' && PH.sms) { PH.sms = null; return phPaint(); }
    phHome();
  }
  function phPaint() {
    if (!PH.app || $('#phApp').hidden) return;
    var body = $('#phBody'), act = $('#phAct');
    $('#phTitle').textContent = PH_ICON[PH.app].name; act.textContent = ''; act.onclick = null; act.hidden = true;
    $('#phApp').dataset.app = PH.app;
    if (PH.app === 'memo') phMemo(body, act);
    if (PH.app === 'photo') phPhoto(body);
    if (PH.app === 'cal') phCal(body, act);
    if (PH.app === 'shop') phShop(body, act);
    if (PH.app === 'loc') phLoc(body, act);
    if (PH.app === 'web') phWeb(body, act);
    if (PH.app === 'vid') phVid(body, act);
    if (PH.app === 'gos') phGos(body, act);
    if (PH.app === 'pet') phPet(body, act);
    if (PH.app === 'calls') phCalls(body, act);
    if (PH.app === 'sms') phSms(body, act);
  }
  // ---- 메모 (나만 봄)
  function phMemo(body, act) {
    if (PH.memo) {
      var m = PH.memo === 'new' ? { text: '' } : (store.my_memos || []).filter(function (x) { return x.id === PH.memo; })[0] || { text: '' };
      $('#phBack').textContent = '‹ 메모';
      act.hidden = false; act.textContent = '완료'; act.onclick = function () { phMemoSave(false); };
      body.innerHTML = '<textarea id="phMemoIn" class="ph-memo-in" placeholder="메모">' + esc(m.text || '') + '</textarea>' +
        (PH.memo !== 'new' ? '<button class="ph-del" data-memodel="1">메모 삭제</button>' : '');
      setTimeout(function () { var t = $('#phMemoIn'); if (t && PH.memo === 'new') t.focus(); }, 50);
      return;
    }
    $('#phBack').textContent = '‹ 홈';
    act.hidden = false; act.innerHTML = '<svg viewBox="0 0 24 24"><path d="M14.5 4.5l5 5L9 20H4v-5z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>';
    act.onclick = function () { PH.memo = 'new'; phPaint(); };
    var ms = (store.my_memos || []).slice().sort(function (a, b) { return a.at < b.at ? 1 : -1; });
    body.innerHTML = '<div class="ph-hint">🔒 메모는 나만 봐요. ' + esc(aiName()) + iga(aiName()) + ' 못 봐요.</div>' + (ms.length ? '<div class="ph-list">' + ms.map(function (m) {
      var lines = String(m.text || '').split('\n'), t = lines[0] || '새로운 메모', rest = lines.slice(1).join(' ').trim();
      return '<button class="ph-row" data-memo="' + esc(m.id) + '"><b>' + esc(t.slice(0, 40)) + '</b><span>' + esc(shortDay(m.at)) + '  ' + esc(rest.slice(0, 50) || '추가 텍스트 없음') + '</span></button>';
    }).join('') + '</div>' : '<p class="empty" style="margin-top:30%">메모가 없어요<br>오른쪽 위 연필을 눌러 써 보세요</p>');
  }
  async function phMemoSave(back) {
    var t = $('#phMemoIn') ? $('#phMemoIn').value.replace(/\s+$/, '') : '', id = PH.memo;
    PH.memo = null; phPaint();
    var old = id !== 'new' && (store.my_memos || []).filter(function (x) { return x.id === id; })[0];
    if ((!t.trim() && id === 'new') || (old && old.text === t)) return;
    try {
      await saveChat(function (d) {
        d.my_memos = d.my_memos || [];
        if (id === 'new') d.my_memos.push({ id: uid('m'), text: t, at: stamp() });
        else if (!t.trim()) d.my_memos = d.my_memos.filter(function (x) { return x.id !== id; });
        else d.my_memos.forEach(function (x) { if (x.id === id) { x.text = t; x.at = stamp(); } });
      }, '메모');
      phPaint();
    } catch (e) { handleErr(e); }
  }
  // ---- 사진 (세가가 보낸 사진 일기)
  function phPhoto(body) {
    var ps = photoList();
    body.innerHTML = ps.length ? '<div class="ph-pgrid">' + ps.map(function (p) { return '<button class="ph-pic" data-pic2="' + esc(p.id) + '">' + sceneSVG(p.text, p.at, p.id) + '</button>'; }).join('') + '</div><p class="ph-cnt">사진 ' + ps.length + '장</p>'
      : '<p class="empty" style="margin-top:30%">아직 사진이 없어요<br>' + esc(aiName()) + iga(aiName()) + ' 사진을 보내면 여기 모여요</p>';
  }
  // ---- 캘린더 = 우리 기념일 앱 (D-day · 기념일 · 우리의 처음 · 그날 일기 · 세가 메모). 일정은 세가도 앎
  var COUPLE_DAYS = { '01-14': '다이어리데이', '02-14': '발렌타인데이', '03-14': '화이트데이', '04-14': '블랙데이', '05-14': '로즈데이', '06-14': '키스데이', '07-14': '실버데이',
    '08-14': '그린데이', '09-14': '포토데이', '10-14': '와인데이', '11-11': '빼빼로데이', '11-14': '무비데이', '12-14': '허그데이', '12-24': '크리스마스 이브', '12-25': '크리스마스' };
  function phSpecial(day) {        // [{label, kind}] 그날의 기념일
    var out = [], md = day.slice(5), s = String(cfg.anniv_start || '').trim(), n = dDday(day);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s) && day > s) {
      if (n % 100 === 0) out.push({ label: n + '일', kind: 'love' });
      if (s.slice(5) === md) out.push({ label: (+day.slice(0, 4) - +s.slice(0, 4)) + '주년', kind: 'love' });
    }
    if (mmdd(cfg.bday_user) === md) out.push({ label: userName() + ' 생일', kind: 'bday' });
    if (mmdd(cfg.bday_ai) === md) out.push({ label: aiName() + ' 생일', kind: 'bday' });
    if (COUPLE_DAYS[md] && !((store.phone || {}).couple_off)) out.push({ label: COUPLE_DAYS[md], kind: 'couple' });
    return out;
  }
  function phAddDays(day, k) { return new Date(Date.parse(day + 'T00:00:00Z') + k * 864e5).toISOString().slice(0, 10); }
  function phAnnivs(from, days) {   // from 부터 days 일 안의 기념일 [{date,label,kind}]
    var out = [];
    for (var i = 0; i <= days; i++) { var d = phAddDays(from, i); phSpecial(d).forEach(function (x) { out.push({ date: d, label: x.label, kind: x.kind }); }); }
    return out;
  }
  function phFirsts() {           // 앱 기록에서 찾은 '우리의 처음'
    var out = [], ch = store.chat || [], u = userName(), a = aiName();
    var first = function (arr, f) { var x = arr.filter(f).sort(function (p, q) { return p.at < q.at ? -1 : 1; })[0]; return x && x.at; };
    var add = function (at, t, e) { if (at) out.push({ date: String(at).slice(0, 10), title: t, e: e }); };
    add(first(ch, function (r) { return r.text || r.sticker; }), '처음 톡한 날', '💬');
    add(first(ch, function (r) { return r.call === 'start'; }), '처음 통화한 날', '📞');
    var lk = Object.keys(store.letters || {}).sort()[0]; add(lk ? lk + 'T00:00' : '', dJosa(a + '이(가) 처음 편지 쓴 날'), '✉️');
    var ph = photoList(); add(ph.length ? ph[ph.length - 1].at : '', '처음 사진 받은 날', '📷');
    add(first(ch, function (r) { return r.from === 'ai' && r.card && r.card.gift; }), '처음 선물 받은 날', '🎁');
    add(first(store.feed || [], function (p) { return p.by === 'mine'; }), '처음 SNS에 글 쓴 날', '🐦');
    ((store.phone || {}).moments || []).forEach(function (m) { out.push({ date: m.date, title: m.title, e: '💭', ai: true }); });
    return out.sort(function (p, q) { return p.date < q.date ? -1 : 1; });
  }
  function phDayDiary(dd) {       // 그날 있었던 일
    var ch = (store.chat || []).filter(function (r) { return String(r.at).slice(0, 10) === dd; });
    var me = ch.filter(function (r) { return r.from === 'me'; }).length, ai = ch.filter(function (r) { return r.from === 'ai'; }).length;
    var mood = (store.mood_log || {})[dd], lt = (store.letters || {})[dd], ps = photoList().filter(function (p) { return String(p.at).slice(0, 10) === dd; });
    var h = '';
    if (mood) h += '<div class="ph-dy"><i>' + esc(mood) + '</i><span>그날 ' + esc(aiName()) + ' 기분</span></div>';
    if (me || ai) h += '<div class="ph-dy"><i>💬</i><span>톡 ' + (me + ai) + '개 · 나 ' + me + ' · ' + esc(aiName()) + ' ' + ai + '</span></div>';
    if (lt && lt.body) h += '<div class="ph-dy let"><i>✉️</i><span><b>그날의 편지</b>' + esc(String(lt.body).replace(/\s+/g, ' ').slice(0, 90)) + '…</span></div>';
    if (ps.length) h += '<div class="ph-dy"><i>📷</i><div class="ph-dps">' + ps.slice(0, 4).map(function (p) { return '<button class="ph-pic" data-pic2="' + esc(p.id) + '">' + sceneSVG(p.text, p.at, p.id) + '</button>'; }).join('') + '</div></div>';
    return h;
  }
  function phCal(body, act) {
    act.hidden = false; act.textContent = '＋'; act.onclick = function () { phAddEvent(PH.day); };
    $('#phTitle').textContent = '우리';
    var t = today(), n = dDday(t), tab = PH.calTab || 'cal';
    var meAv = tlAvURL('mine'), h = '<div class="ph-dd"><div class="ph-dda"><i class="av" data-ai="1"></i><b>♥</b>' +
      (meAv ? '<i class="av" style="background-image:url(\'' + meAv + '\')"></i>' : '<i class="av me">' + esc(userName().slice(0, 1)) + '</i>') + '</div>' +
      (n && n > 0 ? '<div class="ph-ddn">D+' + n + '</div><div class="ph-dds">' + esc(dJosa(aiName() + '와(과) 함께한 지 ' + n + '일')) + ' · ' + esc(String(cfg.anniv_start).replace(/-/g, '.')) + '~</div>'
        : '<div class="ph-dds">카톡 앱 설정에서 사귄 날을 넣으면 D-day가 나와요</div>') + '</div>';
    h += '<div class="ph-seg">' + [['cal', '달력'], ['ann', '기념일'], ['first', '우리의 처음']].map(function (x) { return '<button data-ctab="' + x[0] + '" class="' + (tab === x[0] ? 'on' : '') + '">' + x[1] + '</button>'; }).join('') + '</div>';
    var evs = store.calendar || [];
    if (tab === 'cal') {
      var y = +PH.month.slice(0, 4), mo = +PH.month.slice(5, 7), first = new Date(Date.UTC(y, mo - 1, 1)).getUTCDay(), days = new Date(Date.UTC(y, mo, 0)).getUTCDate(), ml = store.mood_log || {};
      h += '<div class="ph-calhd"><button data-mon="-1">‹</button><b>' + y + '년 ' + mo + '월</b><button data-mon="1">›</button></div><div class="ph-cal">' +
        '일월화수목금토'.split('').map(function (w, i) { return '<span class="ph-wk' + (i === 0 ? ' sun' : '') + '">' + w + '</span>'; }).join('');
      for (var i = 0; i < first; i++) h += '<span></span>';
      for (var d = 1; d <= days; d++) {
        var ds = PH.month + '-' + ('0' + d).slice(-2), sp = phSpecial(ds), has = evs.some(function (e) { return e.date === ds; });
        h += '<button class="ph-d' + (ds === t ? ' today' : '') + (ds === PH.day ? ' sel' : '') + ((first + d - 1) % 7 === 0 ? ' sun' : '') + (sp.some(function (x) { return x.kind !== 'couple'; }) ? ' love' : '') + '" data-day="' + ds + '">' +
          '<span>' + d + '</span>' + (ml[ds] ? '<em>' + esc(ml[ds]) + '</em>' : (has || sp.length ? '<i class="' + (sp.length ? 'sp' : '') + '"></i>' : '')) + '</button>';
      }
      h += '</div>';
      var dd = PH.day, sps = phSpecial(dd), list = evs.filter(function (e) { return e.date === dd; });
      h += '<div class="ph-evs"><div class="ph-evh">' + (+dd.slice(5, 7)) + '월 ' + (+dd.slice(8)) + '일 ' + '일월화수목금토'[new Date(dd + 'T00:00:00Z').getUTCDay()] + '요일 <em>' + esc(phDday(dd)) + '</em>' +
        (dDday(dd) > 0 ? '<small>우리 ' + dDday(dd) + '일째</small>' : '') + '</div>' +
        sps.map(function (x) { return '<div class="ph-ev sp ' + x.kind + '"><i></i><span>' + (x.kind === 'bday' ? '🎂 ' : x.kind === 'love' ? '💕 ' : '🎀 ') + esc(x.label) + '</span></div>'; }).join('') +
        list.map(function (e) { return '<div class="ph-ev' + (e.by === 'ai' ? ' ai' : '') + '"><i></i><span>' + (e.by === 'ai' ? '<small>' + esc(aiName()) + '의 메모</small>' : '') + esc(e.title) + '</span><button data-evdel="' + esc(e.id) + '" aria-label="삭제">✕</button></div>'; }).join('') +
        phDayDiary(dd) + (sps.length || list.length || phDayDiary(dd) ? '' : '<p class="ph-none">아무 일 없던 날</p>') +
        '<button class="ph-addev" data-addev="1">＋ 이 날 일정 추가</button></div>';
    }
    if (tab === 'ann') {
      var up = phAnnivs(t, 400).filter(function (x) { return x.kind !== 'couple' || Date.parse(x.date) - Date.parse(t) < 120 * 864e5; });
      var mine = evs.filter(function (e) { return e.date >= t; }).map(function (e) { return { date: e.date, label: e.title, kind: e.by === 'ai' ? 'ai' : 'ev' }; });
      up = up.concat(mine).sort(function (p, q) { return p.date < q.date ? -1 : 1; }).slice(0, 14);
      h += '<div class="ph-anns">' + (up.length ? up.map(function (x, i) {
        return '<div class="ph-ann ' + x.kind + (i === 0 ? ' next' : '') + '"><div><b>' + esc(x.label) + '</b><span>' + esc(x.date.replace(/-/g, '. ')) + ' · ' + '일월화수목금토'[new Date(x.date + 'T00:00:00Z').getUTCDay()] + '요일</span></div><em>' + esc(phDday(x.date)) + '</em></div>';
      }).join('') : '<p class="ph-none">다가오는 기념일이 없어요</p>') + '</div>';
      var past = phAnnivs(phAddDays(t, -60), 59).filter(function (x) { return x.kind !== 'couple'; }).reverse().slice(0, 5);
      if (past.length) h += '<div class="ph-sub">지났어요</div><div class="ph-anns past">' + past.map(function (x) { return '<div class="ph-ann"><div><b>' + esc(x.label) + '</b><span>' + esc(x.date.replace(/-/g, '. ')) + '</span></div><em>' + esc(phDday(x.date)) + '</em></div>'; }).join('') + '</div>';
      h += '<label class="ph-tog"><span>🎀 커플 기념일도 보기 (키스데이, 빼빼로데이…)</span><input type="checkbox" data-couple="1"' + ((store.phone || {}).couple_off ? '' : ' checked') + '></label>';
    }
    if (tab === 'first') {
      var fs = phFirsts();
      h += '<div class="ph-firsts">' + (fs.length ? fs.map(function (f) {
        var k = dDday(f.date);
        return '<div class="ph-first' + (f.ai ? ' ai' : '') + '"><i>' + f.e + '</i><div><b>' + esc(f.title) + '</b><span>' + esc(f.date.replace(/-/g, '. ')) + (k > 0 ? ' · 우리 ' + k + '일째' : '') + (f.ai ? ' · ' + esc(aiName()) + '의 기억' : '') + '</span></div></div>';
      }).join('') : '<p class="ph-none">아직 기록이 없어요</p>') + '</div>' +
        '<button class="ph-addev" data-moments="1">' + (PH_BUSY.moments ? esc(aiName()) + iga(aiName()) + ' 떠올리는 중…' : '💭 ' + esc(aiName()) + iga(aiName()) + ' 기억하는 순간 불러오기') + '</button>';
    }
    body.innerHTML = h;
    $$('#phBody [data-ai]').forEach(paintAvatar);
    phSegaNote();
  }
  // 기념일이 2주 안에 다가오는데 세가 메모가 없으면, 세가가 직접 적어 둠 (앱 키 한 번)
  function phSegaNote() {
    if (PH_BUSY.calnote || PH.noted || !directKeys().length) return;
    var t = today(), evs = store.calendar || [], done = (store.phone || {}).calnote || {};
    var x = phAnnivs(t, 14).filter(function (a) { return a.kind !== 'couple' || ['02-14', '12-25', '12-24', '11-11', '03-14'].indexOf(a.date.slice(5)) >= 0; })
      .filter(function (a) { return !done[a.date] && !evs.some(function (e) { return e.by === 'ai' && e.date === a.date; }); })[0];
    if (!x) return;
    PH_BUSY.calnote = true; PH.noted = true;        // 캘린더 한 번 열 때 메모 하나까지
    var p = dJosa('지금은 ' + dDateLabel(t) + '.\n\n# 기억\n' + (((store.memory || {}).summary) || '(아직 없음)') + '\n\n# 최근 대화\n' + dHistory() + '\n\n# 할 일\n' +
      (+x.date.slice(5, 7)) + '월 ' + (+x.date.slice(8)) + '일(' + phDday(x.date) + ')은 ' + x.label + '이야. ' + userName() + '와(과) 같이 쓰는 캘린더의 그날 칸에 네가 직접 짧게 적어 둘 메모 한 줄을 써 줘. ' +
      '네 말투로, 그날 계획이나 ' + userName() + '에게 하는 한마디 (예: 비워 둬. 내가 정함). 25자 안쪽.\n- JSON 으로만: {"note":"..."}');
    geminiDirect(dSystem(), p, { max: 512, timeout: 40000, hedge: 10000, json: true }).then(function (res) {
      var j = dJSON(res.text), nt = String(j.note || '').trim().slice(0, 40);
      return saveChat(function (d) {
        d.phone = d.phone || {}; d.phone.calnote = d.phone.calnote || {}; d.phone.calnote[x.date] = 1;
        if (nt) d.calendar = (d.calendar || []).concat([{ id: uid('e'), date: x.date, title: nt, by: 'ai', at: stamp() }]);
      }, '세가 캘린더 메모').then(function () { if (nt) toast(aiName() + iga(aiName()) + ' 캘린더에 뭔가 적었어요 🖊️', 3000); phPaint(); });
    }).catch(function () {}).then(function () { PH_BUSY.calnote = false; });
  }
  async function phMoments() {
    if (PH_BUSY.moments) return;
    if (!directKeys().length) return toast('⚡ 설정에 앱 키를 넣어야 쓸 수 있어요', 3500);
    PH_BUSY.moments = true; phPaint();
    try {
      var p = '# 기억\n' + (((store.memory || {}).summary) || '(아직 없음)') + '\n\n# 최근 대화\n' + dHistory() + '\n\n# 할 일\n' + dJosa(
        '너와 ' + userName() + '의 관계에서 네가 특별하게 기억하는 "처음"이나 순간을 3~6개 골라 줘 (예: 처음 좋아한다고 말한 날, 처음 싸운 날, 처음 같이 본 것). ' +
        '기억·대화에 날짜가 있는 것만, 날짜는 YYYY-MM-DD. 지어내지 말고, 날짜를 모르면 빼. title 은 "처음 ~한 날"처럼 짧게.\n' +
        '- 사귄 날: ' + (cfg.anniv_start || '(모름)') + ', 오늘: ' + today() + '\n- JSON 으로만: {"moments":[{"date":"YYYY-MM-DD","title":"..."}]}');
      var res = await geminiDirect(dSystem(), p, { max: 1024, timeout: 45000, hedge: 10000, json: true }), j = dJSON(res.text);
      var ms = (j.moments || []).filter(function (m) { return m && /^\d{4}-\d{2}-\d{2}$/.test(m.date || '') && m.date <= today() && m.title; }).slice(0, 8).map(function (m) { return { date: m.date, title: String(m.title).slice(0, 40) }; });
      if (!ms.length) { toast(aiName() + iga(aiName()) + ' 날짜까지 기억나는 건 아직 없대요', 3000); return; }
      await saveChat(function (d) { d.phone = d.phone || {}; d.phone.moments = ms; }, '우리의 처음 (세가 기억)');
    } catch (e) { toast('⚡ ' + snsFailText(e), 4000); }
    finally { PH_BUSY.moments = false; phPaint(); }
  }
  async function phAddEvent(day) {
    var t = await ask({ title: (+day.slice(5, 7)) + '월 ' + (+day.slice(8)) + '일 일정', text: aiName() + '도 이 일정을 알게 돼요.', input: '', ok: '추가' });
    t = String(t || '').trim(); if (!t) return;
    try { await saveChat(function (d) { d.calendar = (d.calendar || []).concat([{ id: uid('e'), date: day, title: t.slice(0, 60), at: stamp() }]); }, '캘린더 일정'); phPaint(); toast('일정을 넣었어요 📅'); }
    catch (e) { handleErr(e); }
  }
  async function phClick(e) {
    var b;
    if ((b = e.target.closest('[data-memo]'))) { PH.memo = b.dataset.memo; return phPaint(); }
    if (e.target.closest('[data-memodel]')) {
      var id = PH.memo; if (!(await ask({ title: '메모 삭제', text: '이 메모를 지울까요?', ok: '삭제' }))) return;
      PH.memo = null; phPaint();
      try { await saveChat(function (d) { d.my_memos = (d.my_memos || []).filter(function (x) { return x.id !== id; }); }, '메모 삭제'); phPaint(); } catch (er) { handleErr(er); }
      return;
    }
    if ((b = e.target.closest('[data-pic2]'))) return showPhoto(b.dataset.pic2);
    if ((b = e.target.closest('[data-mon]'))) {
      var y = +PH.month.slice(0, 4), m = +PH.month.slice(5, 7) + (+b.dataset.mon); if (m < 1) { m = 12; y--; } if (m > 12) { m = 1; y++; }
      PH.month = y + '-' + ('0' + m).slice(-2); PH.day = PH.month === today().slice(0, 7) ? today() : PH.month + '-01'; return phPaint();
    }
    if ((b = e.target.closest('[data-day]'))) { PH.day = b.dataset.day; return phPaint(); }
    if (e.target.closest('[data-addev]')) return phAddEvent(PH.day);
    if ((b = e.target.closest('[data-ctab]'))) { PH.calTab = b.dataset.ctab; return phPaint(); }
    if (e.target.closest('[data-moments]')) return phMoments();
    if ((b = e.target.closest('[data-couple]'))) { var off = !b.checked; try { await saveChat(function (d) { d.phone = d.phone || {}; d.phone.couple_off = off; }, '커플 기념일 보기'); phPaint(); } catch (er) { handleErr(er); } return; }
    if ((b = e.target.closest('[data-order]'))) return phOrder(b.dataset.order);
    if ((b = e.target.closest('[data-sms]'))) { PH.sms = b.dataset.sms; phPaint(); $('#phBody').scrollTop = 0; return; }
    if ((b = e.target.closest('[data-ctab2]'))) { PH.callTab = b.dataset.ctab2; return phPaint(); }
    if ((b = e.target.closest('[data-callnote]'))) { var cl = (PH.callList || [])[+b.dataset.callnote]; if (cl && cl.kind === 'vm' && cl.note) { fxOpen('<div class="ph-od"><div class="ph-oem big">📼</div><b>' + esc(aiName()) + '의 음성 메시지</b><p class="ph-onote">' + esc(cl.note) + '</p></div><button class="btn" id="pdOk">닫기</button>'); $('#pdOk').onclick = fxClose; } else if (cl && cl.me) toast('카톡 앱에서 ' + aiName() + '한테 전화할 수 있어요 📞', 2500); return; }
    if ((b = e.target.closest('[data-petact]'))) return petDo(b.dataset.petact);
    if (e.target.closest('[data-petask]')) return petAskNames();
    if (e.target.closest('[data-petnew]')) {
      try { await saveChat(function (d) { var dx = d.pet && d.pet.dex || []; d.pet = { stage: 'egg', growth: 0, stats: { hunger: 80, clean: 80, mood: 80, energy: 80 }, tick_at: stamp(), born_at: stamp(), seen_at: stamp(), care: {}, log: [], dex: dx }; }, '우리 알 받기'); phPaint(); toast('알을 받았어요 🥚 따뜻하게 돌봐 주세요'); } catch (er) { handleErr(er); }
      return;
    }
    if ((b = e.target.closest('[data-petname]'))) {
      var nm = b.dataset.petname;
      if (!nm) { nm = await ask({ title: '이름 짓기', text: aiName() + '도 이 이름으로 불러요.', input: '', ok: '정하기' }); nm = String(nm || '').trim().slice(0, 12); if (!nm) return; }
      try { await saveChat(function (d) { if (d.pet) { d.pet.name = nm; d.pet.names = []; } }, '우리 아이 이름'); phPaint(); toast(nm + '! 좋은 이름이에요 💗'); } catch (er) { handleErr(er); }
      return;
    }
    if (e.target.closest('[data-petdone]')) {
      if (!(await ask({ title: '도감에 남기기', text: (store.pet.name || store.pet.species) + '을(를) 도감에 남기고 새 알을 받을까요?', ok: '남기기' }))) return;
      try { await saveChat(function (d) { var pt = d.pet; if (!pt) return; var dx = (pt.dex || []).concat([{ name: pt.name || '', species: pt.species, e: pt.e, kind: pt.kind, born: pt.hatch_at, grown: stamp() }]);
        d.pet = { stage: 'egg', growth: 0, stats: { hunger: 80, clean: 80, mood: 80, energy: 80 }, tick_at: stamp(), born_at: stamp(), seen_at: stamp(), care: {}, log: [], dex: dx }; }, '도감 · 새 알'); phPaint(); toast('새 알이 왔어요 🥚'); } catch (er) { handleErr(er); }
      return;
    }
    if ((b = e.target.closest('[data-gtab]'))) {
      if (b.dataset.gtab === 'hot' && !gosAdult()) {
        if (!(await ask({ title: '🔥 후끈 탭', text: '성인만 볼 수 있어요. 만 19세 이상인가요?\n(수위는 암시까지만이에요)', ok: '네, 성인이에요' }))) return;
        try { localStorage.setItem('gos_adult', '1'); } catch (er) {}
      }
      PH.gosTab = b.dataset.gtab; phPaint();
      var bd2 = store.board || {}, k2 = PH.gosTab === 'hot' ? 'gos_hot_at' : 'gos_at';
      if (!bd2[k2] || Date.now() - Date.parse(bd2[k2]) > 6 * 36e5) gosGen(PH.gosTab === 'hot');
      return;
    }
    if ((b = e.target.closest('[data-gpost]'))) { PH.post = b.dataset.gpost; phPaint(); $('#phBody').scrollTop = 0; return; }
    if (e.target.closest('[data-gscm]')) {
      var ct = ($('#gsIn').value || '').trim(); if (!ct) return;
      var gp = PH.post;
      try { await saveChat(function (d) { (((d.board || {}).posts) || []).forEach(function (x) { if (x.id === gp) x.comments = (x.comments || []).concat([{ nick: '나', text: ct.slice(0, 200), mine: true, at: stamp() }]); }); }, '썰판 내 댓글'); phPaint(); gosReplies(gp, ct); } catch (er) { handleErr(er); }
      return;
    }
    if (e.target.closest('[data-gwrite]')) {
      var hot2 = PH.gosTab === 'hot', wt = await ask({ title: hot2 ? '🔥 익명 글쓰기' : '익명 글쓰기', text: '첫 줄은 제목, 다음 줄부터 내용이에요. 사람들이 댓글을 달아요.', input: '', ok: '올리기' });
      wt = String(wt || '').trim(); if (!wt) return;
      var ln = wt.split('\n'), np = { id: uid('g'), title: ln[0].slice(0, 60), body: (ln.slice(1).join('\n').trim() || ln[0]).slice(0, 600), nick: 'ㅇㅇ', cat: '잡담', views: 1, likes: 0, at: stamp(), comments: [], mine: true };
      if (hot2) np.hot = true;
      try { await saveChat(function (d) { d.board = d.board || {}; d.board.posts = (d.board.posts || []).concat([np]).slice(-120); }, '썰판 내 글'); PH.post = np.id; phPaint(); gosReplies(np.id, ''); } catch (er) { handleErr(er); }
      return;
    }
    if (e.target.closest('[data-mine]')) {
      var mp = await ask({ title: '내 위치', text: aiName() + '와(과)의 거리를 정할 때 써요. 동네나 장소 이름으로 적어 주세요.', input: (((store.phone || {}).loc) || {}).mine || '집', ok: '저장' });
      mp = String(mp || '').trim(); if (!mp) return;
      try { await saveChat(function (d) { d.phone = d.phone || {}; d.phone.loc = Object.assign({}, d.phone.loc || {}, { mine: mp.slice(0, 30) }); }, '내 위치'); phPaint(); } catch (er) { handleErr(er); }
      return;
    }
    if (e.target.closest('[data-myvid]')) {
      var vt = await ask({ title: '내가 본 영상', text: '제목을 적으면 같이 쓰는 계정 시청 기록에 남고, ' + aiName() + '도 알아요.', input: '', ok: '남기기' });
      vt = String(vt || '').trim(); if (!vt) return;
      try { await saveChat(function (d) { d.phone = d.phone || {}; d.phone.vid = (d.phone.vid || []).concat([{ id: uid('v'), who: 'me', title: vt.slice(0, 90), channel: '', dur: '', progress: 100, emoji: '💗', col: VCOL[2], at: stamp() }]).slice(-100); }, '내가 본 영상'); phPaint(); } catch (er) { handleErr(er); }
      return;
    }
    if ((b = e.target.closest('[data-evdel]'))) {
      var eid = b.dataset.evdel;
      try { await saveChat(function (d) { d.calendar = (d.calendar || []).filter(function (x) { return x.id !== eid; }); }, '캘린더 일정 삭제'); phPaint(); } catch (er) { handleErr(er); }
    }
  }

  // ---- 2단계: 쇼핑 · 위치 · 브라우저 · 유튭 (세가 폰 기록, 앱 키로 만듦. 카톡 세가도 앎)
  function dPhoneDigest() {     // ai.py phone_digest 와 같음
    var ph = store.phone || {}, u = userName(), out = [], loc = ph.loc || {};
    if (loc.place) out.push('- 위치 공유: 지금 ' + loc.place + ' (' + (loc.area || '') + ', ' + (loc.status === 'moving' ? '이동 중' : '머무는 중') + ')');
    (ph.shop || []).slice(-3).forEach(function (o) { out.push('- 주문: ' + o.item + ' (' + o.status + ')' + (o.note ? ' — ' + String(o.note).slice(0, 40) : '')); });
    var w = (ph.web || []).slice(-4).map(function (x) { return x.q; }).filter(Boolean); if (w.length) out.push('- 최근 검색: ' + w.join(' / '));
    (ph.vid || []).slice(-3).forEach(function (v) { out.push("- 같이 쓰는 영상 계정: " + (v.who === 'me' ? u : '네') + "가 본 '" + String(v.title || '').slice(0, 40) + "'"); });
    if (store.pet) {
      var pst = petNow(store.pet), pp = store.pet, lowW = [['hunger', '배고파함'], ['clean', '꼬질꼬질함'], ['mood', '심심해함'], ['energy', '졸려함']].filter(function (x) { return pst[x[0]] < 30; }).map(function (x) { return x[1]; });
      var ll = (pp.log || []).slice(-1)[0];
      out.push('- 둘이 같이 키우는 ' + ({ egg: '알', baby: '아기', adult: '다 큰 아이' }[pp.stage] || '알') + ': ' + (pp.name || (pp.stage === 'egg' ? '아직 알' : '이름 없음')) + (pp.species ? ' (' + pp.species + ')' : '') +
        ' · 배부름 ' + pst.hunger + ' 깨끗함 ' + pst.clean + ' 기분 ' + pst.mood + ' 기운 ' + pst.energy + (lowW.length ? ' · 지금 ' + lowW.join(', ') : '') + (ll ? ' · 마지막 돌봄: ' + (ll.who === 'me' ? u + '이(가)' : '네가') + ' ' + PET_WORD[ll.act].slice(0, -2) : '') +
        (function () { var kw = { feed: '밥', wash: '씻기', play: '놀기', sleep: '재우기' }, td = (pp.log || []).filter(function (l) { return String(l.at).slice(0, 10) === today() && l.who === 'ai'; }).map(function (l) { return kw[l.act]; });
          return td.length ? ' · 오늘 네가 이미 한 돌봄: ' + td.join(', ') : ''; })());
    }
    var bt = (((store.board || {}).posts) || []).filter(function (p) { return !p.mine && !p.hot; }).slice(-2).map(function (p) { return "'" + String(p.title).slice(0, 30) + "'"; });
    if (bt.length) out.push('- 익명 게시판(썰판)에 너희 얘기 글이 돌아: ' + bt.join(', '));
    var frs = frList(); if (frs.length) out.push('- 아는 커플(SNS 친구): ' + frs.map(function (f) { return f.name; }).join(', ') + ' — 얘기 나오면 설정대로. 넌 걔네한테 딱히 친절하지 않아');
    return out.length ? dJosa('# 네 폰 기록 (' + u + '도 네 폰을 들여다볼 수 있어. 물어보면 아는 척하고, 가끔 먼저 얘기해도 돼)\n' + out.join('\n') + '\n\n') : '';
  }
  var PH_BUSY = {}, SHOP_STEPS = ['결제완료', '상품준비', '배송중', '배송완료'];
  var VCOL = ['#ff9a9e,#fecfef', '#a1c4fd,#c2e9fb', '#fbc2eb,#a6c1ee', '#fddb92,#d1fdff', '#84fab0,#8fd3f4', '#cfd9df,#e2ebf0', '#f6d365,#fda085', '#2b3440,#596577'];
  function phAgo(at) { return tlAgo(at); }
  async function phGen(kind) {
    if (PH_BUSY[kind]) return;
    if (!directKeys().length) return toast('⚡ 설정에 앱 키를 넣어야 쓸 수 있어요', 3500);
    PH_BUSY[kind] = true; phPaint(); phBadge();
    try {
      var u = userName(), ph = store.phone || {}, day = today(), hm2 = stamp().slice(11, 16);
      var head = dJosa('지금은 ' + dDateLabel(day) + ' ' + hm2 + dTodayNote(day) + '.\n\n') + '# 기억\n' + (((store.memory || {}).summary) || '(아직 없음)') + '\n\n# 최근 대화\n' + dHistory() + '\n\n# 할 일\n';
      var task = '', p;
      if (kind === 'shop') task = '지금 네 온라인 쇼핑 주문 내역에 새로 생긴 주문 1~3개를 정해 줘. 네 성격·일·취미·요즘 일상·네 세계관에 맞는, 진짜 살 법한 물건으로.\n' +
        '- 이미 있는 주문: ' + ((ph.shop || []).slice(-12).map(function (o) { return o.item; }).join(', ') || '(없음)') + ' — 겹치지 않게.\n' +
        '- 세 번에 한 번쯤은 ' + u + '에게 줄 선물로 보이는 것도 (티 나지 않게, note 에 살짝 힌트).\n' +
        '- price 는 원화 정수, emoji 는 물건 이모지 1개, status 는 결제완료/상품준비/배송중/배송완료 중 하나, note 는 네가 주문할 때 든 생각 한 줄(혼잣말).\n' +
        '- JSON 으로만: {"orders":[{"item":"...","option":"...","price":0,"emoji":"📦","status":"결제완료","note":"..."}]}';
      if (kind === 'loc') task = u + '와(과) 쓰는 커플 위치 공유 앱에 지금 네 위치가 어떻게 보일지 정해 줘. 지금 시각, 네 일과 생활 패턴, 최근 대화에서 말한 일정과 어긋나지 않게.\n' +
        '- 직전 위치: ' + (ph.loc && ph.loc.place ? ph.loc.place + ' (' + (ph.loc.area || '') + ')' : '(없음)') + ', ' + u + '의 위치: ' + ((ph.loc || {}).mine || '집') + '\n' +
        '- place 는 구체적인 장소 이름, area 는 동네, status 는 stay 또는 moving, battery 1~100, km 은 ' + u + '와(과)의 거리, history 는 오늘 들른 곳 2~4개(time 은 HH:MM, 시간순, 지금 장소 포함), memo 는 지금 네 한마디(상태 메시지처럼 짧게).\n' +
        '- JSON 으로만: {"place":"...","area":"...","status":"stay","battery":80,"km":3.2,"memo":"...","history":[{"time":"09:10","place":"..."}]}';
      if (kind === 'web') task = '네 계정이 로그인된 브라우저 검색 기록에 최근 몇 시간 사이 새로 생긴 것을 4~6개 만들어 줘. 네 일·취미·고민·최근 대화·일정에 맞게, 진짜 사람 검색어처럼 짧고 날것으로(띄어쓰기 생략, 오타 가끔).\n' +
        '- 이전 검색어: ' + ((ph.web || []).slice(-15).map(function (w) { return w.q; }).join(' / ') || '(없음)') + ' — 겹치지 않게.\n' +
        '- ' + u + ' 관련 검색(선물, 데이트, ' + u + '이(가) 말한 것)도 한두 개. 남이 보면 살짝 민망한 것도 가끔.\n' +
        '- type 이 visit 이면 그 검색 후 들어간 페이지 title 과 site(도메인).\n' +
        '- JSON 으로만: {"items":[{"type":"search","query":"...","title":"","site":""}]}';
      if (kind === 'vid') task = u + '와(과) 같이 쓰는 동영상 앱 계정에 네가 최근 본 영상 2~4개를 만들어 줘. 네 취미·일·기분·최근 대화에 어울리게, 있을 법한 제목과 채널 이름으로.\n' +
        '- 최근 시청 기록: ' + ((ph.vid || []).slice(-10).map(function (v) { return (v.who === 'me' ? u : '너') + ': ' + v.title; }).join(' / ') || '(없음)') + '\n' +
        '- ' + u + '이(가) 본 걸 따라 본 것, ' + u + '이(가) 좋아할 것 같아서 본 것도 가끔.\n' +
        '- duration 은 "12:34" 형식, progress 는 본 비율(0~100), emoji 는 썸네일 이모지 1개.\n' +
        '- JSON 으로만: {"videos":[{"title":"...","channel":"...","duration":"10:00","progress":80,"emoji":"🎬"}]}';
      p = head + dJosa(task);
      var res = await geminiDirect(dSystem(), p, { max: 2048, timeout: 45000, hedge: 10000, json: true }), j = dJSON(res.text), now = Date.now();
      var mut = null;
      if (kind === 'shop') {
        var os = (j.orders || []).filter(function (o) { return o && o.item; }).slice(0, 3).map(function (o, i) {
          return { id: uid('o'), item: String(o.item).slice(0, 60), option: String(o.option || '').slice(0, 40), price: Math.max(0, o.price | 0), emoji: String(o.emoji || '📦').slice(0, 4),
            status: SHOP_STEPS.indexOf(o.status) >= 0 ? o.status : '결제완료', note: String(o.note || '').slice(0, 80), at: stamp(new Date(now - i * 36e5 * (1 + Math.random() * 10))) };
        });
        if (!os.length) throw new Error('주문이 안 왔어요');
        mut = function (ph2) { ph2.shop = (ph2.shop || []).map(function (o) { var k = SHOP_STEPS.indexOf(o.status); if (k < 3 && now - Date.parse(o.at) > 6 * 36e5) o.status = SHOP_STEPS[k + 1]; return o; }).concat(os.reverse()).slice(-60); };
      }
      if (kind === 'loc') {
        if (!j.place) throw new Error('위치가 안 왔어요');
        var lc = { place: String(j.place).slice(0, 40), area: String(j.area || '').slice(0, 30), status: j.status === 'moving' ? 'moving' : 'stay', battery: Math.min(100, Math.max(1, j.battery | 0 || 60)),
          km: Math.max(0, +j.km || 0), memo: String(j.memo || '').slice(0, 40), at: stamp(), history: (j.history || []).slice(0, 5).map(function (x) { return { time: String(x.time || '').slice(0, 5), place: String(x.place || '').slice(0, 40) }; }) };
        mut = function (ph2) { lc.mine = (ph2.loc || {}).mine || ''; ph2.loc = lc; };
      }
      if (kind === 'web') {
        var it = (j.items || []).filter(function (x) { return x && x.query; }).slice(0, 6), n = it.length;
        if (!n) throw new Error('검색 기록이 안 왔어요');
        var ws = it.map(function (x, i) { return { id: uid('w'), kind: x.type === 'visit' ? 'visit' : 'search', q: String(x.query).slice(0, 80), title: String(x.title || '').slice(0, 80), site: String(x.site || '').slice(0, 40), at: stamp(new Date(now - (n - 1 - i) * (8 + Math.random() * 30) * 6e4)) }; });
        mut = function (ph2) { ph2.web = (ph2.web || []).concat(ws).slice(-80); };
      }
      if (kind === 'vid') {
        var vs = (j.videos || []).filter(function (v) { return v && v.title; }).slice(0, 4), m = vs.length;
        if (!m) throw new Error('영상이 안 왔어요');
        vs = vs.map(function (v, i) { return { id: uid('v'), who: 'ai', title: String(v.title).slice(0, 90), channel: String(v.channel || '').slice(0, 40), dur: /^\d{1,2}:\d{2}(:\d{2})?$/.test(v.duration || '') ? v.duration : (3 + Math.floor(Math.random() * 20)) + ':' + ('0' + Math.floor(Math.random() * 60)).slice(-2),
          progress: Math.min(100, Math.max(3, v.progress | 0 || 60)), emoji: String(v.emoji || '🎬').slice(0, 4), col: VCOL[Math.floor(Math.random() * VCOL.length)], at: stamp(new Date(now - (m - 1 - i) * (20 + Math.random() * 60) * 6e4)) }; });
        mut = function (ph2) { ph2.vid = (ph2.vid || []).concat(vs).slice(-100); };
      }
      await saveChat(function (d) { d.phone = d.phone || {}; mut(d.phone); d.phone[kind + '_at'] = stamp(); }, '세가 폰 · ' + kind);
      if (PH.app !== kind) toast(PH_ICON[kind].name + ' 새 기록이 왔어요 ✨', 2500);       // 다른 데 가 있어도 끝까지 함
    } catch (e) { toast('⚡ ' + snsFailText(e), 4000); }
    finally { PH_BUSY[kind] = false; phPaint(); phBadge(); }
  }
  function phBadge() { $$('#phHome [data-ph]').forEach(function (b) { b.classList.toggle('busy', !!PH_BUSY[b.dataset.ph]); }); }
  function phStale(kind, hours) { var at = (store.phone || {})[kind + '_at']; return !at || Date.now() - Date.parse(at) > hours * 36e5; }
  function phRefreshBtn(act, kind) {
    act.hidden = false; var gen = kind === 'calls' || kind === 'sms' ? phGen2 : phGen; act.innerHTML = PH_BUSY[kind] ? '<span class="ph-spin"></span>' : '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    act.onclick = function () { gen(kind); };
  }
  function phBusyLine(kind, txt) { return PH_BUSY[kind] ? '<p class="ph-busy">' + esc(aiName()) + iga(aiName()) + ' ' + txt + '…</p>' : ''; }
  function won(n) { return '₩' + Number(n || 0).toLocaleString('ko-KR'); }
  function phShop(body, act) {
    phRefreshBtn(act, 'shop');
    var os = ((store.phone || {}).shop || []).slice().reverse();
    body.innerHTML = phBusyLine('shop', '쇼핑하는 중') + '<div class="ph-hint">🛍️ ' + esc(aiName()) + '의 주문 내역</div>' + (os.length ? '<div class="ph-list">' + os.map(function (o) {
      var k = SHOP_STEPS.indexOf(o.status);
      return '<button class="ph-row ph-order" data-order="' + esc(o.id) + '"><span class="ph-oem">' + esc(o.emoji) + '</span><div><b>' + esc(o.item) + '</b><span>' + esc((o.option ? o.option + ' · ' : '') + won(o.price)) + '</span>' +
        '<div class="ph-steps">' + SHOP_STEPS.map(function (x, i) { return '<i class="' + (i <= k ? 'on' : '') + '"></i>'; }).join('') + '<em>' + esc(o.status) + '</em></div></div></button>';
    }).join('') + '</div>' : (PH_BUSY.shop ? '' : '<p class="empty" style="margin-top:30%">주문 내역이 없어요<br>오른쪽 위 ↻ 를 눌러 보세요</p>'));
  }
  function phOrder(id) {
    var o = (((store.phone || {}).shop) || []).filter(function (x) { return x.id === id; })[0]; if (!o) return;
    fxOpen('<div class="ph-od"><div class="ph-oem big">' + esc(o.emoji) + '</div><b>' + esc(o.item) + '</b><span>' + esc(o.option || '') + '</span><p class="ph-price">' + won(o.price) + '</p>' +
      '<div class="ph-steps wide">' + SHOP_STEPS.map(function (x, i) { return '<i class="' + (i <= SHOP_STEPS.indexOf(o.status) ? 'on' : '') + '"></i>'; }).join('') + '</div><p class="ph-st">' + esc(o.status) + ' · ' + esc(shortDay(o.at)) + ' 주문</p>' +
      (o.note ? '<p class="ph-onote">🗒️ ' + esc(o.note) + '</p>' : '') + '</div><button class="btn" id="pdOk">닫기</button>');
    $('#pdOk').onclick = fxClose; $('#modal').onclick = function (e) { if (e.target === $('#modal')) fxClose(); };
  }
  function phLoc(body, act) {
    phRefreshBtn(act, 'loc');
    var l = (store.phone || {}).loc || {}, R = seeded(l.place || 'x');
    var sx = 25 + Math.floor(R() * 50), sy = 25 + Math.floor(R() * 40), mx = 20 + Math.floor(R() * 60), my = 30 + Math.floor(R() * 45);
    body.innerHTML = phBusyLine('loc', '위치 확인하는 중') + '<div class="ph-map"><svg viewBox="0 0 100 100" preserveAspectRatio="none"><path d="M0 30h100M0 62h100M28 0v100M71 0v100M0 88 100 12" stroke="#fff" stroke-width="2.4"/><path d="M0 46h100M48 0v100" stroke="#fff" stroke-width="1.2" opacity=".7"/></svg>' +
      (l.place ? '<div class="ph-pin ai" style="left:' + sx + '%;top:' + sy + '%"><i class="av" data-ai="1"></i></div>' : '') + '<div class="ph-pin me" style="left:' + mx + '%;top:' + my + '%"><i>' + esc(userName().slice(0, 1)) + '</i></div></div>' +
      (l.place ? '<div class="ph-locc"><div class="ph-loch"><b>' + esc(aiName()) + '</b><span class="' + l.status + '">' + (l.status === 'moving' ? '이동 중' : '머무는 중') + '</span><em>🔋 ' + l.battery + '%</em></div>' +
        '<p class="ph-place">📍 ' + esc(l.place) + '</p><p class="ph-area">' + esc(l.area || '') + ' · 나와 ' + (Math.round(l.km * 10) / 10) + 'km · ' + esc(phAgo(l.at)) + ' 업데이트</p>' + (l.memo ? '<p class="ph-lmemo">"' + esc(l.memo) + '"</p>' : '') +
        (l.history && l.history.length ? '<div class="ph-hist"><b>오늘 다녀간 곳</b>' + l.history.map(function (x) { return '<div><em>' + esc(x.time) + '</em><span>' + esc(x.place) + '</span></div>'; }).join('') + '</div>' : '') + '</div>'
        : (PH_BUSY.loc ? '' : '<p class="empty" style="margin-top:8%">아직 위치가 없어요<br>오른쪽 위 ↻ 를 눌러 보세요</p>')) +
      '<button class="ph-addev" data-mine="1">📍 내 위치: ' + esc(l.mine || '집') + ' (바꾸기)</button>';
    $$('#phBody [data-ai]').forEach(paintAvatar);
  }
  function phWeb(body, act) {
    phRefreshBtn(act, 'web');
    var ws = ((store.phone || {}).web || []).slice().reverse(), last = '';
    var h = phBusyLine('web', '검색하는 중') + '<div class="ph-urlbar">🔒 ' + esc(aiName()) + '의 방문 기록</div>';
    if (!ws.length && !PH_BUSY.web) h += '<p class="empty" style="margin-top:30%">기록이 없어요<br>오른쪽 위 ↻ 를 눌러 보세요</p>';
    ws.forEach(function (w) {
      var d = shortDay(w.at); if (d !== last) { h += '<div class="ph-wday">' + (w.at.slice(0, 10) === today() ? '오늘' : esc(d)) + '</div>'; last = d; }
      h += w.kind === 'visit' ? '<div class="ph-w2"><i>🌐</i><div><b>' + esc(w.title || w.q) + '</b><span>' + esc(w.site) + '</span></div><em>' + esc(hm(w.at)) + '</em></div>'
        : '<div class="ph-w2"><i>🔍</i><div><b>' + esc(w.q) + '</b><span>검색</span></div><em>' + esc(hm(w.at)) + '</em></div>';
    });
    body.innerHTML = h;
  }
  function phVid(body, act) {
    phRefreshBtn(act, 'vid');
    var vs = ((store.phone || {}).vid || []).slice().reverse();
    body.innerHTML = phBusyLine('vid', '영상 보는 중') + '<div class="ph-hint">▶️ ' + esc(dJosa(aiName() + '와(과) 같이 쓰는 계정 · 시청 기록')) + '</div>' +
      '<button class="ph-addev" data-myvid="1">＋ 내가 본 영상 남기기</button>' + (vs.length ? vs.map(function (v) {
        return '<div class="ph-v"><div class="ph-th" style="background:linear-gradient(135deg,' + v.col + ')"><span>' + esc(v.emoji) + '</span><em>' + esc(v.dur) + '</em><i style="width:' + v.progress + '%"></i></div>' +
          '<div class="ph-vi"><b>' + esc(v.title) + '</b><span>' + esc(v.channel) + ' · ' + esc(phAgo(v.at)) + '</span><small class="' + (v.who === 'me' ? 'me' : '') + '">' + (v.who === 'me' ? '💗 내가 봄' : esc(aiName()) + iga(aiName()) + ' 봄') + '</small></div></div>';
      }).join('') : (PH_BUSY.vid ? '' : '<p class="empty" style="margin-top:20%">시청 기록이 없어요<br>오른쪽 위 ↻ 를 눌러 보세요</p>'));
  }

  // ---- 썰판: 둘에 대한 익명 가십 게시판 (🔥 후끈 탭은 성인 확인 후, 수위는 암시까지만). 앱 키로만
  var GOS_CATS = ['목격담', '썰', '질문', '분석', '잡담'];
  function gosAdult() { try { return localStorage.getItem('gos_adult') === '1'; } catch (e) { return false; } }
  function gosRules(hot) {
    var u = userName(), a = aiName();
    return dJosa('- 게시판 이름은 "썰판". 너(' + a + ')와 ' + u + '에 대해, 둘레 사람들(일터 사람, 동네 사람, 공계 팬, 아는 사람 등)이 익명으로 떠드는 곳이야. 네 세계관(시대·장소·직업 세계)에 맞게.\n' +
      '- 사람들은 둘 사이를 확실히는 몰라. 목격담·추측·소문으로 떠들어. ' + u + '의 이름은 모르고 "그 여자", "그분" 정도로. 너 자신은 글을 쓰지 않아.\n' +
      '- 글마다 말투·입장을 다르게 (흥분, 냉소, 팩트 체크, 질투, 응원). 댓글끼리 티격태격도.\n' +
      (hot ? '- 🔥 후끈 탭: 연애·스킨십 소문, 둘이 같이 있던 목격담, 플러팅 분위기, 자국·같은 차에서 내림 같은 암시. 수위는 암시까지만. 성행위나 신체를 직접 묘사하지 말고, 아슬아슬할 때 "여기까지만 함 ㅋ"처럼 끊어. 성인들끼리의 일로.\n'
        : '- 일반 탭: 귀엽고 웃긴 목격담, 둘이 사귀는지 추리, 일하는 모습, 데이트 목격 같은 것.\n') +
      '- 심한 욕·혐오·외모 비하·사생활 폭로(주소 등)는 빼.\n');
  }
  function gosFix(q) {
    return { id: uid('g'), title: String(q.title || '').slice(0, 60), body: String(q.body || '').slice(0, 600), nick: String(q.nick || 'ㅇㅇ').slice(0, 20), cat: GOS_CATS.indexOf(q.cat) >= 0 ? q.cat : '썰',
      views: Math.max(0, q.views | 0 || Math.floor(50 + Math.random() * 3000)), likes: Math.max(0, q.likes | 0 || Math.floor(Math.random() * 120)), at: stamp(),
      comments: (q.comments || []).filter(function (c) { return c && c.text; }).slice(0, 6).map(function (c) { return { nick: String(c.nick || 'ㅇㅇ').slice(0, 20), text: String(c.text).slice(0, 200) }; }) };
  }
  async function gosGen(hot) {
    var key = hot ? 'gos_hot' : 'gos';
    if (PH_BUSY[key]) return;
    if (!directKeys().length) return toast('⚡ 설정에 앱 키를 넣어야 쓸 수 있어요', 3500);
    PH_BUSY[key] = true; phPaint(); phBadge();
    try {
      var bd = store.board || {}, prev = (bd.posts || []).filter(function (p) { return !!p.hot === !!hot; }).slice(-12).map(function (p) { return p.title; }).join(' / ') || '(없음)';
      var p = dJosa('지금은 ' + dDateLabel(today()) + ' ' + stamp().slice(11, 16) + dTodayNote(today()) + '.\n\n') + '# 기억\n' + (((store.memory || {}).summary) || '(아직 없음)') + '\n\n# 최근 대화\n' + dHistory() + '\n\n' +
        '# 요즘 SNS\n' + dFeedDigest(6) + '\n\n' + dPhoneDigest() + '# 할 일\n익명 게시판 썰판에 새로 올라온 글 4~5개를 만들어 줘.\n' + gosRules(hot) +
        '- 이미 있는 글 제목: ' + prev + ' — 겹치지 않게. 최근 대화·SNS·폰 기록(위치, 쇼핑 등)에서 소재를 따와도 좋아.\n' +
        '- cat 은 목격담/썰/질문/분석/잡담 중 하나, body 는 2~5문장의 게시판 말투, comments 는 2~4개.\n' +
        '- JSON 으로만: {"posts":[{"cat":"목격담","title":"...","body":"...","nick":"...","views":0,"likes":0,"comments":[{"nick":"...","text":"..."}]}]}';
      var res = await geminiDirect(dSystem(), p, { max: 4096, timeout: 50000, hedge: 12000, json: true }), j = dJSON(res.text);
      var ps = (j.posts || []).filter(function (q) { return q && q.title && q.body; }).slice(0, 5).map(function (q) { var x = gosFix(q); if (hot) x.hot = true; return x; });
      if (!ps.length) throw new Error('글이 안 왔어요');
      await saveChat(function (d) { d.board = d.board || {}; d.board.posts = (d.board.posts || []).concat(ps.reverse()).slice(-120); d.board[key + '_at'] = stamp(); }, '썰판');
      if (PH.app !== 'gos') toast('썰판에 새 글이 올라왔어요 🔥', 2500);
    } catch (e) { toast('⚡ ' + snsFailText(e), 4000); }
    finally { PH_BUSY[key] = false; phPaint(); phBadge(); }
  }
  async function gosReplies(pid, mineText) {      // 내 글·내 댓글에 사람들이 반응
    if (PH_BUSY.gos_re || !directKeys().length) return;
    var post = ((store.board || {}).posts || []).filter(function (x) { return x.id === pid; })[0]; if (!post) return;
    PH_BUSY.gos_re = pid; phPaint();
    try {
      var p = '# 기억\n' + (((store.memory || {}).summary) || '(아직 없음)') + '\n\n# 할 일\n' + gosRules(post.hot) +
        '익명 게시판 썰판의 이 글에 새 댓글 2~4개를 달아 줘.\n[글] (' + post.cat + ') ' + post.title + '\n' + post.body + '\n[지금까지 댓글]\n' +
        ((post.comments || []).map(function (c) { return c.nick + ': ' + c.text; }).join('\n') || '(없음)') + '\n' +
        (mineText ? '- 방금 글쓴이/누군가가 "' + mineText + '"라고 썼어. 거기에 반응하는 댓글도 섞어.\n' : '') +
        '- JSON 으로만: {"comments":[{"nick":"...","text":"..."}]}';
      var res = await geminiDirect(dSystem(), p, { max: 1536, timeout: 45000, hedge: 12000, json: true }), j = dJSON(res.text);
      var cs = (j.comments || []).filter(function (c) { return c && c.text; }).slice(0, 4).map(function (c) { return { nick: String(c.nick || 'ㅇㅇ').slice(0, 20), text: String(c.text).slice(0, 200), at: stamp() }; });
      if (cs.length) await saveChat(function (d) { (((d.board || {}).posts) || []).forEach(function (x) { if (x.id === pid) { x.comments = (x.comments || []).concat(cs); x.views = (x.views || 0) + 30 + Math.floor(Math.random() * 300); } }); }, '썰판 댓글');
    } catch (e) { toast('⚡ ' + snsFailText(e), 4000); }
    finally { PH_BUSY.gos_re = null; phPaint(); }
  }
  function phGos(body, act) {
    var hot = PH.gosTab === 'hot', key = hot ? 'gos_hot' : 'gos';
    act.hidden = false; act.innerHTML = PH_BUSY[key] ? '<span class="ph-spin"></span>' : '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    act.onclick = function () { gosGen(hot); };
    var all = ((store.board || {}).posts || []);
    if (PH.post) {
      var p = all.filter(function (x) { return x.id === PH.post; })[0];
      if (!p) { PH.post = null; return phGos(body, act); }
      $('#phBack').textContent = '‹ 목록';
      body.innerHTML = '<div class="gs-art"><div class="gs-cat">' + esc(p.cat) + (p.hot ? ' · 🔥' : '') + '</div><h3>' + esc(p.title) + '</h3><div class="gs-meta">' + esc(p.mine ? '나 (익명)' : p.nick) + ' · ' + esc(tlAgo(p.at)) + ' · 조회 ' + shortNum(p.views) + '</div>' +
        '<p class="gs-body">' + esc(p.body).replace(/\n/g, '<br>') + '</p><div class="gs-likes">👍 ' + p.likes + '</div></div>' +
        '<div class="gs-cms"><b>댓글 ' + (p.comments || []).length + '</b>' + (p.comments || []).map(function (c) { return '<div class="gs-c' + (c.mine ? ' mine' : '') + '"><em>' + esc(c.mine ? '나' : c.nick) + '</em><span>' + esc(c.text) + '</span></div>'; }).join('') +
        (PH_BUSY.gos_re === p.id ? '<p class="ph-busy">댓글 달리는 중…</p>' : '') + '</div>' +
        '<div class="gs-write"><input id="gsIn" placeholder="익명으로 댓글 달기" autocomplete="off"><button data-gscm="1">등록</button></div>';
      return;
    }
    $('#phBack').textContent = '‹ 홈';
    var list = all.filter(function (x) { return !!x.hot === hot; }).slice().reverse();
    body.innerHTML = '<div class="gs-tabs"><button data-gtab="all" class="' + (hot ? '' : 'on') + '">💬 전체</button><button data-gtab="hot" class="' + (hot ? 'on' : '') + '">🔥 후끈</button></div>' +
      (PH_BUSY[key] ? '<p class="ph-busy">사람들이 떠드는 중…</p>' : '') +
      (list.length ? list.map(function (p) {
        return '<button class="gs-row" data-gpost="' + esc(p.id) + '"><div><span class="gs-cat">' + esc(p.cat) + '</span><b>' + esc(p.title) + '</b>' + ((p.comments || []).length ? '<em>[' + p.comments.length + ']</em>' : '') +
          '</div><small>' + esc(p.mine ? '나 (익명)' : p.nick) + ' · ' + esc(tlAgo(p.at)) + ' · 조회 ' + shortNum(p.views) + ' · 👍 ' + p.likes + '</small></button>';
      }).join('') : (PH_BUSY[key] ? '' : '<p class="empty" style="margin-top:25%">아직 글이 없어요<br>오른쪽 위 ↻ 를 눌러 보세요</p>')) +
      '<button class="gs-fab" data-gwrite="1">✏️ 글쓰기</button>';
  }

  // ---- 🥚 우리 알: 둘이 같이 키우는 아이 (돌보기는 공짜, 옹알이·이름 후보만 앱 키). ai.py 의 PET_ 와 같은 규칙
  var PET_DECAY = { hunger: 4, clean: 3, mood: 3, energy: 2 }, PET_EFFECT = { feed: ['hunger', 35], wash: ['clean', 40], play: ['mood', 30], sleep: ['energy', 50] };
  var PET_WORD = { feed: '밥 줬어요 🍓', wash: '씻겼어요 🛁', play: '놀아 줬어요 🧸', sleep: '재웠어요 💤' }, PET_HATCH = 24, PET_ADULT = 150;
  var PET_KIND = { night: ['밤부엉이', '🦉'], feed: ['딸기 냥이', '🐱'], wash: ['구름 오리', '🐥'], play: ['솜뭉치 토끼', '🐰'], sleep: ['꿀잠 곰', '🐻'] };
  function petNow(pet, at) {
    var st = Object.assign({}, pet.stats || {}), h = Math.max(0, (Date.parse(at || stamp()) - Date.parse(pet.tick_at || stamp())) / 36e5);
    Object.keys(PET_DECAY).forEach(function (k) { st[k] = Math.max(0, Math.round((st[k] == null ? 70 : st[k]) - PET_DECAY[k] * h)); });
    return st;
  }
  function petDone(pet, act, who, day) { return (pet.log || []).some(function (l) { return l.who === who && l.act === act && String(l.at).slice(0, 10) === day; }); }
  function petDedupe(log) { var seen = {}; return (log || []).filter(function (l) { var k = String(l.at).slice(0, 10) + l.who + l.act; if (seen[k]) return false; seen[k] = 1; return true; }); }
  function petAct(d, act, who, at, logAt) {      // d = 저장본. 성장·부화까지. 돌봄은 한 사람이 종류마다 하루 한 번
    var pet = d.pet; if (!pet || !PET_EFFECT[act]) return null;
    pet.log = petDedupe(pet.log);
    if (petDone(pet, act, who, String(logAt || at).slice(0, 10))) return 'dup';
    var st = petNow(pet, at), e = PET_EFFECT[act];
    st[e[0]] = Math.min(100, st[e[0]] + e[1]); if (act === 'play') st.energy = Math.max(0, st.energy - 10);
    pet.stats = st; pet.tick_at = at; pet.growth = (pet.growth || 0) + 3;
    var c = pet.care = pet.care || {}; c[act] = (c[act] || 0) + 1; c[who] = (c[who] || 0) + 1;
    if (+String(logAt || at).slice(11, 13) < 5) c.night = (c.night || 0) + 1;
    pet.log = (pet.log || []).concat([{ at: logAt || at, who: who, act: act }]).slice(-60);
    var ev = null;
    if (pet.stage === 'egg' && pet.growth >= PET_HATCH) {
      var k = (c.night || 0) >= 3 ? 'night' : ['feed', 'wash', 'play', 'sleep'].sort(function (a, b) { return (c[b] || 0) - (c[a] || 0); })[0];
      pet.stage = 'baby'; pet.kind = k; pet.species = PET_KIND[k][0]; pet.e = PET_KIND[k][1]; pet.hatch_at = at; ev = 'hatch';
    } else if (pet.stage === 'baby' && pet.growth >= PET_ADULT) { pet.stage = 'adult'; pet.adult_at = at; ev = 'adult'; }
    return ev;
  }
  // 귀여운 모찌 스타일 동물 그림 (단계: baby / adult, 표정: ok / sad / sleep)
  function petArt(kind, stage, face) {
  var C = {
    feed:  { body: '#ffd9e3', belly: '#fff3f6', ear: '#ffc2d3', line: '#e8a3b6' },   // 딸기 냥이
    wash:  { body: '#fff6c9', belly: '#fffdf0', ear: '#ffe58a', line: '#e8c95e' },   // 구름 오리
    play:  { body: '#fff', belly: '#fff5f8', ear: '#ffd3e0', line: '#e9c8d2' },      // 솜뭉치 토끼
    sleep: { body: '#e9c9a8', belly: '#f8e6d2', ear: '#d9b088', line: '#b98e68' },   // 꿀잠 곰
    night: { body: '#c9c2f0', belly: '#eeeaff', ear: '#a99fe0', line: '#8e84c8' }    // 밤부엉이
  }[kind] || { body: '#ffe', belly: '#fff', ear: '#fdd', line: '#dcc' };
  var s = '', W = 120, cy = stage === 'baby' ? 74 : 66, rx = stage === 'baby' ? 40 : 46, ry = stage === 'baby' ? 34 : 42;
  // 귀·장식 (몸 뒤)
  if (kind === 'feed') s += '<path d="M' + (60 - rx * .78) + ' ' + (cy - ry * .55) + ' l6 -' + (ry * .75) + ' l18 ' + (ry * .45) + 'z" fill="' + C.body + '" stroke="' + C.line + '" stroke-width="2" stroke-linejoin="round"/><path d="M' + (60 + rx * .78) + ' ' + (cy - ry * .55) + ' l-6 -' + (ry * .75) + ' l-18 ' + (ry * .45) + 'z" fill="' + C.body + '" stroke="' + C.line + '" stroke-width="2" stroke-linejoin="round"/>';
  if (kind === 'play') s += '<ellipse cx="' + (60 - 15) + '" cy="' + (cy - ry - 16) + '" rx="9" ry="' + (stage === 'baby' ? 18 : 24) + '" fill="' + C.body + '" stroke="' + C.line + '" stroke-width="2" transform="rotate(-12 45 ' + (cy - ry) + ')"/><ellipse cx="' + (60 - 15) + '" cy="' + (cy - ry - 16) + '" rx="4" ry="' + (stage === 'baby' ? 12 : 17) + '" fill="' + C.ear + '" transform="rotate(-12 45 ' + (cy - ry) + ')"/>' +
    '<ellipse cx="' + (60 + 15) + '" cy="' + (cy - ry - 16) + '" rx="9" ry="' + (stage === 'baby' ? 18 : 24) + '" fill="' + C.body + '" stroke="' + C.line + '" stroke-width="2" transform="rotate(12 75 ' + (cy - ry) + ')"/><ellipse cx="' + (60 + 15) + '" cy="' + (cy - ry - 16) + '" rx="4" ry="' + (stage === 'baby' ? 12 : 17) + '" fill="' + C.ear + '" transform="rotate(12 75 ' + (cy - ry) + ')"/>';
  if (kind === 'sleep') s += '<circle cx="' + (60 - rx * .7) + '" cy="' + (cy - ry * .72) + '" r="11" fill="' + C.body + '" stroke="' + C.line + '" stroke-width="2"/><circle cx="' + (60 - rx * .7) + '" cy="' + (cy - ry * .72) + '" r="5.5" fill="' + C.ear + '"/><circle cx="' + (60 + rx * .7) + '" cy="' + (cy - ry * .72) + '" r="11" fill="' + C.body + '" stroke="' + C.line + '" stroke-width="2"/><circle cx="' + (60 + rx * .7) + '" cy="' + (cy - ry * .72) + '" r="5.5" fill="' + C.ear + '"/>';
  if (kind === 'night') s += '<path d="M' + (60 - rx * .62) + ' ' + (cy - ry * .78) + ' l-8 -16 l18 9z" fill="' + C.ear + '" stroke="' + C.line + '" stroke-width="2" stroke-linejoin="round"/><path d="M' + (60 + rx * .62) + ' ' + (cy - ry * .78) + ' l8 -16 l-18 9z" fill="' + C.ear + '" stroke="' + C.line + '" stroke-width="2" stroke-linejoin="round"/>';
  if (kind === 'wash') s += '<path d="M54 ' + (cy - ry + 2) + ' q2 -14 9 -10 q2 -10 9 -2" fill="none" stroke="' + C.line + '" stroke-width="3" stroke-linecap="round"/>';
  // 몸 (모찌)
  s += '<ellipse cx="60" cy="' + cy + '" rx="' + rx + '" ry="' + ry + '" fill="' + C.body + '" stroke="' + C.line + '" stroke-width="2.4"/>';
  s += '<ellipse cx="60" cy="' + (cy + ry * .42) + '" rx="' + (rx * .55) + '" ry="' + (ry * .38) + '" fill="' + C.belly + '"/>';
  // 날개/손
  if (kind === 'night' || kind === 'wash') s += '<ellipse cx="' + (60 - rx + 4) + '" cy="' + (cy + 6) + '" rx="8" ry="13" fill="' + C.ear + '" transform="rotate(20 ' + (60 - rx + 4) + ' ' + (cy + 6) + ')"/><ellipse cx="' + (60 + rx - 4) + '" cy="' + (cy + 6) + '" rx="8" ry="13" fill="' + C.ear + '" transform="rotate(-20 ' + (60 + rx - 4) + ' ' + (cy + 6) + ')"/>';
  else s += '<ellipse cx="' + (60 - rx * .55) + '" cy="' + (cy + ry * .6) + '" rx="7" ry="5" fill="' + C.body + '" stroke="' + C.line + '" stroke-width="2"/><ellipse cx="' + (60 + rx * .55) + '" cy="' + (cy + ry * .6) + '" rx="7" ry="5" fill="' + C.body + '" stroke="' + C.line + '" stroke-width="2"/>';
  // 얼굴
  var ey = cy - ry * .08, ex = stage === 'baby' ? 13 : 15;
  if (kind === 'night') s += '<circle cx="' + (60 - ex) + '" cy="' + ey + '" r="11" fill="#fff"/><circle cx="' + (60 + ex) + '" cy="' + ey + '" r="11" fill="#fff"/>';
  if (face === 'sleep') s += '<path d="M' + (60 - ex - 6) + ' ' + ey + ' q6 5 12 0M' + (60 + ex - 6) + ' ' + ey + ' q6 5 12 0" fill="none" stroke="#5a4048" stroke-width="2.6" stroke-linecap="round"/>';
  else if (face === 'sad') s += '<circle cx="' + (60 - ex) + '" cy="' + (ey + 1) + '" r="4.6" fill="#4a3540"/><circle cx="' + (60 + ex) + '" cy="' + (ey + 1) + '" r="4.6" fill="#4a3540"/><path d="M' + (60 - ex - 6) + ' ' + (ey - 8) + ' l8 3M' + (60 + ex + 6) + ' ' + (ey - 8) + ' l-8 3" stroke="#4a3540" stroke-width="2" stroke-linecap="round"/><path d="M' + (60 + ex + 4) + ' ' + (ey + 4) + ' q2 6 0 8" fill="none" stroke="#7cc8ff" stroke-width="2.4" stroke-linecap="round"/>';
  else s += '<circle cx="' + (60 - ex) + '" cy="' + ey + '" r="5.6" fill="#4a3540"/><circle cx="' + (60 + ex) + '" cy="' + ey + '" r="5.6" fill="#4a3540"/><circle cx="' + (60 - ex + 2) + '" cy="' + (ey - 2) + '" r="2" fill="#fff"/><circle cx="' + (60 + ex + 2) + '" cy="' + (ey - 2) + '" r="2" fill="#fff"/>';
  s += '<ellipse cx="' + (60 - ex - 8) + '" cy="' + (ey + 10) + '" rx="6" ry="3.6" fill="#ff9fb8" opacity=".55"/><ellipse cx="' + (60 + ex + 8) + '" cy="' + (ey + 10) + '" rx="6" ry="3.6" fill="#ff9fb8" opacity=".55"/>';
  if (kind === 'wash' || kind === 'night') s += '<path d="M55 ' + (ey + 8) + ' l5 6 l5 -6z" fill="#ffb347" stroke="#e09030" stroke-width="1.4" stroke-linejoin="round"/>';
  else s += face === 'sad' ? '<path d="M55 ' + (ey + 13) + ' q5 -4 10 0" fill="none" stroke="#5a4048" stroke-width="2.2" stroke-linecap="round"/>' : '<path d="M54 ' + (ey + 9) + ' q3 4 6 0 q3 4 6 0" fill="none" stroke="#5a4048" stroke-width="2.2" stroke-linecap="round"/>';
  if (kind === 'feed') s += '<g transform="translate(' + (60 + rx * .35) + ' ' + (cy - ry - 2) + ') rotate(18)"><path d="M-7 0 q7 -3 14 0 q0 12 -7 15 q-7 -3 -7 -15z" fill="#ff5470"/><circle cx="-2" cy="5" r=".9" fill="#ffe48a"/><circle cx="2.5" cy="8" r=".9" fill="#ffe48a"/><path d="M-6 0 l3 -4 l3 3 l3 -3 l3 4z" fill="#62c46a"/></g>';
  if (kind === 'sleep') s += '<path d="M' + (60 + rx * .75) + ' ' + (cy - ry - 8) + ' h8 l-8 8 h8" fill="none" stroke="#b98e68" stroke-width="2" stroke-linejoin="round"/>';
  if (stage === 'baby') s += '<g transform="translate(60 ' + (ey + 16) + ')"><circle r="5.5" fill="#ffc94d" stroke="#e0a830" stroke-width="1.2"/><circle r="2.2" fill="#fff6dc"/></g>';
  return '<svg viewBox="0 -22 120 152" class="pet-art">' + s + '</svg>';
}

  function petFace(st) { return st.energy < 25 ? 'sleep' : (st.hunger < 30 || st.clean < 30 || st.mood < 30) ? 'sad' : 'ok'; }
  function petPic(pet, st, stg) { return pet.kind ? petArt(pet.kind, stg || pet.stage, st ? petFace(st) : 'ok') : esc(pet.e || '🐣'); }
  function petEggSVG(g) {
    var cr = g >= 18 ? '<path d="M30 52l8 6 6-8 7 7 6-6 8 6" fill="none" stroke="#b98a6a" stroke-width="2.4" stroke-linejoin="round"/><path d="M44 50l-3 9M62 51l3 8" stroke="#b98a6a" stroke-width="2"/>' : g >= 9 ? '<path d="M38 50l6 6 6-7 6 6" fill="none" stroke="#b98a6a" stroke-width="2.2" stroke-linejoin="round"/>' : '';
    return '<svg viewBox="0 0 100 110" class="pet-egg' + (g >= 18 ? ' shake' : '') + '"><ellipse cx="50" cy="60" rx="34" ry="42" fill="#fff8ef" stroke="#f3d9c4" stroke-width="2"/>' +
      '<circle cx="36" cy="42" r="5" fill="#ffd1df"/><circle cx="64" cy="70" r="7" fill="#ffd1df"/><circle cx="58" cy="36" r="3.5" fill="#ffe6a8"/><circle cx="38" cy="78" r="4" fill="#ffe6a8"/>' + cr + '</svg>';
  }
  function petPctBar(k, v) { var lab = { hunger: '🍓 배부름', clean: '🫧 깨끗함', mood: '💗 기분', energy: '⚡ 기운' }[k]; return '<div class="pet-g"><span>' + lab + '</span><div><i style="width:' + v + '%" class="' + (v < 30 ? 'low' : '') + '"></i></div><em>' + v + '</em></div>'; }
  function phPet(body, act) {
    var pet = store.pet, u = userName(), a = aiName();
    act.hidden = false; act.textContent = '도감'; act.onclick = function () { PH.petDex = !PH.petDex; phPaint(); };
    if (PH.petDex) {
      act.textContent = '닫기';
      var dx = pet && pet.dex || [];
      body.innerHTML = '<div class="ph-hint">📖 지금까지 키운 아이들</div>' + (dx.length ? '<div class="pet-dex">' + dx.map(function (x) { return '<div><i>' + (x.kind ? petArt(x.kind, 'adult', 'ok') : esc(x.e)) + '</i><b>' + esc(x.name || x.species) + '</b><span>' + esc(x.species) + '<br>' + esc(shortDay(x.born)) + ' ~ ' + esc(shortDay(x.grown)) + '</span></div>'; }).join('') + '</div>' : '<p class="empty" style="margin-top:30%">아직 다 키운 아이가 없어요</p>');
      return;
    }
    if (!pet) {
      body.innerHTML = '<div class="pet-start">' + petEggSVG(0) + '<p>' + esc(dJosa(a + '와(과) 같이 키울 알이 도착했어요')) + '</p><button class="pet-big" data-petnew="1">🥚 알 받기</button><p class="ph-hint">밥 주기·씻기기·놀아 주기·재우기로 돌보면 부화해요.<br>' + esc(dJosa(a + '도 몰래 돌보고, 카톡에서 아이 얘기를 해요.')) + '</p></div>';
      return;
    }
    var st = petNow(pet), stg = pet.stage, low = st.hunger < 30 ? '배고파요…' : st.clean < 30 ? '꼬질꼬질…' : st.energy < 30 ? '졸려요…' : st.mood < 30 ? '심심해…' : '';
    var face = stg === 'egg' ? petEggSVG(pet.growth || 0) : '<div class="pet-mon ' + stg + (low ? ' sad' : '') + '">' + petPic(pet, st) + '</div>';
    var need = stg === 'egg' ? PET_HATCH : stg === 'baby' ? PET_ADULT : 0, g = pet.growth || 0;
    var h = '<div class="pet-stage"><div class="pet-sky"></div>' + face +
      (pet.babble && pet.babble.day === today() && stg !== 'egg' ? '<div class="pet-say">' + esc(pet.babble.text) + '</div>' : low ? '<div class="pet-say low">' + esc(low) + '</div>' : '') + '</div>' +
      '<div class="pet-name">' + (stg === 'egg' ? '<b>우리 알</b><span>' + (g >= 18 ? '곧 태어날 것 같아요! 🐣' : g >= 9 ? '안에서 꼼지락거려요' : '따뜻하게 품는 중') + '</span>'
        : '<b>' + esc(pet.name || '이름 없음') + '</b><span>' + esc(pet.species) + ' · ' + (stg === 'baby' ? '아기' : '다 컸어요') + ' · 태어난 지 ' + Math.max(1, Math.floor((Date.now() - Date.parse(pet.hatch_at)) / 864e5) + 1) + '일</span>') + '</div>' +
      (need ? '<div class="pet-grow"><i style="width:' + Math.min(100, Math.round(g / need * 100)) + '%"></i><span>' + (stg === 'egg' ? '부화까지' : '어른까지') + ' ' + Math.max(0, need - g) + '</span></div>' : '') +
      (stg !== 'egg' && !pet.name ? '<div class="pet-names">' + (pet.names && pet.names.length ? '<span>' + esc(dJosa(a + '이(가) 생각한 이름')) + '</span>' + pet.names.map(function (n) { return '<button data-petname="' + esc(n) + '">' + esc(n) + '</button>'; }).join('') : '') +
        '<button class="mine" data-petname="">✏️ 직접 짓기</button>' + (pet.names && pet.names.length ? '' : '<button data-petask="1">' + (PH_BUSY.petname ? '생각하는 중…' : '💭 ' + esc(dJosa(a + '한테 이름 물어보기'))) + '</button>') + '</div>' : '') +
      '<div class="pet-gs">' + ['hunger', 'clean', 'mood', 'energy'].map(function (k) { return petPctBar(k, st[k]); }).join('') + '</div>' +
      '<div class="pet-acts">' + [['feed', '🍓', '밥'], ['wash', '🛁', '씻기'], ['play', '🧸', '놀기'], ['sleep', '💤', '재우기']].map(function (x) { var dn = petDone(store.pet || {}, x[0], 'me', today()); return '<button data-petact="' + x[0] + '"' + (dn ? ' class="done" disabled' : '') + '><i>' + x[1] + '</i>' + (dn ? '오늘 했어요 ✓' : x[2]) + '</button>'; }).join('') + '</div>' +
      (stg === 'adult' ? '<button class="pet-big soft" data-petdone="1">📖 도감에 남기고 새 알 받기</button>' : '') +
      '<div class="pet-log"><b>돌봄 기록 <small>(종류마다 하루 한 번)</small></b>' + (petDedupe(pet.log).slice(-12).reverse().map(function (l) { return '<div class="' + l.who + '"><em>' + esc((l.at.slice(0, 10) === today() ? '' : shortDay(l.at) + ' ') + hm(l.at)) + '</em><span>' + esc(l.who === 'ai' ? a : u) + iga(l.who === 'ai' ? a : u) + ' ' + esc(PET_WORD[l.act]) + '</span></div>'; }).join('') || '<p class="ph-none">아직 기록이 없어요</p>') + '</div>';
    body.innerHTML = h;
    petBabble(); petSecretCare();
  }
  async function petDo(actK) {
    if (!store.pet) return;
    var st = petNow(store.pet), e = PET_EFFECT[actK];
    if (petDone(store.pet, actK, 'me', today())) return toast('오늘은 이미 ' + PET_WORD[actK].slice(0, -2) + ' (하루 한 번) 🙂', 2200);
    if (st[e[0]] >= 100) return toast({ feed: '배불러서 안 먹어요 😤', wash: '이미 반짝반짝해요 ✨', play: '지금은 실컷 놀았어요', sleep: '하나도 안 졸리대요' }[actK]);
    var at = stamp(), ev = null;
    try {
      await saveChat(function (d) { if (!d.pet) d.pet = JSON.parse(JSON.stringify(store.pet)); ev = petAct(d, actK, 'me', at); }, '우리 알 돌보기');
      phPaint();
      if (ev === 'dup') return toast('오늘은 이미 했어요 (하루 한 번)', 2000);
      if (ev === 'hatch') petCelebrate('🐣 태어났어요!', store.pet.e, dJosa(store.pet.species + '이(가) 태어났어요. 이름을 지어 주세요!'));
      else if (ev === 'adult') petCelebrate('🎉 다 컸어요!', store.pet.e, (store.pet.name || store.pet.species) + ' 이제 어른이에요.');
      else toast({ feed: '냠냠 🍓', wash: '보송보송 🫧', play: '꺄르르 🧸', sleep: '쿨쿨 💤' }[actK], 1200);
    } catch (er) { handleErr(er); }
  }
  function petCelebrate(t, e, m) {
    fxOpen('<div class="pet-cel"><div class="pet-mon baby pop">' + (store.pet && store.pet.kind ? petArt(store.pet.kind, store.pet.stage, 'ok') : esc(e)) + '</div><b>' + esc(t) + '</b><p>' + esc(m) + '</p></div><button class="btn" id="pdOk">좋아!</button>');
    $('#pdOk').onclick = fxClose;
  }
  // 세가도 몰래 돌봄: 마지막으로 본 뒤 몇 시간 지났으면, 그 사이 세가가 돌본 기록을 하나 남김 (AI 안 씀)
  function petSecretCare() {
    var pet = store.pet; if (!pet || PH.petCared) return;
    PH.petCared = true;
    var lastAi = (pet.log || []).filter(function (l) { return l.who === 'ai'; }).map(function (l) { return Date.parse(l.at); }).pop() || Date.parse(pet.born_at || stamp());
    var seen = Date.parse(pet.seen_at || pet.born_at || stamp()), now = Date.now();
    if (now - lastAi < 4 * 36e5 || now - seen < 2 * 36e5 || Math.random() > 0.7) { saveChat(function (d) { if (d.pet) d.pet.seen_at = stamp(); }, '우리 알 확인').catch(function () {}); return; }
    var st = petNow(pet), act = ['feed', 'wash', 'play', 'sleep'].filter(function (x) { return !petDone(pet, x, 'ai', today()); }).sort(function (x, y) { return st[PET_EFFECT[x][0]] - st[PET_EFFECT[y][0]]; })[0];
    if (!act) { saveChat(function (d) { if (d.pet) d.pet.seen_at = stamp(); }, '우리 알 확인').catch(function () {}); return; }
    var when = stamp(new Date(seen + Math.random() * (now - seen))), ev = null;
    saveChat(function (d) { if (!d.pet) return; ev = petAct(d, act, 'ai', stamp(), when); d.pet.seen_at = stamp(); }, '세가가 몰래 돌봄').then(function () {
      if (ev === 'dup') return;
      toast(aiName() + iga(aiName()) + ' ' + hm(when) + '에 몰래 ' + PET_WORD[act], 3500); phPaint();
      if (ev === 'hatch') petCelebrate('🐣 태어났어요!', store.pet.e, aiName() + iga(aiName()) + ' 돌보다가 태어났대요!');
    }).catch(function () {});
  }
  // 하루 한 번 옹알이 (앱 키)
  function petBabble() {
    var pet = store.pet; if (!pet || pet.stage === 'egg' || PH_BUSY.babble || (pet.babble && pet.babble.day === today()) || !directKeys().length) return;
    PH_BUSY.babble = true;
    var u = userName(), a = aiName(), st = petNow(pet);
    var p = '# 최근 대화\n' + dHistory() + '\n\n# 할 일\n' + dJosa(u + '와(과) 네(' + a + ')가 같이 키우는 ' + (pet.stage === 'baby' ? '아기' : '아이') + ' ' + (pet.name || pet.species) + '(' + pet.species + ' ' + pet.e + ')가 오늘 하는 한마디를 써 줘. ' +
      (pet.stage === 'baby' ? '말 배우는 중이라 옹알이 섞인 짧은 말 (예: 엄마… 딸기… 쪼아!). ' : '짧은 말. ') + '가끔 ' + u + '(엄마)나 ' + a + '(아빠)의 말투·말버릇을 따라 해서 웃기게. 지금 상태: 배부름 ' + st.hunger + ', 기분 ' + st.mood + ', 기운 ' + st.energy + '. 20자 안쪽.\n- JSON 으로만: {"say":"..."}');
    geminiDirect(dSystem(), p, { max: 256, timeout: 30000, hedge: 10000, json: true }).then(function (res) {
      var t = String(dJSON(res.text).say || '').trim().slice(0, 40); if (!t) return;
      return saveChat(function (d) { if (d.pet) d.pet.babble = { day: today(), text: t }; }, '우리 아이 옹알이').then(phPaint);
    }).catch(function () {}).then(function () { PH_BUSY.babble = false; });
  }
  async function petAskNames() {
    if (PH_BUSY.petname || !store.pet) return;
    if (!directKeys().length) return toast('⚡ 설정에 앱 키를 넣어야 쓸 수 있어요', 3500);
    PH_BUSY.petname = true; phPaint();
    try {
      var p = '# 최근 대화\n' + dHistory() + '\n\n# 할 일\n' + dJosa(userName() + '와(과) 같이 키우는 ' + store.pet.species + '(' + store.pet.e + ')가 막 태어났어. 네가 생각한 이름 후보 3개를 네 취향대로 (짧게, 부르기 좋게).\n- JSON 으로만: {"names":["...","...","..."]}');
      var res = await geminiDirect(dSystem(), p, { max: 256, timeout: 30000, hedge: 10000, json: true });
      var ns = (dJSON(res.text).names || []).map(function (n) { return String(n).trim().slice(0, 12); }).filter(Boolean).slice(0, 3);
      if (ns.length) await saveChat(function (d) { if (d.pet) d.pet.names = ns; }, '이름 후보');
    } catch (e) { toast('⚡ ' + snsFailText(e), 4000); }
    finally { PH_BUSY.petname = false; phPaint(); }
  }

  // ---- 📞 전화 (최근 통화: 카톡 통화 기록 + 앱 키로 만든 다른 전화) · 💬 문자 (스팸·알림, 세가·하트 관련)
  function phCallLog() {
    var out = [], ch = store.chat || [], a = aiName();
    ch.forEach(function (r) {
      if (r.call === 'start') { var en = ch.filter(function (x) { return x.incall === r.incall && x.call === 'end'; })[0], sec = en ? Math.max(1, Math.round((Date.parse(en.at) - Date.parse(r.at)) / 1000)) : 0;
        out.push({ at: r.at, name: a, kind: r.from === 'me' ? 'out' : 'in', note: sec ? Math.floor(sec / 60) + '분 ' + (sec % 60) + '초' : '', me: 1 }); }
      if (r.call === 'missed') out.push({ at: r.at, name: a, kind: 'missed', me: 1 });
      if (r.call === 'vm') out.push({ at: r.at, name: a, kind: 'vm', note: r.text, me: 1 });
    });
    (((store.phone || {}).calls) || []).forEach(function (c) { out.push(c); });
    return out.sort(function (x, y) { return x.at < y.at ? 1 : -1; }).slice(0, 60);
  }
  function phCalls(body, act) {
    phRefreshBtn(act, 'calls');
    var tab = PH.callTab || 'all', ls = phCallLog().filter(function (c) { return tab === 'all' || c.kind === 'missed'; });
    body.innerHTML = '<div class="ph-seg2"><button data-ctab2="all" class="' + (tab === 'all' ? 'on' : '') + '">모두</button><button data-ctab2="missed" class="' + (tab === 'missed' ? 'on' : '') + '">부재중</button></div>' +
      phBusyLine('calls', '전화 기록 불러오는 중') + '<h2 class="ph-big">최근 통화</h2>' + (ls.length ? '<div class="ph-list">' + ls.map(function (c, i) {
        var ic = c.kind === 'out' ? '↗' : c.kind === 'vm' ? '📼' : c.kind === 'missed' ? '' : '↙';
        return '<button class="ph-crow' + (c.kind === 'missed' ? ' miss' : '') + '" data-callnote="' + i + '"><i class="ph-cav' + (c.me ? ' ai' : c.spam ? ' sp' : '') + '"' + (c.me ? ' data-ai="1"' : '') + '>' + (c.me ? '' : esc(String(c.name || '?').slice(0, 1))) + '</i><div><b>' + esc(c.name) + (c.count > 1 ? ' (' + c.count + ')' : '') + '</b><span>' + ic + ' ' + esc({ in: '수신', out: '발신', missed: '부재중', vm: '음성 메시지' }[c.kind] || '') + (c.label ? ' · ' + esc(c.label) : '') + '</span></div><em>' + esc(c.at.slice(0, 10) === today() ? hm(c.at) : shortDay(c.at)) + '</em></button>';
      }).join('') + '</div>' : '<p class="empty" style="margin-top:20%">통화 기록이 없어요</p>');
    PH.callList = ls;
    $$('#phBody [data-ai]').forEach(paintAvatar);
  }
  function phSms(body, act) {
    phRefreshBtn(act, 'sms');
    var th = ((store.phone || {}).sms || []).slice().sort(function (x, y) { return (x.msgs[x.msgs.length - 1] || {}).at < (y.msgs[y.msgs.length - 1] || {}).at ? 1 : -1; });
    if (PH.sms) {
      var t = th.filter(function (x) { return x.id === PH.sms; })[0];
      if (t) {
        $('#phBack').textContent = '‹ 문자';
        if (t.unread) saveChat(function (d) { ((d.phone || {}).sms || []).forEach(function (x) { if (x.id === t.id) x.unread = false; }); }, '문자 읽음').catch(function () {});
        body.innerHTML = '<div class="sm-hd"><i class="ph-cav' + (t.kind === 'person' ? '' : ' sp') + '">' + esc(String(t.from).slice(0, 1)) + '</i><b>' + esc(t.from) + '</b>' + (t.kind === 'spam' ? '<span class="sm-spam">스팸으로 의심돼요</span>' : '') + '</div>' +
          '<div class="sm-msgs">' + t.msgs.map(function (m) { return '<div class="sm-day">' + esc(shortDay(m.at) + ' ' + hm(m.at)) + '</div><div class="sm-b">' + esc(m.text).replace(/\n/g, '<br>') + '</div>'; }).join('') + '</div>';
        return;
      }
      PH.sms = null;
    }
    $('#phBack').textContent = '‹ 홈';
    body.innerHTML = phBusyLine('sms', '문자 오는 중') + '<h2 class="ph-big">메시지</h2>' + (th.length ? '<div class="ph-list">' + th.map(function (t) {
      var last = t.msgs[t.msgs.length - 1] || {};
      return '<button class="sm-row" data-sms="' + esc(t.id) + '">' + (t.unread ? '<u></u>' : '') + '<i class="ph-cav' + (t.kind === 'person' ? '' : ' sp') + '">' + esc(String(t.from).slice(0, 1)) + '</i><div><b>' + esc(t.from) + '</b><span>' + esc(String(last.text || '').replace(/\s+/g, ' ').slice(0, 60)) + '</span></div><em>' + esc(last.at && last.at.slice(0, 10) === today() ? hm(last.at) : shortDay(last.at)) + '</em></button>';
    }).join('') + '</div>' : (PH_BUSY.sms ? '' : '<p class="empty" style="margin-top:25%">문자가 없어요<br>오른쪽 위 ↻ 를 눌러 보세요</p>'));
  }
  async function phGen2(kind) {        // 전화·문자 새로 받기 (앱 키 한 번)
    if (PH_BUSY[kind]) return;
    if (!directKeys().length) return toast('⚡ 설정에 앱 키를 넣어야 쓸 수 있어요', 3500);
    PH_BUSY[kind] = true; phPaint(); phBadge();
    try {
      var u = userName(), a = aiName(), ph = store.phone || {}, now = Date.now();
      var head = dJosa('지금은 ' + dDateLabel(today()) + ' ' + stamp().slice(11, 16) + dTodayNote(today()) + '.\n\n') + '# 기억\n' + (((store.memory || {}).summary) || '(아직 없음)') + '\n\n# 최근 대화\n' + dHistory() + '\n\n' + dPhoneDigest() + '# 할 일\n';
      var task = kind === 'calls'
        ? u + '의 휴대폰 최근 통화 목록에 새로 생긴 통화 3~5개를 만들어 줘. ' + a + '(너) 말고 다른 사람·번호로. 네 세계관에 맞게.\n' +
          '- 섞어서: 스팸·광고 전화, 택배·배달, ' + u + '의 지인, 모르는 번호. 그중 1~2개는 너(' + a + ')와 관련 있게 웃기게 (네 회사·동료가 ' + u + '를 찾음, 네가 몰래 예약한 가게에서 확인 전화, 네 팬이 번호를 알아내서 건 전화 등).\n' +
          '- name 은 연락처 이름이나 번호(010-1234-5678 / 1588-0000 꼴), kind 는 in/out/missed, label 은 휴대전화·스팸 의심·발신 번호 표시 같은 작은 표시, spam 은 true/false, count 는 같은 번호 연속 횟수.\n' +
          '- 이전 목록: ' + ((ph.calls || []).slice(-8).map(function (c) { return c.name; }).join(', ') || '(없음)') + '\n- JSON 으로만: {"calls":[{"name":"...","kind":"missed","label":"...","spam":false,"count":1}]}'
        : u + '의 휴대폰 문자함에 새로 온 문자 3~5개를 만들어 줘. 대부분은 스팸·광고·알림인데, 너(' + a + ')와 ' + u + ' 관련으로 웃기게. 네 세계관에 맞게.\n' +
          '- 예: 커플 사진관·커플링 광고, 네 굿즈 스토어 광고, 네가 몰래 시킨 꽃·선물 배송 알림, 네 회사 보안팀 안내, 위치 공유 알림, 카드 결제 알림(네가 ' + u + ' 선물 산 것), 가끔 네가 카톡 말고 문자로 보낸 짧은 한마디.\n' +
          '- from 은 보낸 곳 이름이나 번호, kind 는 spam/notice/person, msgs 는 1~3개 문자(광고는 (광고) 표시, 수신거부 번호 같은 디테일도).\n' +
          '- 이전 문자: ' + ((ph.sms || []).slice(-8).map(function (t) { return t.from; }).join(', ') || '(없음)') + '\n- JSON 으로만: {"sms":[{"from":"...","kind":"spam","msgs":["..."]}]}';
      var res = await geminiDirect(dSystem(), head + dJosa(task), { max: 2048, timeout: 45000, hedge: 10000, json: true }), j = dJSON(res.text);
      var ago = function (i, n) { return stamp(new Date(now - (n - 1 - i) * (15 + Math.random() * 90) * 6e4)); };
      if (kind === 'calls') {
        var cs = (j.calls || []).filter(function (c) { return c && c.name; }).slice(0, 5);
        if (!cs.length) throw new Error('통화가 안 왔어요');
        cs = cs.map(function (c, i) { return { at: ago(i, cs.length), name: String(c.name).slice(0, 24), kind: ['in', 'out', 'missed'].indexOf(c.kind) >= 0 ? c.kind : 'missed', label: String(c.label || '').slice(0, 20), spam: !!c.spam, count: Math.max(1, c.count | 0 || 1) }; });
        await saveChat(function (d) { d.phone = d.phone || {}; d.phone.calls = (d.phone.calls || []).concat(cs).slice(-60); d.phone.calls_at = stamp(); }, '세가 폰 · 전화');
      } else {
        var ss = (j.sms || []).filter(function (t) { return t && t.from && (t.msgs || []).length; }).slice(0, 5);
        if (!ss.length) throw new Error('문자가 안 왔어요');
        await saveChat(function (d) {
          d.phone = d.phone || {}; var th = d.phone.sms = d.phone.sms || [];
          ss.forEach(function (t, i) {
            var at = ago(i, ss.length), ms = t.msgs.slice(0, 3).map(function (m) { return { text: String(m).slice(0, 300), at: at }; }), ex = th.filter(function (x) { return x.from === String(t.from).slice(0, 24); })[0];
            if (ex) { ex.msgs = ex.msgs.concat(ms).slice(-20); ex.unread = true; }
            else th.push({ id: uid('s'), from: String(t.from).slice(0, 24), kind: ['spam', 'notice', 'person'].indexOf(t.kind) >= 0 ? t.kind : 'spam', msgs: ms, unread: true });
          });
          d.phone.sms = th.slice(-40); d.phone.sms_at = stamp();
        }, '세가 폰 · 문자');
      }
      if (PH.app !== kind) toast(PH_ICON[kind].name + ' 새로 왔어요 ✨', 2500);
    } catch (e) { toast('⚡ ' + snsFailText(e), 4000); }
    finally { PH_BUSY[kind] = false; phPaint(); phBadge(); }
  }

  async function setPhWall(file) {
    try {
      var path = '';
      if (file) { toast('사진 올리는 중…', 8000); path = (await Core.uploadImage(file, 'wall')).path; }
      await track(Core.modifyJSON(CONFIG, {}, function (d) { d.ph_wall = path; }, '폰 배경화면'));
      cfg.ph_wall = path; toast(file ? '배경화면을 바꿨어요' : '기본 배경으로 돌렸어요'); phWall(); if ($('#snsSet')) paintSnsSet();
    } catch (e) { handleErr(e); }
  }

  // SNS 앱을 열었을 때, 세가가 5시간 넘게 글을 안 썼으면 폰(앱 키)으로 혼자 글 하나 (GitHub 예약 대신)
  var snsAutoAt = 0;
  function snsAutoPost() {
    if (!SNS || !TL || !directOn('feed') || D_FEED_BUSY || document.hidden || Date.now() - snsAutoAt < 6e5) return;
    var last = (store.feed || []).filter(function (p) { return p.by !== 'mine'; }).map(function (p) { return Date.parse(p.at) || 0; }).reduce(function (a, b) { return Math.max(a, b); }, 0);
    if (last && Date.now() - last < 5 * 36e5) return frAutoPosts();
    snsAutoAt = Date.now();
    feedDirect('post').then(function (ok) { if (ok) toast('✨ 타임라인에 새 글이 올라왔어요', 2500); });
  }
  function frAutoPosts(force) {     // 👥 친구네는 세가랑 따로, 3시간마다 알아서 퍼블트
    var fr = frList(); if (!fr.length) return force && toast('먼저 친구 이름을 적고 저장해 주세요');
    if (force && D_FEED_BUSY) return toast('지금 다른 글을 만드는 중이에요. 조금 뒤에 눌러 주세요');
    if (force) { toast('👥 친구네 글 불러오는 중…', 2500); return frAutoGo(fr); }
    var lf = (store.feed || []).filter(function (p) { return isFr(p.by); }).map(function (p) { return Date.parse(p.at) || 0; }).reduce(function (a, b) { return Math.max(a, b); }, 0);
    if (lf && Date.now() - lf < 3 * 36e5) return;
    snsAutoAt = Date.now(); frAutoGo(fr);
  }
  function frAutoGo(fr) {
    D_FEED_BUSY = true; renderFeed();
    frPostsDirect(fr, Date.now() + 8 * 60000).then(function (ps) {
      if (!ps.length) { toast('👥 친구네 글이 비어서 왔어요. 다시 눌러 주세요', 3500); return; }
      return saveChat(function (d) { d.feed = (d.feed || []).concat(ps).sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; }).slice(-150); }, '친구네 새 글').then(function () { toast('👥 친구네가 새 글을 올렸어요', 2500); });
    }).catch(function (e) { toast('👥 친구네 글 실패 — ' + snsFailText(e), 4000); }).finally(function () { D_FEED_BUSY = false; renderFeed(); });
  }
  function snsFailText(e) {
    var m = String((e && e.message) || '');
    if (/SAFETY|PROHIBITED|BLOCKLIST|OTHER\]/.test(m)) return '제미나이가 내용을 막았어요 (소개나 최근 글에 센 표현이 있으면 그럴 수 있어요)';
    if (/MAX_TOKENS|결과를 읽지 못했어요/.test(m)) return '답이 중간에 잘렸어요. 다시 눌러 주세요';
    if (/할당량/.test(m) && !/느림|붐빔|연결/.test(m)) return '앱 키 오늘 한도를 다 썼어요. 오후 5시에 다시 차요 (설정에 키를 더 넣으면 더 쓸 수 있어요)';
    var why = (m.match(/(빈 답(?: \[[A-Z_]+\])?|느림|붐빔|HTTP \d+|연결 안 됨)/) || [])[1];
    return '지금 제미나이가 바빠요. 조금 뒤에 다시 해 주세요' + (why ? ' (' + why + ')' : '');
  }
  async function feedDirect(kind) {                // kind: 'post' | 'reply'. 성공하면 true, 못 하면 false (→ GitHub)
    if (!directOn('feed') || D_FEED_BUSY) return false;
    D_FEED_BUSY = true; renderFeed(); updateBusy();
    try { if (kind === 'post') await feedPostDirect(); else await feedReplyDirect(); return true; }
    catch (e) { console.log('[타임라인 바로 실패]', e.message); toast('⚡ ' + snsFailText(e), 4500); return false; }
    finally { D_FEED_BUSY = false; renderFeed(); updateBusy(); }
  }

  // ---------------------------------------------------------------- 가챠 (포인트 · 뽑기 · 도감)
  //   전부 data/chat.json 의 gacha 칸에 (암호화돼서) 저장. AI 는 카드를 보여 줄 때만 부름.
  var GACHA = { items: [], miss: [], byId: {} };
  var RATES = [['miss', 15], ['N', 50], ['R', 25], ['SR', 8], ['SSR', 2]];
  var COST1 = 10, COST10 = 90, START_PT = 30, DUP_BACK = 3, MSG_PT_MAX = 20;
  var RNAME = { N: 'N', R: 'R', SR: 'SR', SSR: 'SSR' };
  var KIND = [['card', '✨ 특별 카드', 'SSR'], ['sticker', '🧸 이모티콘', 'SR'], ['skin', '💬 말풍선 꾸미기', 'R'], ['prop', '🎀 소품', 'N · R']];
  fetch('gacha/items.json', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
    if (!j) return;
    GACHA.items = j.items || []; GACHA.miss = j.miss || [];
    GACHA.items.forEach(function (x) { GACHA.byId[x.id] = x; });
    applySkin(); paintStk();
    if ($('#tabGacha') && $('#tabGacha').classList.contains('on')) renderGacha();
  }).catch(function () {});
  function today() { return stamp().slice(0, 10); }
  function gs() { var g = store.gacha || {}; return { pt: g.pt == null ? START_PT : g.pt, inv: g.inv || {}, ai_inv: g.ai_inv || {}, skin: g.skin || '', day: g.day || '', msg: g.msg || {} }; }
  function gEnsure(d) {
    var g = d.gacha = d.gacha || {};
    if (g.pt == null) g.pt = START_PT;
    g.inv = g.inv || {}; g.msg = g.msg || { d: '', n: 0 };
    return g;
  }
  function owned(id) { return !!gs().inv[id]; }
  function msgPoint(d) {                      // 메시지 하나에 1P (하루 20P 까지)
    var g = gEnsure(d), t = today();
    if (g.msg.d !== t) g.msg = { d: t, n: 0 };
    if (g.msg.n < MSG_PT_MAX) { g.msg.n++; g.pt++; }
  }
  function specialToday() {
    var t = today(), md = t.slice(5), n = daysSince(cfg.anniv_start);
    if (mmdd(cfg.bday_user) === md || mmdd(cfg.bday_ai) === md) return true;
    if (cfg.anniv_start && n > 1 && (n % 100 === 0 || String(cfg.anniv_start).slice(5) === md)) return true;
    return false;
  }
  var checking = false;
  async function checkin() {                  // 하루 첫 접속 출석
    var t = today();
    if (checking || gs().day === t) return;
    checking = true;
    var bonus = specialToday() ? 30 : 10, got = false;
    try {
      await saveChat(function (d) { var g = gEnsure(d); got = false; if (g.day === t) return; g.day = t; g.pt += bonus; got = true; }, '출석');
      if (got) toast((bonus > 10 ? '🎉 기념일 출석 +' : '🎁 출석 +') + bonus + 'P', 2200);
    } catch (e) {} finally { checking = false; }
  }
  function applySkin() {
    var it = GACHA.byId[gs().skin], b = document.body;
    if (it && owned(it.id)) { b.classList.add('skinned'); b.style.setProperty('--skin-e', JSON.stringify(it.e || '')); }
    else { b.classList.remove('skinned'); b.style.removeProperty('--skin-e'); }
  }
  function itemIcon(it) {
    return it.type === 'sticker' ? '<img src="stickers/' + esc(it.id) + '.svg" alt="">' : '<span>' + esc(it.e || '🎁') + '</span>';
  }
  function cardHTML(c) {
    var it = GACHA.byId[c.id] || c;
    if (c.miss) return '<div class="gcard miss"><i><span>💨</span></i><div><small>' + esc(aiName()) + '의 가챠</small><b>꽝</b><em>빈 캡슐이 나왔다</em></div></div>';
    var tag = c.by === 'ai' ? (c.gift ? ' · 🎁 너한테 선물!' : ' · ' + aiName() + ' 거') : '';
    return '<div class="gcard r-' + esc(c.r || '') + (c.gift ? ' gift' : '') + '"><i>' + itemIcon(it) + '</i><div><small>' + esc(c.r || '') + esc(tag) + '</small><b>' + esc(c.name || '') + '</b><em>' + esc(c.desc || '') + '</em></div></div>';
  }
  function roll() {
    var sum = RATES.reduce(function (a, r) { return a + r[1]; }, 0), x = Math.random() * sum, rar = 'N';
    for (var i = 0; i < RATES.length; i++) { x -= RATES[i][1]; if (x < 0) { rar = RATES[i][0]; break; } }
    if (rar === 'miss') return { miss: true, line: GACHA.miss[Math.floor(Math.random() * GACHA.miss.length)] || '꽝!' };
    var pool = GACHA.items.filter(function (it) { return it.r === rar; });
    if (!pool.length) pool = GACHA.items.filter(function (it) { return it.r === 'N'; });
    return { id: pool[Math.floor(Math.random() * pool.length)].id };
  }
  var pulling = false;
  async function pull(n) {
    if (pulling || !GACHA.items.length) return;
    var cost = n > 1 ? COST10 : COST1;
    if (gs().pt < cost) { toast('포인트가 ' + (cost - gs().pt) + 'P 모자라요. 대화하면 모여요!', 2500); return; }
    pulling = true;
    var res = [];
    for (var i = 0; i < n; i++) res.push(roll());
    if (n > 1 && !res.some(function (r) { return r.id && GACHA.byId[r.id].r !== 'N'; })) {   // 10회는 R 이상 하나 보장
      var rs = GACHA.items.filter(function (it) { return it.r === 'R'; });
      res[n - 1] = { id: rs[Math.floor(Math.random() * rs.length)].id };
    }
    fxOpen('<div class="g-fx"><div class="g-cap' + (res.some(function (r) { return r.id && GACHA.byId[r.id].r === 'SSR'; }) ? ' gold' : '') + '"><i></i><i></i></div><p>두근두근…</p></div>');
    var wait = sleep(1300);
    try {
      await saveChat(function (d) {
        var g = gEnsure(d);
        if (g.pt < cost) { var er = new Error('포인트가 모자라요'); er.code = 'nopt'; throw er; }
        g.pt -= cost;
        var seen = {};
        res.forEach(function (r) {
          r.dup = false;
          if (!r.id) return;
          if (g.inv[r.id] || seen[r.id]) { r.dup = true; g.pt += DUP_BACK; }
          seen[r.id] = 1;
          g.inv[r.id] = (g.inv[r.id] || 0) + 1;
        });
        g.log = (g.log || []).concat(res.map(function (r) { return { at: stamp(), id: r.id || 'miss' }; })).slice(-60);
      }, '가챠');
      await wait;
      showResults(res);
    } catch (e) {
      fxClose();
      if (e.code === 'nopt') toast('포인트가 모자라요'); else handleErr(e);
    } finally { pulling = false; renderGacha(); }
  }
  function fxOpen(h) { var m = $('#modal'); $('#modalIn').innerHTML = h; $('#modalIn').classList.add('g-modal'); m.classList.remove('hide'); m.onclick = null; }
  function fxClose() { $('#modal').classList.add('hide'); $('#modalIn').classList.remove('g-modal'); $('#modal').onclick = null; }
  function showResults(res) {
    var one = res.length === 1;
    var h = '<div class="g-res' + (one ? ' one' : '') + '">';
    res.forEach(function (r, i) {
      if (r.miss) {
        h += '<div class="g-item miss" style="animation-delay:' + (i * 80) + 'ms"><i><span>💨</span></i><b>꽝</b>' + (one ? '<div class="g-line"><div class="av g-av"></div><p>' + esc(r.line) + '</p></div>' : '') + '</div>';
        return;
      }
      var it = GACHA.byId[r.id];
      h += '<div class="g-item r-' + it.r + '" style="animation-delay:' + (i * 80) + 'ms"><i>' + itemIcon(it) + '</i><small>' + it.r + (r.dup ? ' · 중복 +' + DUP_BACK + 'P' : ' · NEW') + '</small><b>' + esc(it.name) + '</b>' +
        (one ? '<em>' + esc(it.desc) + '</em>' : '') + '</div>';
    });
    h += '</div>';
    var misses = res.filter(function (r) { return r.miss; });
    if (!one && misses.length) h += '<div class="g-line"><div class="av g-av"></div><p>' + esc(misses[0].line) + '</p></div>';
    var ssr = res.filter(function (r) { return r.id && GACHA.byId[r.id].r === 'SSR'; })[0];
    var showable = res.filter(function (r) { return r.id && GACHA.byId[r.id].type !== 'skin' && GACHA.byId[r.id].type !== 'sticker'; })[0];
    var pick = ssr || (one ? showable : null);
    h += '<div class="two">' + (pick ? '<button class="btn sub" id="gShow">' + esc(aiName()) + '에게 보여 주기</button>' : '') + '<button class="btn" id="gOk">확인</button></div>';
    fxOpen(h);
    $$('.g-av', $('#modalIn')).forEach(paintAvatar);
    if (ssr) { $('#modalIn').classList.add('ssr'); if (navigator.vibrate) navigator.vibrate([30, 40, 30]); } else $('#modalIn').classList.remove('ssr');
    $('#gOk').onclick = fxClose;
    if (pick) $('#gShow').onclick = function () { fxClose(); showToAI(pick.id); };
    $('#modal').onclick = function (e) { if (e.target === $('#modal')) fxClose(); };
  }
  async function showToAI(id) {
    var it = GACHA.byId[id]; if (!it) return;
    if (it.type === 'sticker') { goTab('tabChat'); return sendSticker(id); }
    var m = { id: uid('m'), from: 'me', text: '', card: { id: it.id, type: it.type, r: it.r, e: it.e || '', name: it.name, desc: it.desc }, at: stamp() };
    goTab('tabChat');
    store.chat.push(m); renderChat(false);
    try {
      await saveChat(function (d) { if (!d.chat.some(function (x) { return x.id === m.id; })) d.chat.push(m); }, '가챠 보여 주기');
      renderChat();
      scheduleReply();
    } catch (e) { store.chat = store.chat.filter(function (x) { return x.id !== m.id; }); renderChat(); handleErr(e); }
  }
  async function setSkin(id) {
    try { await saveChat(function (d) { gEnsure(d).skin = id || ''; }, '말풍선 꾸미기'); toast(id ? '말풍선을 바꿨어요' : '기본 말풍선으로 돌렸어요'); renderGacha(); }
    catch (e) { handleErr(e); }
  }
  function renderGacha() {
    var g = gs(), b = $('#gBody'); if (!b) return;
    $('#gPt').textContent = g.pt + 'P';
    var total = GACHA.items.length, have = GACHA.items.filter(function (it) { return g.inv[it.id]; }).length;
    var h = '<div class="g-machine"><div class="g-dome">' + ['#ff8fb1', '#ffd36e', '#8fd3ff', '#c3a6ff', '#9be3b4', '#ff6f8f', '#ffe3ec'].map(function (c, i) {
      return '<i style="background:' + c + ';left:' + [14, 44, 70, 26, 56, 8, 78][i] + '%;bottom:' + [6, 4, 10, 26, 28, 30, 30][i] + '%"></i>'; }).join('') + '</div><div class="g-base"><span>GACHA</span><b></b></div></div>' +
      '<div class="g-btns"><button class="btn" id="g1">1회 뽑기 <small>' + COST1 + 'P</small></button><button class="btn" id="g10">10회 뽑기 <small>' + COST10 + 'P</small></button></div>' +
      '<p class="g-how">출석 +10P · 기념일·생일 출석 +30P · 메시지 1개 +1P (하루 ' + MSG_PT_MAX + 'P까지) · 중복은 +' + DUP_BACK + 'P<br>꽝 15% · N 50% · R 25% · SR 8% · SSR 2% · 10회 뽑기는 R 이상 하나 보장</p>' +
      '<h3 class="g-h">도감 <small>' + have + ' / ' + total + '</small></h3>';
    KIND.forEach(function (k) {
      var list = GACHA.items.filter(function (it) { return it.type === k[0]; });
      h += '<div class="g-sec"><div class="g-sh">' + k[1] + ' <small>' + k[2] + '</small></div><div class="g-grid">';
      if (k[0] === 'skin') h += '<button class="g-cell have' + (!g.skin ? ' on' : '') + '" data-skin=""><i><span>' + (document.body.dataset.base || '🍒') + '</span></i><b>기본</b></button>';
      list.forEach(function (it) {
        var n = g.inv[it.id];
        h += n ? '<button class="g-cell have r-' + it.r + (k[0] === 'skin' && g.skin === it.id ? ' on' : '') + '" data-gid="' + esc(it.id) + '"><i>' + itemIcon(it) + '</i><b>' + esc(it.name) + '</b>' + (n > 1 ? '<u>×' + n + '</u>' : '') + '</button>'
               : '<div class="g-cell lock"><i><span>?</span></i><b>???</b></div>';
      });
      h += '</div></div>';
    });
    var mine = GACHA.items.filter(function (it) { return g.ai_inv[it.id]; });
    h += '<div class="g-sec"><div class="g-sh">🎒 ' + esc(aiName()) + '의 컬렉션 <small>' + aiName() + iga(aiName()) + ' 뽑아서 가진 것</small></div>' +
      (mine.length ? '<div class="g-grid">' + mine.map(function (it) {
        return '<div class="g-cell have r-' + it.r + '"><i>' + itemIcon(it) + '</i><b>' + esc(it.name) + '</b>' + (g.ai_inv[it.id] > 1 ? '<u>×' + g.ai_inv[it.id] + '</u>' : '') + '</div>'; }).join('') + '</div>'
        : '<p class="g-how" style="text-align:left;margin:0">아직 없어요. 대화하다 보면 가끔 ' + esc(aiName()) + iga(aiName()) + ' 직접 뽑아요.</p>') + '</div>';
    b.innerHTML = h;
    $('#g1').onclick = function () { pull(1); };
    $('#g10').onclick = function () { pull(10); };
  }
  if ($('#gBody')) $('#gBody').addEventListener('click', function (e) {
    var sk = e.target.closest('[data-skin]');
    if (sk) return setSkin('');
    var c = e.target.closest('[data-gid]'); if (!c) return;
    var it = GACHA.byId[c.dataset.gid]; if (!it) return;
    var items = [];
    if (it.type === 'skin') items.push(gs().skin === it.id ? { label: '기본 말풍선으로', fn: function () { setSkin(''); } } : { label: '💬 말풍선에 적용', fn: function () { setSkin(it.id); } });
    else if (it.type === 'sticker') items.push({ label: '🧸 채팅에서 보내기', fn: function () { showToAI(it.id); } });
    else items.push({ label: '🎁 ' + aiName() + '에게 보여 주기', fn: function () { showToAI(it.id); } });
    menu('[' + it.r + '] ' + it.name + ' — ' + it.desc, items);
  });

  async function runChat() {
    clearTimeout(sendTimer); sendTimer = null;
    if (!unanswered().length) return;
    if (directOn() && (directBusy || unanswered().every(function (r) { return r.incall; })) && !runChat.fallback) return;   // 통화는 폰에서 바로 (GitHub 와 겹치지 않게)
    var fb = runChat.fallback; runChat.fallback = false;
    var normal = function () { return unanswered().filter(function (x) { return !x.incall; }); };
    if (directOn() && !fb && normal().length) {          // ⚡ 2단계: 채팅도 폰에서 바로
      if (D_CHAT_BUSY) return;
      D_CHAT_BUSY = true; renderChat(); updateBusy();
      var ok = false;
      try { ok = await chatDirect(); }
      catch (e) { console.log('[바로 답장 실패 → GitHub]', e.message); toast('⚡ 바로 답장 실패: ' + String(e.message).replace('제미나이를 바로 부르지 못했어요 ', '').slice(0, 80) + ' → 천천히 답할게요', 4500); }
      D_CHAT_BUSY = false; renderChat(); updateBusy();
      if (ok) { if (normal().length) runChat(); return; }
    }
    renderChat();
    var r = await requestAI('chat');
    if (r !== 'success' && call && call.cid) { call.failed = true; paintCall(); }
    if (r !== 'success') toast(r === 'timeout' ? '답장이 너무 오래 걸려요. GitHub → Actions → ai 기록을 확인해 주세요' : '답장을 못 받았어요. GitHub → Actions → ai 기록을 확인해 주세요', 4500);
    else if (unanswered().length) runChat();     // 실행 중에 또 보낸 메시지가 있으면 한 번 더 (again)
  }

  // ---------------------------------------------------------------- 위 막대: 검색 · 하트 · 새로 고침
  $('#btnReload').onclick = function () { reload(); };
  function jumpTo(id) {
    closeSheet(); goTab('tabChat');
    var idx = store.chat.findIndex(function (m) { return m.id === id; });
    if (idx < 0) return;
    if (store.chat.length - idx > renderCount) { renderCount = store.chat.length - idx + 20; renderChat(true); }
    var el = list.querySelector('[data-mid="' + CSS.escape(id) + '"]');
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  }
  function resultRow(m, q) {
    var t = m.sticker ? '(이모티콘)' : m.text ? (oocStrip(m.text) || 'OOC') : '(사진)';
    var h = esc(t.length > 120 ? t.slice(0, 120) + '…' : t);
    if (q) h = h.replace(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[&<>"']/g, function (c) { return esc(c); }), 'gi'), function (x) { return '<mark>' + x + '</mark>'; });
    return '<button class="sres" data-jump="' + esc(m.id) + '"><small>' + esc((m.from === 'me' ? userName() : aiName()) + ' · ' + shortDay(m.at) + ' ' + hm(m.at)) + '</small>' + h + '</button>';
  }
  $('#btnFavs').onclick = function () {
    var favs = store.chat.filter(function (m) { return m.fav; }).reverse();
    var body = openSheet('하트 모아 보기', favs.length ? favs.map(function (m) { return resultRow(m); }).join('') : '<div class="empty" style="margin-top:30%">말풍선을 꾹 눌러 ♡ 하트를 달아 보세요</div>');
    body.onclick = function (e) { var b = e.target.closest('[data-jump]'); if (b) jumpTo(b.dataset.jump); };
  };
  $('#btnSearch').onclick = function () {
    var body = openSheet('검색', '<div class="field"><input type="text" id="sq" placeholder="찾을 말" autocomplete="off"></div><div id="sr"></div>');
    var q = $('#sq'), go = function () {
      var v = q.value.trim().toLowerCase();
      if (!v) { $('#sr').innerHTML = ''; return; }
      var hits = store.chat.filter(function (m) { return oocStrip(m.text).toLowerCase().indexOf(v) >= 0; }).reverse().slice(0, 200);
      $('#sr').innerHTML = hits.length ? hits.map(function (m) { return resultRow(m, q.value.trim()); }).join('') : '<p style="color:var(--sub);text-align:center">찾은 게 없어요</p>';
    };
    q.oninput = go; setTimeout(function () { q.focus(); }, 60);
    body.onclick = function (e) { var b = e.target.closest('[data-jump]'); if (b) jumpTo(b.dataset.jump); };
  };

  // ---------------------------------------------------------------- 편지
  var openLetter = null, lView = 'letters';
  $('#lBack').onclick = function () { openLetter = null; renderLetters(); };
  $('#lMore').onclick = function () { if (openLetter) letterMenu(openLetter); };
  function letterDates() { return Object.keys(store.letters || {}).sort().reverse(); }
  function renderLetters() {
    var body = $('#lBody');
    $('#lBack').classList.toggle('hide', !openLetter);
    $('#lMore').classList.toggle('hide', !openLetter);
    if (openLetter && store.letters[openLetter]) return renderLetter(openLetter);
    openLetter = null;
    $('#lTitle').textContent = lView === 'memo' ? '비밀 메모' : lView === 'photo' ? '사진 일기' : '편지';
    var memos = (store.memos || []).slice().reverse(), photos = photoList();
    var h = '<div class="seg lseg"><button type="button" data-lv="letters" class="' + (lView === 'letters' ? 'on' : '') + '">✉️ 편지</button>' +
      '<button type="button" data-lv="memo" class="' + (lView === 'memo' ? 'on' : '') + '">🔒 비밀 메모' + (memos.length ? ' ' + memos.length : '') + '</button>' +
      '<button type="button" data-lv="photo" class="' + (lView === 'photo' ? 'on' : '') + '">📷 사진 일기' + (photos.length ? ' ' + photos.length : '') + '</button></div>';
    if (lView === 'photo') {
      h += '<p class="memo-hint">' + esc(aiName()) + iga(aiName()) + ' 보내 준 \'지금 여기\' 사진이에요. 선톡 때 가끔 와요. 📷</p>';
      h += photos.length ? '<div class="pd-grid">' + photos.map(function (x) {
        return '<button class="pd-card" data-pid="' + esc(x.id) + '">' + sceneSVG(x.text, x.at, x.id) + '<b>' + esc(shortDay(x.at)) + '</b><span>' + esc(x.text) + '</span></button>';
      }).join('') + '</div>' : '<p class="empty" style="margin-top:20%">아직 사진 일기가 없어요<br>선톡이 올 때 가끔 사진도 같이 와요</p>';
      body.innerHTML = h;
      return;
    }
    if (lView === 'memo') {
      h += '<p class="memo-hint">' + esc(aiName()) + iga(aiName()) + ' 몰래 적어 둔 속마음이에요. 대화하다 보면 가끔 하나씩 생겨요. 🤫</p>';
      h += memos.length ? memos.map(function (x) {
        return '<div class="memo"><small>' + esc(shortDay(x.at) + ' ' + hm(x.at)) + '</small>' + linkify(esc(x.text)) + '</div>';
      }).join('') : '<p class="empty" style="margin-top:20%">아직 비밀 메모가 없어요<br>계속 이야기하다 보면 몰래 하나씩 남겨요</p>';
      $('#lBody').innerHTML = h;
      return;
    }
    var today = letterDay(), has = !!store.letters[today], writing = busyWith('letter');
    if (!has) h += '<button class="btn" id="lGet" ' + (writing ? 'disabled' : '') + '>' + (writing ? '편지 쓰는 중… (1~2분)' : '오늘 편지 받기') + '</button>';
    var ds = letterDates();
    h += '<div style="margin-top:14px">' + (ds.length ? ds.map(function (d) {
      var L = store.letters[d], n = (L.replies || []).length;
      return '<button class="lcard" data-day="' + esc(d) + '"><b>' + esc(dayLabel(d)) + '</b><span>' + esc((L.body || '').slice(0, 90)) + '</span>' + (n ? '<small>답장 ' + n + '</small>' : '') + '</button>';
    }).join('') : '<p class="empty" style="margin-top:25%">아직 받은 편지가 없어요<br>하루에 한 통 받을 수 있어요</p>') + '</div>';
    body.innerHTML = h;
    if ($('#lGet')) $('#lGet').onclick = function () { getLetter(today, false); };
  }
  function photoList() {
    var seen = {}, out = [];
    (store.photos || []).concat((store.chat || []).filter(function (r) { return r.from === 'ai' && PHOTO_RE.test((r.text || '').trim()); })
      .map(function (r) { return { id: r.id, at: r.at, text: PHOTO_RE.exec(r.text.trim())[1] }; }))
      .forEach(function (x) { if (!seen[x.id]) { seen[x.id] = 1; out.push(x); } });
    return out.sort(function (a, b) { return a.at < b.at ? 1 : -1; });
  }
  function showPhoto(id) {
    var x = photoList().filter(function (p) { return p.id === id; })[0]; if (!x) return;
    fxOpen('<div class="pd-big">' + sceneSVG(x.text, x.at, x.id) + '<small>' + esc(shortDay(x.at) + ' ' + hm(x.at)) + '</small><p>' + esc(x.text) + '</p></div><button class="btn" id="pdOk">닫기</button>');
    $('#pdOk').onclick = fxClose;
    $('#modal').onclick = function (e) { if (e.target === $('#modal')) fxClose(); };
  }
  async function getLetter(day, force) {
    var inputs = { date: day }; if (force) inputs.force = 'true';
    var p = requestAI('letter', inputs); renderLetters();
    var r = await p;
    if (r === 'success' && store.letters[day]) { openLetter = day; renderLetters(); }
    else if (r !== 'success') toast('편지를 못 받았어요. GitHub → Actions → ai 기록을 확인해 주세요', 4500);
  }
  $('#lBody').addEventListener('click', function (e) {
    var lv = e.target.closest('[data-lv]');
    if (lv) { lView = lv.dataset.lv; renderLetters(); $('#lBody').scrollTop = 0; return; }
    var pc = e.target.closest('.pd-card'); if (pc) return showPhoto(pc.dataset.pid);
    var c = e.target.closest('.lcard'); if (!c) return;
    openLetter = c.dataset.day; renderLetters(); $('#lBody').scrollTop = 0;
  });
  longPress($('#lBody'), '.lcard', function (el) { letterMenu(el.dataset.day); });
  function letterMenu(day) {
    var L = store.letters[day]; if (!L) return;
    menu(dayLabel(day) + ' 편지', [
      { label: '다시 쓰기', fn: async function () { if (await ask({ text: '이 편지를 새로 쓸까요? 지금 편지와 답장은 바뀌어요.', ok: '다시 쓰기' })) { openLetter = null; getLetter(day, true); } } },
      { label: '복사', fn: function () { copyText(L.body || ''); } },
      { label: '삭제', danger: true, fn: async function () {
        if (!(await ask({ text: '이 편지를 지울까요?', ok: '삭제', danger: true }))) return;
        try { await saveChat(function (d) { delete d.letters[day]; }, '편지 삭제'); openLetter = null; renderLetters(); } catch (e) { handleErr(e); }
      } }
    ]);
  }
  function renderLetter(day) {
    var L = store.letters[day], reps = L.replies || [];
    $('#lTitle').textContent = shortDay(day) + '의 편지';
    var aiCount = reps.filter(function (r) { return r.from === 'ai'; }).length;
    var full = aiCount >= Number(C('max_letter_replies'));
    var waiting = busyWith('reply', day);
    var lastMe = reps.length && reps[reps.length - 1].from === 'me';
    var h = '<div class="paper"><div class="date">' + esc(dayLabel(day)) + '</div>' + esc(L.body || '') + '<div class="sign">— ' + esc(aiName()) + '</div></div>';
    h += '<div class="thread">' + reps.map(function (r) {
      return '<div class="rep ' + (r.from === 'ai' ? 'ai' : '') + '"><small>' + esc((r.from === 'ai' ? aiName() : userName()) + ' · ' + shortDay(r.at) + ' ' + hm(r.at)) + '</small>' + linkify(esc(r.text)) + '</div>';
    }).join('');
    if (waiting) h += '<div class="wait">답글 쓰는 중…</div>';
    else if (lastMe && !full) h += '<div class="wait">답글이 아직 없어요 <button class="mini" id="lAgain">답글 다시 요청</button></div>';
    h += '</div>';
    if (full) h += '<div class="note">이 편지에는 답글을 더 받을 수 없어요 (한도 ' + esc(C('max_letter_replies')) + '개).</div>';
    else h += '<div class="field" style="margin-top:14px"><textarea id="lIn" placeholder="답장 쓰기"></textarea></div><button class="btn" id="lSend">답장 보내기</button>';
    $('#lBody').innerHTML = h;
    if ($('#lAgain')) $('#lAgain').onclick = function () { askReply(day); };
    if ($('#lSend')) $('#lSend').onclick = async function () {
      var t = $('#lIn').value.trim(); if (!t) return;
      $('#lSend').disabled = true;
      var r = { id: uid('r'), from: 'me', text: t, at: stamp() };
      try {
        await saveChat(function (d) { var x = d.letters[day]; if (x) { x.replies = x.replies || []; if (!x.replies.some(function (y) { return y.id === r.id; })) x.replies.push(r); } }, '편지 답장');
        askReply(day);
      } catch (e) { $('#lSend').disabled = false; handleErr(e); }
    };
  }
  async function askReply(day) {
    var p = requestAI('reply', { date: day }); renderLetters();
    var r = await p;
    if (r !== 'success') toast('답글을 못 받았어요. GitHub → Actions → ai 기록을 확인해 주세요', 4500);
  }

  // ---------------------------------------------------------------- 설정
  var orig = null, draft = null;
  function norm(c) {            // 화면에 보일 값 (비어 있으면 기본값)
    var o = clone(c || {});
    Object.keys(DEF).forEach(function (k) { if (o[k] === undefined || o[k] === null || o[k] === '') o[k] = DEF[k]; });
    if (!c || !c.ai_name) o.ai_name = '';
    if (!c || !c.user_name) o.user_name = '';
    o.prompt = Object.assign({ character: '', user: '', examples: '', rules: '', chat: '', letter: '', reply: '', photo: '' }, o.prompt || {});
    o.models = Object.assign({ main: [], light: [] }, o.models || {});
    o.think = Object.assign({ chat: 'high', letter: 'high' }, o.think || {});
    o.ai_photo = o.ai_photo || '';
    return o;
  }
  function getPath(o, p) { return p.split('.').reduce(function (a, k) { return a == null ? a : a[k]; }, o); }
  function setPath(o, p, v) { var ks = p.split('.'), last = ks.pop(); ks.forEach(function (k) { if (typeof o[k] !== 'object' || o[k] === null) o[k] = {}; o = o[k]; }); o[last] = v; }
  var FIELDS = ['ai_name', 'user_name', 'timezone', 'ai_photo', 'prompt.character', 'prompt.user', 'prompt.examples', 'prompt.rules', 'prompt.chat', 'prompt.letter', 'prompt.reply', 'prompt.photo',
    'direct_keys', 'models.main', 'models.light', 'think.chat', 'think.letter', 'temperature', 'max_bubbles', 'one_sentence', 'max_chat_replies_per_day', 'max_letter_replies',
    'memory_every', 'memory_chars', 'history', 'history_days', 'nudge_on', 'nudge_hours', 'nudge_per_day', 'push_replies', 'react_on', 'sticker_on', 'anniv_start', 'bday_user', 'bday_ai', 'memo_on', 'gacha_ai_on', 'mood_on', 'status_on', 'photo_diary_on', 'call_on', 'feed_on', 'feed_push', 'direct_mode', 'rare_words'];
  function changed() { return FIELDS.filter(function (p) { return JSON.stringify(getPath(draft, p)) !== JSON.stringify(getPath(orig, p)); }); }
  function settingsDirty() { return !!(orig && draft && changed().length); }
  function markDirty() { $('#saveBar').classList.toggle('hide', !settingsDirty()); }

  var THINK = [['off', '끄기'], ['low', '낮음'], ['medium', '보통'], ['high', '높음']];
  function ta(path, title, desc, opt) {
    opt = opt || {};
    var v = getPath(draft, path);
    return '<div class="field"><label>' + esc(title) + '<span class="count" data-count="' + path + '">' + String(v || '').length + '자</span></label>' +
      (desc ? '<div class="hint" style="margin:-2px 0 6px">' + desc + '</div>' : '') +
      '<textarea data-p="' + path + '" class="' + (opt.big ? 'big' : '') + '" placeholder="' + esc(opt.ph || '') + '">' + esc(v) + '</textarea></div>';
  }
  function txt(path, title, hint, type) {
    return '<div class="field"><label>' + esc(title) + '</label><input type="' + (type || 'text') + '" data-p="' + path + '" value="' + esc(getPath(draft, path)) + '"' +
      (type === 'number' ? ' inputmode="decimal"' : '') + '>' + (hint ? '<div class="hint">' + hint + '</div>' : '') + '</div>';
  }
  function seg(path, opts) {
    var v = String(getPath(draft, path));
    return '<div class="seg" data-seg="' + path + '">' + opts.map(function (o) { return '<button type="button" data-v="' + o[0] + '" class="' + (v === o[0] ? 'on' : '') + '">' + o[1] + '</button>'; }).join('') + '</div>';
  }
  function renderSettings() {
    orig = norm(cfg); draft = clone(orig);
    var mem = store.memory || {}, memUpto = mem.upto || '';
    var since = store.chat.filter(function (r) { return r.at > memUpto && (oocStrip(r.text) || r.img); }).length;
    var left = Math.max(0, Number(C('memory_every')) - since);
    var token = Core.token(), key = Core.keyText();
    var repo = Core.repo();
    var h = '';
    h += '<div class="sec"><h3>프로필</h3>' +
      '<div class="profile"><div class="av" id="sAv"></div><div><button class="mini" id="sAvPick">프사 고르기</button> <button class="mini" id="sAvDel">빼기</button><input type="file" id="sAvFile" accept="image/*" hidden></div></div>' +
      '<div class="two">' + txt('ai_name', 'AI 이름') + txt('user_name', 'AI가 나를 부를 이름') + '</div>' +
      txt('timezone', '시간대', '해외에 살면 바꿔 주세요. 예: America/New_York, Europe/London') + '</div>';
    h += '<div class="sec"><h3>프롬프트</h3><p class="desc"><code>{ai}</code> <code>{user}</code>는 이름으로 바뀌어요. <code>{user}이(가)</code>처럼 쓰면 조사도 맞춰져요.</p>' +
      ta('prompt.character', '캐릭터 프롬프트', '성격·관계·말투·배경 등을 통째로 붙여 넣어요.', { big: true }) +
      ta('prompt.user', '나에 대해', '{ai}이(가) 알아야 할 내 정보 (선택)') +
      ta('prompt.examples', '말투 예시', '이런 느낌으로 말했으면 하는 예시 (선택)') +
      ta('prompt.rules', '절대 규칙', '절대 하면 안 되는 것 (선택)') +
      ta('prompt.chat', '메시지 쓰는 법', '비우면 아래 회색 글자대로', { ph: PROMPT_DEF.chat }) +
      ta('prompt.letter', '편지 쓰는 법', '비우면 아래 회색 글자대로', { ph: PROMPT_DEF.letter }) +
      ta('prompt.reply', '답글 쓰는 법', '편지에 단 내 답장에 AI가 다는 답글', { ph: PROMPT_DEF.reply }) +
      ta('prompt.photo', '사진 규칙', "AI가 (사진: 설명) 카드를 보내는 규칙. 아예 안 보내게 하려면 '사진은 보내지 마.'", { ph: PROMPT_DEF.photo }) + '</div>';
    h += '<div class="sec"><h3>AI</h3><p class="desc">Google AI Studio의 모델 목록에서 이름을 복사해 넣으세요. 한 줄에 하나, 위에서부터 시도해요 (틀리거나 한도가 차면 다음 줄).</p>' +
      '<div class="field"><label>편지용 모델</label><textarea data-p="models.main" data-lines="1" placeholder="모델 이름">' + esc((draft.models.main || []).join('\n')) + '</textarea></div>' +
      '<div class="field"><div class="lab">⚡ 바로 연결 쓸 곳</div>' + seg('direct_mode', [['sns', 'SNS만'], ['all', '전부'], ['off', '끄기']]) + '<div class="hint">SNS만: 타임라인 글·답글만 폰에서 빨리 받고, 톡·전화·편지는 GitHub 로. (편지는 언제나 GitHub)</div></div>' +
      '<div class="field"><label>⚡ 폰에서 바로 부를 제미나이 키</label><textarea data-p="direct_keys" data-lines="1" placeholder="AQ.… (한 줄에 하나, 예비 키는 아랫줄)">' + esc((draft.direct_keys || []).join('\n')) + '</textarea>' +
        '<p class="hint">넣으면 전화랑 채팅 답장이 GitHub 를 거치지 않고 바로 와서 훨씬 빨라요. 열쇠로 잠가서 저장돼요. 비우면 예전처럼 GitHub 로.</p>' +
        '<p class="hint">마지막 바로 연결: ' + esc((function () { try { return localStorage.getItem('direct_last') || '아직 없음'; } catch (e) { return '-'; } })()) + '</p></div>' +
      '<div class="field"><label>메시지용 모델</label><textarea data-p="models.light" data-lines="1" placeholder="모델 이름 (메시지·답글·기억 정리)">' + esc((draft.models.light || []).join('\n')) + '</textarea></div>' +
      '<div class="field"><div class="lab">생각 단계 · 메시지</div>' + seg('think.chat', THINK) + '</div>' +
      '<div class="field"><div class="lab">생각 단계 · 편지</div>' + seg('think.letter', THINK) + '<div class="hint">높을수록 깊지만 느리고 무료 한도를 빨리 써요.</div></div>' +
      '<div class="field"><div class="lab">창의성 (temperature)</div><div class="rng"><input type="range" min="0" max="2" step="0.05" data-p="temperature" value="' + esc(draft.temperature) + '"><b id="tVal">' + esc(draft.temperature) + '</b></div></div>' +
      '<div class="field"><div class="lab">말풍선 최대 개수</div><div class="rng"><input type="range" min="1" max="8" step="1" data-p="max_bubbles" value="' + esc(draft.max_bubbles) + '"><b id="bVal">' + esc(draft.max_bubbles) + '</b></div></div>' +
      '<label class="toggle"><span>캐릭터가 가끔 비밀 메모 남기기</span><input type="checkbox" class="sw" data-p="memo_on"' + (draft.memo_on ? ' checked' : '') + '></label>' +
      '<label class="toggle"><span>화면 위에 캐릭터 기분 보이기</span><input type="checkbox" class="sw" data-p="mood_on"' + (draft.mood_on ? ' checked' : '') + '></label>' +
      '<label class="toggle"><span>캐릭터가 가끔 상태 메시지 바꾸기</span><input type="checkbox" class="sw" data-p="status_on"' + (draft.status_on ? ' checked' : '') + '></label>' +
      (TL ? '<label class="toggle"><span>타임라인에 가끔 알아서 새 글 올리기</span><input type="checkbox" class="sw" data-p="feed_on"' + (draft.feed_on ? ' checked' : '') + '></label>' +
        '<label class="toggle"><span>타임라인 알림 (새 글 · 답글)</span><input type="checkbox" class="sw" data-p="feed_push"' + (draft.feed_push ? ' checked' : '') + '></label>' +
        '<div class="note"><b>📱 타임라인은 SNS 앱에서 봐요</b><ol><li>아래 <b>연결 코드 복사</b></li><li><b>SNS 앱 열기</b> → Safari 공유 버튼 → <b>홈 화면에 추가</b></li><li>새로 생긴 아이콘으로 열고 코드 붙여넣기</li></ol>코드는 토큰이랑 열쇠가 들어 있어서 <span class="warn">아무 데도 보내지 마세요.</span></div>' +
        '<div class="two"><button class="btn sub" id="snsCode">연결 코드 복사</button><a class="btn sub" href="sns.html" target="_blank" rel="noopener">SNS 앱 열기</a></div>' : '') +
      '<label class="toggle"><span>선톡 대신 가끔 부재중 전화 · 음성 메시지 (📞 통화도)</span><input type="checkbox" class="sw" data-p="call_on"' + (draft.call_on ? ' checked' : '') + '></label>' +
      '<label class="toggle"><span>선톡 때 가끔 사진 일기 보내기</span><input type="checkbox" class="sw" data-p="photo_diary_on"' + (draft.photo_diary_on ? ' checked' : '') + '></label>' +
      '<label class="toggle"><span>캐릭터도 가끔 가챠 뽑기 (자랑하거나 선물)</span><input type="checkbox" class="sw" data-p="gacha_ai_on"' + (draft.gacha_ai_on ? ' checked' : '') + '></label>' +
      '<label class="toggle"><span>캐릭터가 가끔 이모티콘 보내기</span><input type="checkbox" class="sw" data-p="sticker_on"' + (draft.sticker_on ? ' checked' : '') + '></label>' +
      '<label class="toggle"><span>캐릭터가 가끔 내 메시지에 이모지 반응</span><input type="checkbox" class="sw" data-p="react_on"' + (draft.react_on ? ' checked' : '') + '></label>' +
      '<div class="field"><label>아껴 쓸 말 (말버릇)</label><textarea data-p="rare_words" data-lines="1" placeholder="예: 멍청아 (한 줄에 하나)">' + esc((draft.rare_words || []).join('\n')) + '</textarea><p class="hint">최근 10번 안에 썼으면 그다음엔 안 쓰게 해요. 열 번에 한 번쯤만 나와요.</p></div>' +
      '<label class="toggle"><span>말풍선 하나에 한 문장씩 끊기</span><input type="checkbox" class="sw" data-p="one_sentence"' + (draft.one_sentence ? ' checked' : '') + '></label>' +
      '<div class="two">' + txt('max_chat_replies_per_day', '하루 답장 한도', '', 'number') + txt('max_letter_replies', '편지 답글 한도', '', 'number') + '</div>' +
      '<div class="two">' + txt('memory_every', '기억 정리 주기', '메시지 N개마다', 'number') + txt('memory_chars', '기억 길이', '글자 수', 'number') + '</div>' +
      '<div class="two">' + txt('history', '읽을 대화 · 개수', '최근 N개', 'number') + txt('history_days', '읽을 대화 · 날짜', '최근 N일', 'number') + '</div></div>';
    var sp = nextSpecials();
    h += '<div class="sec"><h3>기념일</h3><p class="desc">사귄 날을 넣으면 위에 D+day가 보이고, 100일 단위·주년·생일엔 ' + esc(aiName()) + iga(aiName()) + ' 자정 무렵 먼저 축하해 줘요.</p>' +
      txt('anniv_start', '사귄 날', '그날이 1일이에요', 'date') +
      '<div class="two">' + txt('bday_user', '내 생일', '예: 10-12') + txt('bday_ai', esc(aiName()) + ' 생일', '예: 02-04') + '</div>' +
      (sp.length ? '<div class="note">다가오는 날<br>' + sp.map(function (x) { var n = daysSince(cfg.anniv_start); return '· ' + esc(x[1]) + ' — ' + (+x[0].slice(5, 7)) + '월 ' + (+x[0].slice(8, 10)) + '일'; }).join('<br>') + '</div>' : '') + '</div>';
    h += '<div class="sec" id="secPush"><h3>선톡 · 알림</h3><p class="desc">한동안 조용하면 ' + esc(aiName()) + iga(aiName()) + ' 먼저 연락해요. 매시간 한 번 확인해서 조금 늦게 올 수 있어요.</p>' +
      '<label class="toggle"><span>선톡 받기</span><input type="checkbox" class="sw" data-p="nudge_on"' + (draft.nudge_on ? ' checked' : '') + '></label>' +
      '<div class="two">' + txt('nudge_hours', '조용하면 (시간)', '이만큼 대화가 없으면', 'number') + txt('nudge_per_day', '하루 최대', '선톡 횟수', 'number') + '</div>' +
      '<label class="toggle"><span>답장 · 편지 · 답글도 알림</span><input type="checkbox" class="sw" data-p="push_replies"' + (draft.push_replies ? ' checked' : '') + '></label>' +
      '<div class="note" id="pushState">알림 상태 확인 중…</div>' +
      '<div class="two"><button class="btn" id="pushOn">이 기기에서 알림 받기</button><button class="btn sub" id="pushTest">테스트</button></div>' +
      '<button class="btn sub hide" id="pushOff">이 기기 알림 끄기</button></div>';
    h += '<div class="sec"><h3>기억</h3><p class="desc">AI가 대화를 정리해 둔 기억이에요. 직접 고칠 수 있어요. 다음 정리까지 메시지 ' + left + '개.</p>' +
      '<div class="field"><textarea id="memBox" class="big" placeholder="아직 기억이 없어요">' + esc(mem.summary || '') + '</textarea></div>' +
      '<div class="two"><button class="btn sub" id="memSave">기억 저장</button><button class="btn sub" id="memRun"' + (busyWith('memory') ? ' disabled' : '') + '>' + (busyWith('memory') ? '정리 중…' : '지금 다시 정리') + '</button></div>' +
      ((store.memory_log || []).length ? '<details><summary>지난 기억 ' + store.memory_log.length + '개</summary>' + store.memory_log.slice().reverse().map(function (x) {
        return '<div class="log"><small>' + esc(x.at ? shortDay(x.at) + ' ' + hm(x.at) : '') + '</small>' + esc(x.summary) + '</div>';
      }).join('') + '</details>' : '') + '</div>';
    h += '<div class="sec"><h3>보관함</h3><p class="desc">지난달까지의 대화는 달마다 따로 보관돼요.</p><button class="btn sub" id="arcOpen">보관함 열기</button></div>';
    h += '<div class="sec" id="secDevice"><h3>이 기기</h3>' +
      '<div class="note">저장소: <b>' + esc(repo) + '</b><br><a href="https://github.com/' + esc(repo) + '/actions" target="_blank" rel="noopener">Actions 기록 열기</a> (답장이 안 올 때 확인)</div>' +
      '<div class="field"><label>GitHub 토큰 ' + (token ? '(들어 있음)' : '<span class="warn">(없음)</span>') + '</label><div class="two"><input type="password" id="tkIn" placeholder="새 토큰 붙여 넣기" style="flex:2"><button class="mini" id="tkSave">바꾸기</button></div></div>' +
      '<button class="btn sub" id="tkDel">토큰 지우기</button>' +
      '<div class="field" style="margin-top:16px"><label>열쇠 (VAULT_KEY)</label><div class="keybox masked" id="kBox">' + esc(key || '(없음)') + '</div><div class="hint">눌러서 보기. 잃어버리면 대화를 못 열어요.</div></div>' +
      '<div class="two"><button class="btn sub" id="kCopy">열쇠 복사</button><button class="btn sub" id="kChange">열쇠 바꾸기</button></div></div>';
    $('#sBody').innerHTML = h;
    bindSettings();
    markDirty();
  }
  function bindSettings() {
    var body = $('#sBody');
    var paintS = function () {
      var el = $('#sAv'); var p = draft.ai_photo;
      el.textContent = (draft.ai_name || '?').slice(0, 1); el.style.backgroundImage = '';
      if (p) Core.imageURL(p).then(function (u) { if (u) { el.style.backgroundImage = 'url("' + u + '")'; el.textContent = ''; } }).catch(function () {});
    };
    paintS();
    $$('textarea', body).forEach(grow);
    var onField = function (e) {
      var el = e.target, p = el.dataset.p;
      if (el.tagName === 'TEXTAREA') grow(el);
      if (!p) return;
      var v;
      if (el.type === 'checkbox') v = el.checked;
      else if (el.type === 'number' || el.type === 'range') v = el.value === '' ? DEF[p] : Number(el.value);
      else if (el.dataset.lines) v = el.value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
      else v = el.value;
      setPath(draft, p, v);
      var cnt = body.querySelector('[data-count="' + p + '"]'); if (cnt) cnt.textContent = String(v || '').length + '자';
      if (p === 'temperature') $('#tVal').textContent = v;
      if (p === 'max_bubbles') $('#bVal').textContent = v;
      if (p === 'ai_name') paintS();
      markDirty();
    };
    body.addEventListener('input', onField);
    body.addEventListener('change', function (e) { if (e.target.type === 'checkbox') onField(e); });
    $$('[data-seg]', body).forEach(function (g) {
      g.addEventListener('click', function (e) {
        var b = e.target.closest('button'); if (!b) return;
        $$('button', g).forEach(function (x) { x.classList.toggle('on', x === b); });
        setPath(draft, g.dataset.seg, b.dataset.v); markDirty();
      });
    });
    $('#sAvPick').onclick = function () { $('#sAvFile').click(); };
    $('#sAvDel').onclick = function () { draft.ai_photo = ''; paintS(); markDirty(); };
    $('#sAvFile').onchange = async function (e) {
      var f = e.target.files[0]; e.target.value = ''; if (!f) return;
      toast('사진 올리는 중…', 8000);
      try { var up = await Core.uploadImage(f, 'profile'); draft.ai_photo = up.path; paintS(); markDirty(); toast('저장을 눌러야 바뀌어요'); }
      catch (er) { handleErr(er); }
    };
    $('#memSave').onclick = async function () {
      var v = $('#memBox').value;
      try {
        await saveChat(function (d) { d.memory = Object.assign({}, d.memory || {}, { summary: v, edited: true, at: stamp() }); }, '기억 수정');
        toast('기억을 저장했어요');
      } catch (e) { handleErr(e); }
    };
    $('#memRun').onclick = async function () {
      $('#memRun').disabled = true; $('#memRun').textContent = '정리 중…';
      var r = await requestAI('memory');
      toast(r === 'success' ? '기억을 다시 정리했어요' : '정리하지 못했어요. Actions 기록을 확인해 주세요', 3000);
      if (!settingsDirty()) renderSettings();
    };
    $('#arcOpen').onclick = openArchive;
    if ($('#snsCode')) $('#snsCode').onclick = function () { copyText(linkCode()); };
    $('#pushOn').onclick = function () { pushOn().catch(function (e) { handleErr(e); paintPush(); }); };
    $('#pushOff').onclick = function () { pushOff().catch(function (e) { handleErr(e); paintPush(); }); };
    $('#pushTest').onclick = pushTest;
    paintPush();
    $('#kBox').onclick = function () { $('#kBox').classList.toggle('masked'); };
    $('#kCopy').onclick = function () { if (Core.keyText()) copyText(Core.keyText()); };
    $('#kChange').onclick = async function () {
      var v = await ask({ title: '열쇠 바꾸기', input: '', ok: '확인' });
      if (v == null || !v.trim()) return;
      var old = Core.keyText(); Core.keyText(v.trim());
      try { await Core.readJSON(CONFIG, {}); toast('열쇠를 바꿨어요'); reload(true); renderSettings(); }
      catch (e) { Core.keyText(old); toast(e.code === 'badkey' ? '이 열쇠로는 열리지 않아요' : errText(e), 3500); }
    };
    $('#tkSave').onclick = async function () {
      var v = $('#tkIn').value.trim(); if (!v) return;
      var old = Core.token(); Core.token(v);
      try { await Core.api(''); toast('토큰을 바꿨어요'); renderSettings(); }
      catch (e) { Core.token(old); toast(errText(e), 4000); }
    };
    $('#tkDel').onclick = async function () {
      if (!(await ask({ text: '이 기기에서 토큰을 지울까요? 다시 쓰려면 토큰을 넣어야 해요.', ok: '지우기', danger: true }))) return;
      Core.token(''); location.reload();
    };
  }

  // ---------------------------------------------------------------- 폰 알림 (웹 푸시)
  //   열쇠쌍(VAPID)은 처음 켤 때 이 기기에서 만들어 config 에 암호화해 저장 → 봇이 그걸로 알림을 보냄
  function toB64u(buf) { var u = new Uint8Array(buf), s = ''; for (var i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function fromB64u(s) { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  function isIOS() { return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
  function standalone() { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; }
  function pushSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
  function deviceName() { var u = navigator.userAgent; return /iphone/i.test(u) ? 'iPhone' : /ipad/i.test(u) ? 'iPad' : /android/i.test(u) ? 'Android' : /mac/i.test(u) ? 'Mac' : /windows/i.test(u) ? 'Windows' : '기기'; }
  async function pushStatus() {
    if (!pushSupported()) return isIOS() && !standalone() ? 'ios-tab' : 'unsupported';
    if (Notification.permission === 'denied') return 'denied';
    var reg = await navigator.serviceWorker.getRegistration();
    var sub = reg && await reg.pushManager.getSubscription();
    return sub ? 'on' : 'off';
  }
  async function paintPush() {
    var el = $('#pushState'); if (!el) return;
    var st = 'off'; try { st = await pushStatus(); } catch (e) {}
    var msg = {
      'on': '🔔 이 기기에서 알림을 받고 있어요.',
      'off': '이 기기는 아직 알림을 안 받아요. 아래 버튼을 눌러 켜 주세요.',
      'denied': '알림이 막혀 있어요. 폰 설정에서 이 앱의 알림을 허용해 주세요.',
      'ios-tab': '아이폰은 <b>홈 화면에 추가한 앱</b>에서만 알림을 받을 수 있어요.<br>Safari 아래 공유 버튼 → <b>홈 화면에 추가</b> → 그 아이콘으로 열고 다시 눌러 주세요.',
      'unsupported': '이 브라우저는 알림을 지원하지 않아요.'
    }[st];
    el.innerHTML = msg;
    $('#pushOn').classList.toggle('hide', st === 'on');
    $('#pushOff').classList.toggle('hide', st !== 'on');
  }
  async function pushOn() {
    if (isIOS() && !standalone()) { toast('홈 화면에 추가한 앱에서 열어야 알림을 받을 수 있어요', 4000); return paintPush(); }
    if (!pushSupported()) return toast('이 브라우저는 알림을 지원하지 않아요');
    var perm = await Notification.requestPermission();
    if (perm !== 'granted') { toast('알림을 허용해야 받을 수 있어요'); return paintPush(); }
    var pb = $('#pushOn'); if (pb) { pb.disabled = true; pb.textContent = '켜는 중…'; }
    try {
      var reg = await navigator.serviceWorker.register('sw.js'); await navigator.serviceWorker.ready;
      var v = cfg.push_vapid;
      if (!v || !v.public || !v.private_pem) {
        var kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
        var pkcs8 = btoa(String.fromCharCode.apply(null, new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey))));
        var nv = { public: toB64u(await crypto.subtle.exportKey('raw', kp.publicKey)),
                   private_pem: '-----BEGIN PRIVATE KEY-----\n' + pkcs8.match(/.{1,64}/g).join('\n') + '\n-----END PRIVATE KEY-----\n' };
        var saved = await track(Core.modifyJSON(CONFIG, {}, function (d) { if (!d.push_vapid || !d.push_vapid.public) d.push_vapid = nv; }, '알림 키'));
        cfg = saved || cfg; v = cfg.push_vapid;
      }
      var sub = await reg.pushManager.getSubscription();
      if (sub) {
        var cur = sub.options && sub.options.applicationServerKey;
        if (!cur || toB64u(cur) !== v.public) { await sub.unsubscribe(); sub = null; }
      }
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64u(v.public) });
      var j = sub.toJSON();
      await track(Core.modifyJSON(PUSHF, { subs: [] }, function (d) {
        d.subs = (d.subs || []).filter(function (x) { return x.endpoint !== j.endpoint; });
        d.subs.push({ endpoint: j.endpoint, keys: j.keys, device: deviceName(), app: SNS ? 'sns' : 'chat', at: stamp() });
        d.subs = d.subs.slice(-10);
      }, '알림 기기'));
      toast('이 기기에서 알림을 받아요 🔔');
    } finally { if (pb) { pb.disabled = false; pb.textContent = '이 기기에서 알림 받기'; } paintPush(); }
  }
  async function pushOff() {
    var reg = await navigator.serviceWorker.getRegistration();
    var sub = reg && await reg.pushManager.getSubscription();
    if (!sub) return paintPush();
    var ep = sub.endpoint;
    await sub.unsubscribe();
    await track(Core.modifyJSON(PUSHF, { subs: [] }, function (d) { d.subs = (d.subs || []).filter(function (x) { return x.endpoint !== ep; }); }, '알림 끄기'));
    toast('이 기기 알림을 껐어요'); paintPush();
  }
  async function pushTest() {
    var reg = 'serviceWorker' in navigator && await navigator.serviceWorker.getRegistration();
    if (!reg || !('Notification' in window) || Notification.permission !== 'granted') return toast('먼저 알림을 켜 주세요');
    reg.showNotification(aiName(), { body: '알림 테스트예요 🔔', icon: 'icon-192.png', tag: 'test' });
  }

  function grow(t) { t.style.height = 'auto'; t.style.height = (t.scrollHeight + 2) + 'px'; }
  $('#btnRevert').onclick = function () { renderSettings(); toast('되돌렸어요'); };
  $('#btnSave').onclick = async function () {
    ['bday_user', 'bday_ai'].forEach(function (k) { if (draft[k] && mmdd(draft[k])) draft[k] = mmdd(draft[k]); });
    var ch = changed(); if (!ch.length) return;
    if ((draft.bday_user && !mmdd(draft.bday_user)) || (draft.bday_ai && !mmdd(draft.bday_ai))) return toast('생일은 10-12 처럼 월-일로 넣어 주세요');
    if (ch.indexOf('timezone') >= 0) {
      draft.timezone = String(draft.timezone || '').trim() || 'Asia/Seoul';
      try { new Intl.DateTimeFormat('ko-KR', { timeZone: draft.timezone }); } catch (e) { return toast('시간대 이름이 틀렸어요. 예: Asia/Seoul'); }
    }
    var btn = $('#btnSave'); btn.disabled = true; btn.textContent = '저장 중…';
    try {
      var saved = await track(Core.modifyJSON(CONFIG, {}, function (d) { ch.forEach(function (p) { setPath(d, p, clone(getPath(draft, p) === undefined ? null : getPath(draft, p))); }); }, '설정'));
      cfg = saved || cfg; applyProfile(); renderSettings(); renderChat(); toast('저장했어요');
    } catch (e) { handleErr(e); }
    finally { btn.disabled = false; btn.textContent = '저장'; }
  };

  // ---------------------------------------------------------------- 보관함 (읽기 전용)
  async function openArchive() {
    var body = openSheet('보관함', '<p style="color:var(--sub)">불러오는 중…</p>');
    try {
      var files = [];
      try { files = await Core.api('/contents/data/archive'); } catch (e) { if (e.status !== 404) throw e; }
      files = (files || []).filter(function (f) { return /^chat-\d{4}-\d{2}\.json$/.test(f.name); }).map(function (f) { return f.name; }).sort().reverse();
      body.innerHTML = files.length ? files.map(function (n) {
        var m = n.slice(5, 12); return '<button class="list-btn" data-f="' + esc(n) + '">' + (+m.slice(0, 4)) + '년 ' + (+m.slice(5, 7)) + '월<small>' + esc(n) + '</small></button>';
      }).join('') : '<p class="empty" style="margin-top:30%">아직 보관된 달이 없어요<br>달이 바뀌면 지난달 대화가 여기로 와요</p>';
      body.onclick = async function (e) {
        var b = e.target.closest('[data-f]'); if (!b) return;
        var name = b.dataset.f, m = name.slice(5, 12);
        openSheet((+m.slice(5, 7)) + '월 대화', '<p style="color:var(--sub)">불러오는 중…</p>');
        try {
          var a = (await Core.readJSON('data/archive/' + name, { chat: [] })).data;
          var rows = (a.chat || []).slice().sort(function (x, y) { return x.at < y.at ? -1 : 1; });
          var sb = $('#shBody'); sb.style.background = 'var(--bg)';
          sb.innerHTML = rows.length ? bubblesHTML(rows) : '<p>비어 있어요</p>';
          $$('.av:not(.blank)', sb).forEach(paintAvatar); loadImages(sb);
          sb.onclick = function (ev) { var im = ev.target.closest('img[data-img]'); if (im && im.src) showImage(im.src); };
        } catch (er) { handleErr(er); }
      };
    } catch (e) { handleErr(e); closeSheet(); }
  }
  $('#shClose').addEventListener('click', function () { $('#shBody').style.background = ''; });

  // ---------------------------------------------------------------- SNS 앱 연결 코드 (토큰 + 열쇠)
  function linkCode() { return 'SNS1.' + btoa(JSON.stringify({ t: Core.token(), k: Core.keyText() })); }
  function readCode(v) {
    var m = /SNS1\.([A-Za-z0-9+/=]+)/.exec(String(v || '').replace(/\s+/g, ''));
    try { var o = m && JSON.parse(atob(m[1])); return o && o.t && o.k ? o : null; } catch (e) { return null; }
  }
  // SNS 앱 설정 (⚙️): 알림 · 계정별 프사
  function openSnsSet() {
    var el = $('#snsSet');
    if (!el) {
      el = document.createElement('div'); el.id = 'snsSet'; el.className = 'sns-set';
      el.addEventListener('click', async function (e) {
        if (e.target === el || e.target.closest('[data-close]')) return el.remove();
        if (e.target.closest('[data-bell]')) return snsBell().then(paintSnsSet);
        var b = e.target.closest('[data-avpic]');
        if (b) { var fi = document.createElement('input'); fi.type = 'file'; fi.accept = 'image/*'; var who = b.dataset.avpic; fi.onchange = function () { if (fi.files[0]) setTlAvatar(who, fi.files[0]); }; fi.click(); return; }
        b = e.target.closest('[data-avdel]'); if (b) return setTlAvatar(b.dataset.avdel, null);
        if (e.target.closest('[data-wallpic]')) { var wf = document.createElement('input'); wf.type = 'file'; wf.accept = 'image/*'; wf.onchange = function () { if (wf.files[0]) setPhWall(wf.files[0]); }; wf.click(); return; }
        if (e.target.closest('[data-walldel]')) return setPhWall(null);
        var dp = e.target.closest('[data-dockpick]');
        if (dp) {
          var k = dp.dataset.dockpick, cur = phDock().slice(), i = cur.indexOf(k);
          if (i >= 0) cur.splice(i, 1); else { if (cur.length >= 4) return toast('독에는 4개까지예요. 하나 빼고 넣어 주세요', 2500); cur.push(k); }
          if (!cur.length) return toast('하나는 남겨 주세요');
          store.phone = store.phone || {}; store.phone.dock = cur; store.phone.dock_v2 = true; paintSnsSet(); if ($('#phHome') && !$('#phHome').hidden) phHome();
          saveChat(function (d) { d.phone = d.phone || {}; d.phone.dock = cur; d.phone.dock_v2 = true; }, '독 바꾸기').catch(handleErr);
          return;
        }
        if (e.target.closest('[data-nmsave]')) return saveTlNames();
        if (e.target.closest('[data-frsave]')) return saveFriends();
        if (e.target.closest('[data-frnow]')) return frAutoPosts(true);
        if (e.target.closest('[data-fradd]')) { FR_EXTRA++; var keep = snsFrDraft(); await paintSnsSet(); snsFrDraft(keep); var tx = $$('#snsSet [data-frn]'); if (tx.length) tx[tx.length - 1].focus(); return; }
      });
      document.body.appendChild(el);
    }
    paintSnsSet();
  }
  async function paintSnsSet() {
    var el = $('#snsSet'); if (!el) return;
    var st = 'off'; try { st = await pushStatus(); } catch (e) {}
    var lab = { official: '🌐 공계', secret: '🔒 비계', mine: '💗 내 계정' };
    el.innerHTML = '<div class="sns-card"><div class="sns-hd"><b>설정</b><button class="ico" data-close="1" aria-label="닫기">✕</button></div>' +
      '<div class="sns-sec"><div class="sns-lab">알림</div><button class="sns-row" data-bell="1"><span>🔔 타임라인 알림</span><em>' + (st === 'on' ? '켜짐 · 누르면 끄기' : '꺼짐 · 누르면 켜기') + '</em></button></div>' +
      (SNS && PH_ICON ? '<div class="sns-sec"><div class="sns-lab">아래 독 (최대 4개, 누른 순서대로)</div><div class="ph-dockpick">' + PH_GRID.concat(PH_DOCK).map(function (k) {
        var i = phDock().indexOf(k); return '<button data-dockpick="' + k + '" class="' + (i >= 0 ? 'on' : '') + '">' + (i >= 0 ? '<em>' + (i + 1) + '</em>' : '') + PH_ICON[k].name + '</button>'; }).join('') + '</div></div>' : '') +
      '<div class="sns-sec"><div class="sns-lab">폰 배경화면</div><div class="sns-av"><div class="sns-nm"><b>🖼️ 배경화면</b><span>' + (cfg.ph_wall ? '내 사진' : '기본') + '</span></div><button class="tl-pbtn" data-wallpic="1">📷 바꾸기</button>' + (cfg.ph_wall ? '<button class="tl-pbtn" data-walldel="1">기본</button>' : '') + '</div></div>' +
      '<div class="sns-sec"><div class="sns-lab">프로필 사진</div>' + ['official', 'secret', 'mine'].map(function (k) {
        return '<div class="sns-av">' + tlAv(k) + '<div class="sns-nm"><b>' + lab[k] + '</b><span>' + esc(acc(k).handle || '') + '</span></div>' +
          '<button class="tl-pbtn" data-avpic="' + k + '">📷 바꾸기</button>' + (cfg['tl_av_' + k] ? '<button class="tl-pbtn" data-avdel="' + k + '">기본</button>' : '') + '</div>';
      }).join('') + '</div>' +
      '<div class="sns-sec"><div class="sns-lab">이름 · 아이디</div>' + ['official', 'secret', 'mine'].map(function (k) {
        var a = acc(k);
        return '<div class="sns-ed"><b>' + lab[k] + '</b><input data-nm="' + k + '" value="' + esc(a.name || '') + '" placeholder="이름"><input data-hd="' + k + '" value="' + esc(a.handle || '') + '" placeholder="@아이디" autocapitalize="off" autocomplete="off"></div>';
      }).join('') + '<button class="btn" data-nmsave="1">이름 · 아이디 저장</button></div>' + frSetHTML() + '</div>';
    $$('#snsSet [data-ai]').forEach(paintAvatar);
  }
  function frSetHTML() {
    var f = cfg.tl_friends || {}, ls = f.list || [], fl = tlFollow(), u = cfg.user_name || '나';
    var ck = function (k, on, t) { return '<label class="sns-ck"><input type="checkbox" data-' + k + (on ? ' checked' : '') + '> ' + t + '</label>'; };
    return '<div class="sns-sec"><div class="sns-lab">🤝 맞팔</div>' + ck('flom', fl.om, '🌐 세가 공계 ↔ 💗 내 계정') + ck('flsm', fl.sm, '🔒 세가 비계 ↔ 💗 내 계정') + '</div>' +
      '<div class="sns-sec"><div class="sns-lab">👥 친구네 페어</div><p class="sns-hint">친구한테 받은 캐릭터 소개를 그대로 붙여 넣어 주세요. 가끔 글을 올리고, 세가도 아는 사이가 돼요.</p>' +
      '<textarea data-frabout rows="6" placeholder="둘의 이름, 성격, 관계, 말투…">' + esc(f.about || '') + '</textarea>' +
      frSlots().map(function (id, i) {
        var x = ls.filter(function (y) { return y.id === id; })[0] || {};
        return '<div class="sns-fr"><div class="sns-av">' + (String(x.name || '').trim() ? tlAv(id) : '<i class="tl-av frd">' + (i + 1) + '</i>') + '<div class="sns-nm"><b>친구 ' + (i + 1) + '</b><span>' + esc(x.handle ? '@' + hNorm(x.handle) : '') + '</span></div>' +
          (String(x.name || '').trim() ? '<button class="tl-pbtn" data-avpic="' + id + '">📷</button>' + (cfg['tl_av_' + id] ? '<button class="tl-pbtn" data-avdel="' + id + '">기본</button>' : '') : '') + '</div>' +
          '<div class="sns-ed"><input data-frn="' + id + '" value="' + esc(x.name || '') + '" placeholder="이름"><input data-frh="' + id + '" value="' + esc(x.handle ? '@' + hNorm(x.handle) : '') + '" placeholder="@아이디" autocapitalize="off" autocomplete="off"></div>' +
          '<div class="sns-kind">계정 종류 <select data-frk="' + id + '">' + [['pub', '🌐 공계'], ['ver', '✔️ 공계 (인증 배지)'], ['sec', '🔒 비계 (비공개)']].map(function (o) { return '<option value="' + o[0] + '"' + ((x.kind || 'pub') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></div>' +
          ck('fro="' + id + '"', x.f_off, '🌐 세가 공계와 맞팔') + ck('frs="' + id + '"', x.f_sec, '🔒 세가 비계와 맞팔') + ck('frm="' + id + '"', x.f_mine, '💗 내 계정과 맞팔') +
          '<textarea data-frab="' + id + '" rows="2" placeholder="(선택) 이 친구만의 소개 — 다른 커플이면 여기에">' + esc(x.about || '') + '</textarea></div>';
      }).join('') + (frSlots().length < 8 ? '<button class="btn ghost" data-fradd="1">＋ 친구 칸 추가</button>' : '') + '<button class="btn" data-frsave="1">친구 · 맞팔 저장</button><button class="btn ghost" data-frnow="1">👥 친구네 지금 글 올리기</button></div>';
  }
  var FR_EXTRA = 0;
  function frSlots() {             // 채운 칸 + 빈 칸 (최대 8칸)
    var have = frList().map(function (f) { return f.id; }), n = Math.min(8, Math.max(2, have.length + 1, have.reduce(function (m, id) { return Math.max(m, +id.slice(2)); }, 0)) + FR_EXTRA);
    var out = []; for (var i = 1; i <= n; i++) out.push('fr' + i); return out;
  }
  async function saveFriends() {
    var q = function (sel) { return $('#snsSet ' + sel); };
    var v = { about: q('[data-frabout]').value.trim().slice(0, 3000), list: $$('#snsSet [data-frn]').map(function (el) { return el.dataset.frn; }).map(function (id) {
      return { id: id, name: q('[data-frn="' + id + '"]').value.trim().slice(0, 30), about: (q('[data-frab="' + id + '"]') || {}).value ? q('[data-frab="' + id + '"]').value.trim().slice(0, 1200) : '', handle: q('[data-frh="' + id + '"]').value.trim().replace(/^@+/, '').replace(/[^0-9A-Za-z_.]/g, '').slice(0, 24), kind: (q('[data-frk="' + id + '"]') || {}).value || 'pub', f_off: q('[data-fro="' + id + '"]').checked, f_sec: q('[data-frs="' + id + '"]').checked, f_mine: q('[data-frm="' + id + '"]').checked };
    }).filter(function (x) { return x.name; }) };
    var fl = { om: q('[data-flom]').checked, sm: q('[data-flsm]').checked };
    try {
      await track(Core.modifyJSON(CONFIG, {}, function (d) { d.tl_friends = v; d.tl_follow = fl; }, 'SNS 친구 · 맞팔'));
      cfg.tl_friends = v; cfg.tl_follow = fl; toast('저장했어요 🤝'); renderFeed(); paintSnsSet();
    } catch (e) { handleErr(e); }
  }
  function snsFrDraft(put) {       // 칸 추가할 때 적던 내용 지키기
    var els = $$('#snsSet [data-frabout], #snsSet [data-frn], #snsSet [data-frh], #snsSet [data-frab], #snsSet [data-frk], #snsSet .sns-ck input');
    var key = function (el) { return Array.prototype.map.call(el.attributes, function (a) { return /^data-/.test(a.name) ? a.name + '=' + a.value : ''; }).join(''); };
    if (!put) { var o = {}; els.forEach(function (el) { o[key(el)] = el.type === 'checkbox' ? el.checked : el.value; }); return o; }
    els.forEach(function (el) { var k = key(el); if (k in put) { if (el.type === 'checkbox') el.checked = put[k]; else el.value = put[k]; } });
  }
  async function saveTlNames() {
    var v = {};
    ['official', 'secret', 'mine'].forEach(function (k) {
      var n = $('#snsSet [data-nm="' + k + '"]').value.trim(), h = $('#snsSet [data-hd="' + k + '"]').value.trim().replace(/^@+/, '').replace(/[^0-9A-Za-z_.]/g, '');
      v[k] = { name: n, handle: h ? '@' + h : '' };
    });
    try {
      await track(Core.modifyJSON(CONFIG, {}, function (d) { d.tl_names = v; }, 'SNS 이름·아이디'));
      cfg.tl_names = v; toast('바꿨어요 💗'); renderFeed(); paintSnsSet();
    } catch (e) { handleErr(e); }
  }
  async function snsBell() {
    var st = 'off'; try { st = await pushStatus(); } catch (e) {}
    if (st === 'on') {
      if (await ask({ title: '알림 끄기', text: '이 앱에서 타임라인 알림을 그만 받을까요?', ok: '끄기' })) pushOff().catch(handleErr);
      return;
    }
    if (st === 'ios-tab') return toast('홈 화면에 추가한 SNS 앱에서 눌러 주세요', 3500);
    if (st === 'denied') return toast('폰 설정에서 이 앱 알림을 허용해 주세요', 3500);
    pushOn().catch(handleErr);
  }

  // ---------------------------------------------------------------- 설치 마법사
  function steps(n) { return '<div class="steps">' + [1, 2, 3].map(function (i) { return '<i class="' + (i <= n ? 'on' : '') + '"></i>'; }).join('') + '</div>'; }
  function showSetup(h) { $('#setupIn').innerHTML = h; $('#setup').classList.remove('hide'); $('#setup').scrollTop = 0; }
  function hideSetup() { $('#setup').classList.add('hide'); }
  function startSetup() { if (!Core.token()) setupToken(); else setupKey(); }
  function setupToken(msg) {
    showSetup(steps(1) + (SNS ? '<h1>SNS 앱 연결</h1><p>메신저 앱 <b>설정 → 연결 코드 복사</b>로 받은 코드를 붙여 넣어 주세요.</p>' +
      '<div class="field"><input type="password" id="suCode" placeholder="SNS1.…" autocapitalize="off" autocomplete="off"></div><button class="btn" id="suCodeGo">연결</button><p class="desc" style="margin-top:22px">코드가 없으면 아래에서 직접 넣어도 돼요.</p>' : '') + '<h1>GitHub 토큰</h1><p>이 사이트가 저장소(' + esc(Core.repo()) + ')에 대화를 읽고 쓸 수 있게 토큰을 넣어 주세요. 토큰은 이 기기에만 저장돼요.</p>' +
      '<div class="field"><input type="password" id="suTk" placeholder="github_pat_..." autocapitalize="off" autocomplete="off"></div>' +
      '<div class="note"><b>만드는 법</b>: GitHub 프사 → Settings → Developer settings → Personal access tokens → <b>Fine-grained tokens</b> → Generate new token<ul>' +
      '<li>Repository access: <b>Only select repositories</b> → 이 저장소</li><li>Repository permissions: <b>Contents</b>와 <b>Actions</b>를 <b>Read and write</b></li><li>Generate → 복사 (다시 안 보여 줘요)</li></ul></div>' +
      (msg ? '<div class="note warn">' + esc(msg) + '</div>' : '') + '<button class="btn" id="suGo">확인</button>');
    if ($('#suCodeGo')) $('#suCodeGo').onclick = async function () {
      var c = readCode($('#suCode').value);
      if (!c) return toast('코드가 맞지 않아요. 다시 복사해 주세요', 3000);
      $('#suCodeGo').disabled = true; $('#suCodeGo').textContent = '연결 중…';
      Core.token(c.t); Core.keyText(c.k);
      try { await Core.readJSON(CONFIG, {}); hideSetup(); boot(); toast('연결됐어요 💗'); }
      catch (e) { Core.token(''); Core.keyText(''); setupToken(e.code === 'badkey' ? '코드 속 열쇠가 맞지 않아요.' : errText(e)); }
    };
    $('#suGo').onclick = async function () {
      var v = $('#suTk').value.trim(); if (!v) return;
      $('#suGo').disabled = true; $('#suGo').textContent = '확인 중…';
      Core.token(v);
      try { await Core.api(''); setupKey(); }
      catch (e) { Core.token(''); setupToken(errText(e)); }
    };
  }
  async function setupKey(msg) {
    var exists = false;
    try { await Core.api('/contents/' + CONFIG); exists = true; }
    catch (e) { if (e.status !== 404) { if (e.status === 401) { Core.token(''); return setupToken('토큰이 틀렸거나 만료됐어요.'); } return setupToken(errText(e)); } }
    if (exists) {
      showSetup(steps(2) + '<h1>열쇠 붙여넣기</h1><p>이미 쓰고 있는 저장소예요. 처음 만들 때 받은 열쇠(VAULT_KEY)를 넣어 주세요.</p>' +
        '<div class="field"><input type="text" id="suKey" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="열쇠"></div>' +
        (msg ? '<div class="note warn">' + esc(msg) + '</div>' : '') + '<button class="btn" id="suGo">열기</button>');
      $('#suGo').onclick = async function () {
        var k = $('#suKey').value.trim(); if (!k) return;
        Core.keyText(k);
        try { await Core.readJSON(CONFIG, {}); hideSetup(); boot(); }
        catch (e) { Core.keyText(''); setupKey(e.code === 'badkey' ? '열쇠가 맞지 않아요. 다시 확인해 주세요.' : errText(e)); }
      };
      return;
    }
    var key = Core.newKey();
    showSetup(steps(2) + '<h1>새 열쇠 만들기</h1><p>대화·설정·사진은 전부 이 열쇠로 잠겨요. <span class="warn">잃어버리면 대화를 못 엽니다.</span></p>' +
      '<div class="keybox">' + esc(key) + '</div><button class="btn sub" id="suCopy">열쇠 복사</button>' +
      '<div class="note"><ol><li>저장소 <b>Settings → Secrets and variables → Actions → New repository secret</b> (<a href="https://github.com/' + esc(Core.repo()) + '/settings/secrets/actions/new" target="_blank" rel="noopener">바로 열기</a>)</li>' +
      '<li>Name: <code>VAULT_KEY</code> · Secret: 위 열쇠 → Add secret</li><li>메모장 등에 따로 보관</li></ol>' +
      'Gemini 키도 같은 곳에 <code>GEMINI_API_KEY</code>로 넣어 주세요. (다른 프로젝트 키는 <code>GEMINI_API_KEY_2</code> ~ <code>_4</code>)</div>' +
      '<label class="toggle"><span>VAULT_KEY 넣고, 메모장에도 저장했어요</span><input type="checkbox" class="sw" id="suOk"></label>' +
      '<button class="btn" id="suGo" disabled>다음</button>');
    $('#suCopy').onclick = function () { copyText(key); };
    $('#suOk').onchange = function (e) { $('#suGo').disabled = !e.target.checked; };
    $('#suGo').onclick = function () {
      Core.keyText(key);
      showSetup(steps(3) + '<h1>거의 다 됐어요</h1><p>설정에서 이름·프롬프트·모델 이름을 저장하면 대화를 시작할 수 있어요.</p>' +
        '<div class="note"><b>홈 화면에 추가하면 앱처럼 써요</b><ul><li>아이폰: Safari 아래 공유 버튼 → 홈 화면에 추가</li><li>안드로이드: 크롬 ⋮ → 홈 화면에 추가</li></ul></div>' +
        '<button class="btn" id="suGo">설정으로</button>');
      $('#suGo').onclick = async function () { hideSetup(); await boot(); goTab('tabSettings'); };
    };
  }

  // ---------------------------------------------------------------- 시작
  var lastVis = 0, bgSent = 0;
  // 앱을 내리면 폰은 잠들어서 '바로 답장'을 못 끝냄 → 답 못 받은 톡이 있으면 GitHub 에 맡겨 둠 (돌아와서 둘 다 답해도 하나만 남음)
  function handOff() {
    if (!Core.token() || Date.now() - bgSent < 60000) return;
    var waitingMsg = unanswered().some(function (r) { return !r.incall; });
    var waitingFeed = TL && (store.feed || []).some(waitingOn);
    if (!waitingMsg && !waitingFeed) return;
    if (waitingMsg && (sendTimer || D_CHAT_BUSY || !busyWith('chat'))) { clearTimeout(sendTimer); sendTimer = null; Core.dispatchNow('chat'); bgSent = Date.now(); }
    if (waitingFeed && !busyWith('feed') && !directOn('feed')) { Core.dispatchNow('feed'); bgSent = Date.now(); }     // SNS 를 앱 키로 쓰면 GitHub 에 안 맡김
  }
  window.addEventListener('pagehide', handOff);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return handOff();
    if (!Core.token() || !Core.keyText() || AI.running) return;
    if (Date.now() - lastVis < 3000) return; lastVis = Date.now();
    reload(true);
  });
  function makeTouchIcon() {
    try {
      var c = document.createElement('canvas'); c.width = c.height = 180; var x = c.getContext('2d');
      x.fillStyle = '#ff8db4'; x.fillRect(0, 0, 180, 180); x.fillStyle = '#ffffff';
      x.beginPath(); x.ellipse(90, 84, 58, 46, 0, 0, Math.PI * 2); x.fill();
      x.beginPath(); x.moveTo(60, 116); x.lineTo(50, 142); x.lineTo(84, 124); x.fill();
      $('#touchIcon').href = c.toDataURL('image/png');
    } catch (e) {}
  }
  async function boot() {
    if (!Core.token() || !Core.keyText()) return startSetup();
    try { await loadAll(); }
    catch (e) {
      if (e.code === 'badkey') { Core.keyText(''); return setupKey('이 기기의 열쇠가 맞지 않아요. 다시 넣어 주세요.'); }
      if (e.status === 401) { Core.token(''); return setupToken('토큰이 틀렸거나 만료됐어요. 새 토큰을 넣어 주세요.'); }
      handleErr(e);
    }
    renderChat(false);
  }
  autosize();
  if (SNS) phInit();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});
  boot();
})();
