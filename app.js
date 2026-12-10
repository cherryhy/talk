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
    sticker_on: true, anniv_start: '', bday_user: '', bday_ai: '', memo_on: true, gacha_ai_on: true
  };
  var PUSHF = 'data/push.json';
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
  function busyWith(mode, date) {
    var all = (AI.running ? [AI.running] : []).concat(AI.queue);
    return all.some(function (j) { return j.mode === mode && (!date || j.inputs.date === date); });
  }
  function updateBusy() {
    var s = '';
    if (busyWith('chat')) s = '입력 중…';
    else if (busyWith('letter')) s = '편지 쓰는 중…';
    else if (busyWith('reply')) s = '답글 쓰는 중…';
    else if (busyWith('memory')) s = '기억 정리 중…';
    $('#hSub').textContent = s || ddayText();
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
    var photo = !me && PHOTO_RE.exec((m.text || '').trim());
    if (m.sticker) parts.push('<img class="stk" src="stickers/' + esc(m.sticker) + '.svg" alt="이모티콘">');
    else if (m.card) parts.push(cardHTML(m.card));
    else if (photo) parts.push('<div class="photo"><i>📷</i><span>' + esc(photo[1]) + '</span></div>');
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
    return store.chat.filter(function (r) { return r.from === 'me' && r.at > upto && (oocStrip(r.text) || r.img || r.sticker || r.card); });
  }
  function renderChat(keepPos) {
    var atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
    var prevH = list.scrollHeight, prevTop = list.scrollTop;
    var all = store.chat;
    var start = Math.max(0, all.length - renderCount);
    var rows = all.slice(start);
    var pend = unanswered();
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
  var input = $('#input'), attached = null, sendTimer = null;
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
      clearTimeout(sendTimer);
      sendTimer = setTimeout(runChat, 4000);                                          // 4초 더 안 보내면 답장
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
      clearTimeout(sendTimer); sendTimer = setTimeout(runChat, 4000);
    } catch (e) { store.chat = store.chat.filter(function (x) { return x.id !== m.id; }); renderChat(); handleErr(e); }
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
    if ($('#tabGacha').classList.contains('on')) renderGacha();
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
      clearTimeout(sendTimer); sendTimer = setTimeout(runChat, 4000);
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
  $('#gBody').addEventListener('click', function (e) {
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
    clearTimeout(sendTimer);
    if (!unanswered().length) return;
    renderChat();
    var r = await requestAI('chat');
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
    $('#lTitle').textContent = lView === 'memo' ? '비밀 메모' : '편지';
    var memos = (store.memos || []).slice().reverse();
    var h = '<div class="seg lseg"><button type="button" data-lv="letters" class="' + (lView === 'letters' ? 'on' : '') + '">✉️ 편지</button>' +
      '<button type="button" data-lv="memo" class="' + (lView === 'memo' ? 'on' : '') + '">🔒 비밀 메모' + (memos.length ? ' ' + memos.length : '') + '</button></div>';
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
    'models.main', 'models.light', 'think.chat', 'think.letter', 'temperature', 'max_bubbles', 'one_sentence', 'max_chat_replies_per_day', 'max_letter_replies',
    'memory_every', 'memory_chars', 'history', 'history_days', 'nudge_on', 'nudge_hours', 'nudge_per_day', 'push_replies', 'react_on', 'sticker_on', 'anniv_start', 'bday_user', 'bday_ai', 'memo_on', 'gacha_ai_on'];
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
      '<div class="field"><label>메시지용 모델</label><textarea data-p="models.light" data-lines="1" placeholder="모델 이름 (메시지·답글·기억 정리)">' + esc((draft.models.light || []).join('\n')) + '</textarea></div>' +
      '<div class="field"><div class="lab">생각 단계 · 메시지</div>' + seg('think.chat', THINK) + '</div>' +
      '<div class="field"><div class="lab">생각 단계 · 편지</div>' + seg('think.letter', THINK) + '<div class="hint">높을수록 깊지만 느리고 무료 한도를 빨리 써요.</div></div>' +
      '<div class="field"><div class="lab">창의성 (temperature)</div><div class="rng"><input type="range" min="0" max="2" step="0.05" data-p="temperature" value="' + esc(draft.temperature) + '"><b id="tVal">' + esc(draft.temperature) + '</b></div></div>' +
      '<div class="field"><div class="lab">말풍선 최대 개수</div><div class="rng"><input type="range" min="1" max="8" step="1" data-p="max_bubbles" value="' + esc(draft.max_bubbles) + '"><b id="bVal">' + esc(draft.max_bubbles) + '</b></div></div>' +
      '<label class="toggle"><span>캐릭터가 가끔 비밀 메모 남기기</span><input type="checkbox" class="sw" data-p="memo_on"' + (draft.memo_on ? ' checked' : '') + '></label>' +
      '<label class="toggle"><span>캐릭터도 가끔 가챠 뽑기 (자랑하거나 선물)</span><input type="checkbox" class="sw" data-p="gacha_ai_on"' + (draft.gacha_ai_on ? ' checked' : '') + '></label>' +
      '<label class="toggle"><span>캐릭터가 가끔 이모티콘 보내기</span><input type="checkbox" class="sw" data-p="sticker_on"' + (draft.sticker_on ? ' checked' : '') + '></label>' +
      '<label class="toggle"><span>캐릭터가 가끔 내 메시지에 이모지 반응</span><input type="checkbox" class="sw" data-p="react_on"' + (draft.react_on ? ' checked' : '') + '></label>' +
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
    $('#pushOn').disabled = true; $('#pushOn').textContent = '켜는 중…';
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
        d.subs.push({ endpoint: j.endpoint, keys: j.keys, device: deviceName(), at: stamp() });
        d.subs = d.subs.slice(-10);
      }, '알림 기기'));
      toast('이 기기에서 알림을 받아요 🔔');
    } finally { $('#pushOn').disabled = false; $('#pushOn').textContent = '이 기기에서 알림 받기'; paintPush(); }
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

  // ---------------------------------------------------------------- 설치 마법사
  function steps(n) { return '<div class="steps">' + [1, 2, 3].map(function (i) { return '<i class="' + (i <= n ? 'on' : '') + '"></i>'; }).join('') + '</div>'; }
  function showSetup(h) { $('#setupIn').innerHTML = h; $('#setup').classList.remove('hide'); $('#setup').scrollTop = 0; }
  function hideSetup() { $('#setup').classList.add('hide'); }
  function startSetup() { if (!Core.token()) setupToken(); else setupKey(); }
  function setupToken(msg) {
    showSetup(steps(1) + '<h1>GitHub 토큰</h1><p>이 사이트가 저장소(' + esc(Core.repo()) + ')에 대화를 읽고 쓸 수 있게 토큰을 넣어 주세요. 토큰은 이 기기에만 저장돼요.</p>' +
      '<div class="field"><input type="password" id="suTk" placeholder="github_pat_..." autocapitalize="off" autocomplete="off"></div>' +
      '<div class="note"><b>만드는 법</b>: GitHub 프사 → Settings → Developer settings → Personal access tokens → <b>Fine-grained tokens</b> → Generate new token<ul>' +
      '<li>Repository access: <b>Only select repositories</b> → 이 저장소</li><li>Repository permissions: <b>Contents</b>와 <b>Actions</b>를 <b>Read and write</b></li><li>Generate → 복사 (다시 안 보여 줘요)</li></ul></div>' +
      (msg ? '<div class="note warn">' + esc(msg) + '</div>' : '') + '<button class="btn" id="suGo">확인</button>');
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
  var lastVis = 0;
  document.addEventListener('visibilitychange', function () {
    if (document.hidden || !Core.token() || !Core.keyText() || AI.running) return;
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
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});
  boot();
})();
