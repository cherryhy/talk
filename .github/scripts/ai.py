"""AI 캐릭터 메시지 · 편지 · 답글 · 기억 만들기 (GitHub Actions에서 실행)

  python ai.py chat   --out p.json                 # 내가 보낸 메시지에 답장
  python ai.py letter [--date D] [--force] --out p.json   # 오늘의 편지 (하루 한 통)
  python ai.py reply  --date D --out p.json        # 편지에 단 내 답장에 답글
  python ai.py memory --out p.json                 # 기억 지금 바로 다시 정리
  python ai.py nudge  --out p.json                 # 선톡: 한동안 조용하면 AI가 먼저 연락 (매시간 예약 실행)
  python ai.py push   p.json                       # 결과에 알림이 있으면 폰으로 푸시 보내기
  python ai.py apply  p.json                       # 만든 결과를 최신 data/chat.json 에 덧붙임 (두 번 해도 같음)

필요한 Secret: GEMINI_API_KEY (서브 키 GEMINI_API_KEY_2 ~ _4 는 있으면 한도 찰 때 차례로), VAULT_KEY
공개 저장소의 Actions 기록은 누구나 볼 수 있으니 대화 내용은 절대 print 하지 않음.
"""
import argparse
import base64
import json
import os
import random
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
STORE = 'data/chat.json'
CONFIG = 'data/config.json'
ARCHIVE = 'data/archive/'
PUSH = 'data/push.json'
KEEP_DAYS = 90
TXT = 'ENC1.'

# ---------------------------------------------------------------- 암호화 (core.js 와 같은 방식)
#   파일 내용 = "ENC1." + base64( iv 12바이트 + AES-256-GCM 암호문 )


def _aes():
    k = ''.join((os.environ.get('VAULT_KEY') or '').split())
    if not k:
        sys.exit('VAULT_KEY 가 없어요. 저장소 Settings → Secrets and variables → Actions 에 넣어 주세요.')
    raw = base64.b64decode(k + '=' * (-len(k) % 4))
    if len(raw) != 32:
        sys.exit('VAULT_KEY 모양이 틀려요 (설정 화면에서 만든 열쇠를 그대로 넣어 주세요).')
    return AESGCM(raw)


def seal(data: bytes) -> str:
    iv = os.urandom(12)
    return TXT + base64.b64encode(iv + _aes().encrypt(iv, data, None)).decode()


def unseal(text: str) -> bytes:
    text = text.strip()
    if not text.startswith(TXT):
        return text.encode()          # 아직 안 잠긴 파일 (처음 한 번)
    raw = base64.b64decode(text[len(TXT):])
    return _aes().decrypt(raw[:12], raw[12:], None)


def path(p):
    return os.path.join(ROOT, p)


def load(p, fallback):
    try:
        with open(path(p), encoding='utf-8') as f:
            return json.loads(unseal(f.read()).decode('utf-8'))
    except FileNotFoundError:
        return fallback


def write(p, data):
    os.makedirs(os.path.dirname(path(p)), exist_ok=True)
    with open(path(p), 'w', encoding='utf-8') as f:
        f.write(seal(json.dumps(data, ensure_ascii=False, indent=1).encode('utf-8')))


def write_plain(p, data):        # 패치 파일 (러너 임시 폴더, 저장소에 안 올라감)
    with open(p, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False)


# ---------------------------------------------------------------- 시간
TZ = ZoneInfo('Asia/Seoul')
WEEK = '월화수목금토일'


def now():
    return datetime.now(TZ)


def stamp(t=None):
    return (t or now()).isoformat(timespec='seconds')


def new_id(prefix):
    return prefix + format(int(time.time() * 1000), 'x') + os.urandom(2).hex()


def letter_day(t=None):
    """새벽 5시 전은 아직 '어제' 밤"""
    return ((t or now()) - timedelta(hours=5)).strftime('%Y-%m-%d')


def dday(cfg, day):
    """사귄 지 며칠째인지 (사귄 날 = 1일). 사귄 날을 안 넣었으면 None"""
    try:
        start = datetime.strptime(str(C(cfg, 'anniv_start')).strip(), '%Y-%m-%d')
        return (datetime.strptime(day, '%Y-%m-%d') - start).days + 1
    except ValueError:
        return None


def special_days(cfg, day):
    """오늘이 특별한 날이면 그 이유들 (100일 단위 · 주년 · 생일)"""
    out, n, md = [], dday(cfg, day), day[5:]
    if n and n > 1 and n % 100 == 0:
        out.append(f'사귄 지 {n}일째 되는 날')
    start = str(C(cfg, 'anniv_start')).strip()
    if n and n > 1 and start[5:] == md:
        out.append(f'사귄 지 {int(day[:4]) - int(start[:4])}주년')
    if str(C(cfg, 'bday_user')).strip() == md:
        out.append(fix_josa(f"{C(cfg, 'user_name')}의 생일"))
    if str(C(cfg, 'bday_ai')).strip() == md:
        out.append(fix_josa(f"{C(cfg, 'ai_name')}의 생일 (네 생일)"))
    return out


def today_note(cfg, day):
    n, sp = dday(cfg, day), special_days(cfg, day)
    bits = ([f'사귄 지 {n}일째'] if n and n > 0 else []) + ([f"오늘은 {', '.join(sp)}!"] if sp else [])
    d0 = datetime.strptime(day, '%Y-%m-%d')
    for k in range(1, 8):                       # 지난 기념일은 지났다고 못 박기 (대화·기억에 남은 '오늘 생일'에 끌려가지 않게)
        past = (d0 - timedelta(days=k)).strftime('%Y-%m-%d')
        for x in special_days(cfg, past):
            if x not in sp:
                bits.append(f"{x} → {int(past[5:7])}월 {int(past[8:])}일, {k}일 전에 이미 지났어. 오늘은 그날이 아니야")
    bits += cal_bits(cfg, day)
    return (' (' + ' · '.join(bits) + ')') if bits else ''



# ---------------------------------------------------------------- 우리 알 (펫) — app.js 의 PET_ 와 같은 규칙
PET_DECAY = {'hunger': 4, 'clean': 3, 'mood': 3, 'energy': 2}          # 시간당 줄어드는 양
PET_EFFECT = {'feed': ('hunger', 35), 'wash': ('clean', 40), 'play': ('mood', 30), 'sleep': ('energy', 50)}
PET_WORD = {'feed': '밥 줬어요 🍓', 'wash': '씻겼어요 🛁', 'play': '놀아 줬어요 🧸', 'sleep': '재웠어요 💤'}


def PET_ACT_OF(word):
    w = word.strip()
    for k, keys in (('feed', ('밥', '먹', '간식', '우유')), ('wash', ('씻', '목욕')), ('play', ('놀', '장난')), ('sleep', ('재우', '잠', '재워'))):
        if any(x in w for x in keys):
            return k
    return None


def pet_now(pet, at=None):
    """시간이 흐른 만큼 게이지를 깎은 복사본"""
    st = dict(pet.get('stats') or {})
    try:
        h = max(0, (datetime.fromisoformat(at or stamp()) - datetime.fromisoformat(pet.get('tick_at') or stamp())).total_seconds() / 3600)
    except Exception:
        h = 0
    for k, v in PET_DECAY.items():
        st[k] = max(0, round(st.get(k, 70) - v * h))
    return st


def pet_act(store, act, who, at):
    pet = store.get('pet')
    if not pet or act not in PET_EFFECT:
        return
    seen, keep = set(), []
    for l in pet.get('log') or []:                 # 같은 날 같은 사람·같은 돌봄은 하나만
        k = (str(l.get('at'))[:10], l.get('who'), l.get('act'))
        if k not in seen:
            seen.add(k)
            keep.append(l)
    pet['log'] = keep
    if (at[:10], who, act) in seen:
        print('[우리 알] 오늘 이미 한 돌봄 → 건너뜀')
        return
    st = pet_now(pet, at)
    k, v = PET_EFFECT[act]
    st[k] = min(100, st[k] + v)
    if act == 'play':
        st['energy'] = max(0, st['energy'] - 10)
    pet['stats'], pet['tick_at'] = st, at
    pet['growth'] = pet.get('growth', 0) + 3
    c = pet.setdefault('care', {})
    c[act] = c.get(act, 0) + 1
    c[who] = c.get(who, 0) + 1
    hr = int(at[11:13]) if len(at) > 13 else 12
    if hr < 5:
        c['night'] = c.get('night', 0) + 1
    pet['log'] = (pet.get('log') or []) + [{'at': at, 'who': who, 'act': act}]
    pet['log'] = pet['log'][-60:]


def pet_digest(store, cfg):
    pet = store.get('pet')
    if not pet:
        return ''
    st, u = pet_now(pet), C(cfg, 'user_name')
    stage = {'egg': '알', 'baby': '아기', 'adult': '다 큰 아이'}.get(pet.get('stage'), '알')
    name = pet.get('name') or ('이름 없음' if pet.get('stage') != 'egg' else '아직 알')
    low = [w for k, w in (('hunger', '배고파함'), ('clean', '꼬질꼬질함'), ('mood', '심심해함'), ('energy', '졸려함')) if st.get(k, 70) < 30]
    last = (pet.get('log') or [])[-1:] 
    lt = f" · 마지막 돌봄: {(u + '이(가)') if last[0]['who'] == 'me' else '네가'} {PET_WORD[last[0]['act']][:-2]}" if last else ''
    return fix_josa(f"- 둘이 같이 키우는 {stage}: {name}{(' (' + pet['species'] + ')') if pet.get('species') else ''} · 배부름 {st['hunger']} 깨끗함 {st['clean']} 기분 {st['mood']} 기운 {st['energy']}" +
                    (f" · 지금 {', '.join(low)}" if low else '') + lt +
                    (lambda td: f" · 오늘 네가 이미 한 돌봄: {', '.join(td)}" if td else '')([{'feed': '밥', 'wash': '씻기', 'play': '놀기', 'sleep': '재우기'}[l['act']] for l in pet.get('log') or [] if str(l.get('at'))[:10] == stamp()[:10] and l.get('who') == 'ai']))


def friends_list(cfg):
    return [x for x in ((cfg.get('tl_friends') or {}).get('list') or []) if isinstance(x, dict) and str(x.get('name') or '').strip() and re.match(r'^fr\d$', str(x.get('id') or ''))]


def friend_name(cfg, by):
    for f in friends_list(cfg):
        if f['id'] == by:
            return f['name']
    return by


def phone_digest(store, cfg):
    """네 폰 기록 (쇼핑·위치·검색·영상) — {u}도 '세가 폰'에서 볼 수 있음. 대화에 가끔 자연스럽게"""
    ph, u, out = store.get('phone') or {}, C(cfg, 'user_name'), []
    loc = ph.get('loc') or {}
    if loc.get('place'):
        out.append(f"- 위치 공유: 지금 {loc['place']} ({loc.get('area', '')}, {'이동 중' if loc.get('status') == 'moving' else '머무는 중'})")
    for o in (ph.get('shop') or [])[-3:]:
        out.append(f"- 주문: {o.get('item')} ({o.get('status')})" + (f" — {clip(o['note'], 40)}" if o.get('note') else ''))
    w = [x.get('q') for x in (ph.get('web') or [])[-4:] if x.get('q')]
    if w:
        out.append('- 최근 검색: ' + ' / '.join(w))
    for v in (ph.get('vid') or [])[-3:]:
        out.append(f"- 같이 쓰는 영상 계정: {u if v.get('who') == 'me' else '네'}가 본 '{clip(v.get('title') or '', 40)}'")
    pd = pet_digest(store, cfg)
    if pd:
        out.append(pd)
    bt = [f"'{clip(x.get('title') or '', 30)}'" for x in ((store.get('board') or {}).get('posts') or []) if not x.get('mine') and not x.get('hot')][-2:]
    if bt:
        out.append('- 익명 게시판(썰판)에 너희 얘기 글이 돌아: ' + ', '.join(bt))
    fr = friends_list(cfg)
    if fr:
        about = clip(str((cfg.get('tl_friends') or {}).get('about') or '').strip(), 800)
        each = ' / '.join(f"{f['name']}: {clip(str(f.get('about')).strip(), 200)}" for f in fr if str(f.get('about') or '').strip())
        out.append('- 아는 커플(SNS 친구): ' + ', '.join(f['name'] for f in fr) + (f" — 친구한테 받은 소개: {about}" if about else '') + (f" — 각자: {each}" if each else '') +
                   " (너희랑 다른 세계관 사람들, SNS 맞팔로 알게 된 사이. 얘기 나오면 이 설정대로. 넌 상냥한 사람이 아니라 걔네한테도 딱히 친절하지 않아"
                   + (". 네 비계도 알아" if any(f.get('f_sec') for f in fr) else ". 걔네는 네 비계를 몰라") + ")")
    if not out:
        return ''
    return fix_josa(f"# 네 폰 기록 ({u}도 네 폰을 들여다볼 수 있어. 물어보면 아는 척하고, 가끔 먼저 얘기해도 돼)\n" + '\n'.join(out) + '\n\n')


def cal_bits(cfg, day):
    """하트 폰 캘린더에 적힌 일정 (어제 ~ 2주 뒤) → 세가도 앎"""
    d0 = datetime.strptime(day, '%Y-%m-%d')
    lo, hi = (d0 - timedelta(days=1)).strftime('%Y-%m-%d'), (d0 + timedelta(days=14)).strftime('%Y-%m-%d')
    evs = sorted([e for e in (STORE_REF.get('s') or {}).get('calendar') or [] if lo <= e.get('date', '') <= hi], key=lambda e: e['date'])[:6]
    out = []
    for e in evs:
        k = (datetime.strptime(e['date'], '%Y-%m-%d') - d0).days
        when = '오늘' if k == 0 else '내일' if k == 1 else '어제' if k == -1 else f'{k}일 뒤'
        who = '네가 캘린더에 적어 둔 메모' if e.get('by') == 'ai' else f"{C(cfg, 'user_name')} 캘린더 일정"
        out.append(f"{who}: {int(e['date'][5:7])}월 {int(e['date'][8:])}일({when}) {clip(e.get('title') or '', 40)}")
    return out


def date_label(day):
    d = datetime.strptime(day, '%Y-%m-%d')
    return f'{d.year}년 {d.month}월 {d.day}일 {WEEK[d.weekday()]}요일'


def clip(s, n):
    s = (s or '').strip()
    return s if len(s) <= n else s[:n] + '…'


# ---------------------------------------------------------------- 설정 (data/config.json — 설정 화면에서 고침)
DEFAULTS = {
    'ai_name': 'AI', 'user_name': '나', 'timezone': 'Asia/Seoul',
    'prompt': {},
    'models': {'main': [], 'light': []},
    'think': {'chat': 'high', 'letter': 'high'},
    'temperature': 0.95,
    'max_bubbles': 4,
    'one_sentence': False,
    'max_chat_replies_per_day': 60,
    'max_letter_replies': 5,
    'memory_every': 40,
    'memory_chars': 600,
    'history': 30,
    'history_days': 3,
    'nudge_on': True,          # 선톡 켜기
    'nudge_hours': 4,          # 이만큼 조용하면 먼저 연락
    'nudge_per_day': 2,        # 하루 최대 선톡 수
    'push_replies': False,     # 답장·편지·답글도 폰 알림
    'react_on': True,          # AI가 가끔 내 메시지에 이모지 반응
    'sticker_on': True,        # AI가 가끔 이모티콘 보내기
    'memo_on': True,           # AI가 가끔 비밀 메모(속마음) 남기기
    'gacha_ai_on': True,
    'mood_on': True,           # 답장마다 캐릭터 기분 (화면 위에 표시)
    'status_on': True,         # 가끔 프로필 상태 메시지 바꾸기
    'photo_diary_on': True,
    'call_on': True,
    'feed_on': True,           # 타임라인 (timeline.json 있는 앱만)
    'feed_push': True,         # 알아서 올린 새 글 알림           # 선톡 대신 가끔 부재중 전화 + 음성 메시지    # 선톡 때 가끔 '지금 여기' 사진 일기       # AI도 가끔(답장 5번에 1번쯤) 가챠를 뽑아 자랑하거나 선물
    'anniv_start': '',         # 사귄 날 YYYY-MM-DD (그날이 1일)
    'bday_user': '',           # 내 생일 MM-DD
    'bday_ai': '',             # AI 생일 MM-DD
}


def C(cfg, k):
    v = cfg.get(k)
    return DEFAULTS[k] if v in (None, '', []) else v


def P(cfg, k, d=''):
    return str((cfg.get('prompt') or {}).get(k) or d).strip()


def models(cfg, kind):
    m = (cfg.get('models') or {})
    out = [x.strip() for x in (m.get(kind) or []) + (m.get('light') if kind == 'main' else m.get('main') or []) if x and x.strip()]
    out = list(dict.fromkeys(out))
    if not out:
        sys.exit('설정 → AI 에 모델 이름을 한 줄 이상 넣어 주세요.')
    return out


def think(cfg, kind):
    v = str((cfg.get('think') or {}).get(kind) or 'high').lower()
    return v if v in ('off', 'low', 'medium', 'high') else 'high'


OOC = []
STORE_REF = {}


def rare_rule(cfg):
    """아껴 쓸 말 (설정): 최근 10번 안에 썼으면 이번엔 금지, 아니면 '가끔만'"""
    words = [w.strip() for w in (cfg.get('rare_words') or []) if str(w).strip()]
    if not words:
        return ''
    st = STORE_REF.get('s') or {}
    ats, texts = [], []
    for r in reversed(st.get('chat') or []):
        if r.get('from') == 'ai' and r.get('text'):
            if r['at'] not in ats:
                ats.append(r['at'])
            if len(ats) > 10:
                break
            texts.append(r['text'])
    for p in (st.get('feed') or [])[-10:]:
        if p.get('by') in ('official', 'secret'):
            texts.append(p.get('text') or '')
        texts += [c.get('text') or '' for c in (p.get('comments') or [])[-4:] if c.get('by') in ('official', 'secret')]
    blob = ' '.join(texts)
    used = [w for w in words if re.sub(r'[아야]$', '', w) in blob]
    out = []
    if used:
        out.append('- 이번에는 ' + ', '.join(f"'{w}'" for w in used) + ' (비슷한 말 포함) 절대 쓰지 마. 최근에 이미 썼어. 다른 호칭으로 부르거나 호칭 없이 말해.')
    rest = [w for w in words if w not in used]
    if rest:
        out.append('- ' + ', '.join(f"'{w}'" for w in rest) + ' — 말버릇이지만 아껴 써. 열 번 말할 때 한 번 정도만.')
    return fix_josa('아껴 쓰는 말\n' + '\n'.join(out))
OOC_RE = re.compile(r'\*\s*OOC\s*[:：]\s*([\s\S]*?)\s*\*', re.I)

PROMPT_PARTS = [('character', ''), ('user', '{user}에 대해'), ('examples', '말투 예시'), ('rules', '절대 규칙')]


JOSA = [('이(가)', '이', '가'), ('은(는)', '은', '는'), ('을(를)', '을', '를'), ('와(과)', '과', '와'), ('아(야)', '아', '야')]


def fix_josa(s):
    """하루이(가) → 하루가, 지민이(가) → 지민이 (받침 따라)"""
    for pat, yes, no in JOSA:
        s = re.sub(r'([가-힣])' + re.escape(pat),
                   lambda m: m.group(1) + (yes if (ord(m.group(1)) - 0xAC00) % 28 else no), s)
    return s


def names(cfg, s):
    return fix_josa(s.replace('{ai}', C(cfg, 'ai_name')).replace('{user}', C(cfg, 'user_name')))


def system_prompt(cfg):
    parts = []
    for k, title in PROMPT_PARTS:
        v = P(cfg, k)
        if v:
            parts.append((names(cfg, title) + '\n' if title else '') + names(cfg, v))
    parts.append(names(cfg, '형식 규칙\n- 지금은 {ai}이(가) {user}와(과) 휴대폰 메신저로 대화하는 상황이야.\n'
                       '- 행동 묘사(*…*, (웃음) 같은 괄호)는 쓰지 말고, 실제로 보낼 말만 써.\n'
                       '- 아래 [대화] 안의 [시각] 표시는 참고용이야. 답에는 시각을 붙이지 마.'
                       '\n- {user}은(는) 소리 나는 대로·귀엽게 줄여 써 (시러=싫어, 조아=좋아, 머=뭐, 마니=많이 등). 글자 그대로 말고 앞뒤 흐름으로 뜻을 읽어. 답하기 전에 {user}이(가) 방금 무슨 얘기를 하고 있었는지(주제·기분)부터 잡고, 그 흐름에 이어서 답해.'))
    if rare_rule(cfg):
        parts.append(rare_rule(cfg))
    if OOC:
        parts.append(names(cfg, '{user}의 지시 (OOC · 대화 밖에서 남긴 지시. 여기에 대답하거나 언급하지 말고, 모든 답에 그대로 따를 것. 서로 겹치면 나중 것 우선)\n')
                     + '\n'.join(f'- {t}' for t in OOC))
    return '\n\n'.join(parts)


# ---------------------------------------------------------------- Gemini 호출 (모델 차례로 · 키 차례로)
KEY_NAMES = ['GEMINI_API_KEY', 'GEMINI_API_KEY_2', 'GEMINI_API_KEY_3', 'GEMINI_API_KEY_4']
SAFETY = [{'category': c, 'threshold': 'BLOCK_ONLY_HIGH'} for c in (
    'HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_DANGEROUS_CONTENT', 'HARM_CATEGORY_SEXUALLY_EXPLICIT')]
SPENT = set()
NEW_SPENT = {}          # 이번에 '하루 한도'에 걸린 (키, 모델) → 저장해 두고 다음 실행부터 바로 건너뜀


def quota_day():
    """구글 무료 한도는 미국 서부 자정(한국 오후 5시)에 다시 참"""
    from zoneinfo import ZoneInfo
    return datetime.now(ZoneInfo('America/Los_Angeles')).strftime('%Y-%m-%d')
NO_THINK = set()


def api_keys():
    out = []
    for n in KEY_NAMES:
        k = os.environ.get(n, '').strip()
        if k and k not in [x for _, x in out]:
            out.append((n, k))
    if not out:
        sys.exit('GEMINI_API_KEY 가 없어요. 저장소 Settings → Secrets and variables → Actions 에 넣어 주세요.')
    return out


def gemini(model_list, system, prompt, max_tokens=4096, temperature=0.95, think_level='high', images=None, timeout=180, _again=False, as_json=False):
    """위 모델부터 써 봄. 한도(429)면 다음 키, 모델 이름이 틀렸거나(404) 막히면 다음 모델"""
    if os.environ.get('AI_MOCK'):       # 테스트용: 실제 호출 없이
        return os.environ['AI_MOCK'], 'mock'
    keys = api_keys()
    body = {
        'systemInstruction': {'parts': [{'text': system}]},
        'contents': [{'role': 'user', 'parts': [{'text': prompt}] + [{'inlineData': {'mimeType': m, 'data': d}} for m, d in images or []]}],
        'generationConfig': dict({'temperature': temperature, 'maxOutputTokens': max_tokens}, **({'responseMimeType': 'application/json'} if as_json else {})),
        'safetySettings': SAFETY,
    }
    errors = []
    for model in model_list:
        skip = False
        body['generationConfig'].pop('thinkingConfig', None)
        if think_level != 'off' and model not in NO_THINK:
            body['generationConfig']['thinkingConfig'] = {'thinkingLevel': think_level}
        for name, key in keys:
            if skip:
                break
            if (name, model) in SPENT:
                continue
            for attempt in range(3):
                req = urllib.request.Request(
                    f'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent',
                    data=json.dumps(body).encode(), method='POST',
                    headers={'Content-Type': 'application/json', 'x-goog-api-key': key})
                try:
                    with urllib.request.urlopen(req, timeout=timeout) as r:
                        data = json.load(r)
                    cand = (data.get('candidates') or [{}])[0]
                    text = ''.join(p.get('text', '') for p in (cand.get('content') or {}).get('parts') or [] if not p.get('thought')).strip()
                    if text:
                        print(f'[모델] {model} · {name}')
                        return text, model
                    errors.append(f'{model} · {name}: 빈 응답 ({cand.get("finishReason") or data.get("promptFeedback")})')
                    skip = True
                    break
                except urllib.error.HTTPError as e:
                    full = e.read().decode(errors='replace')
                    msg = full[:300]
                    errors.append(f'{model} · {name}: HTTP {e.code} {msg}')
                    if e.code == 400 and 'thinkingConfig' in body['generationConfig'] and 'think' in msg.lower():
                        del body['generationConfig']['thinkingConfig']      # 이 모델은 thinkingLevel 을 모름 → 빼고 다시
                        NO_THINK.add(model)
                        continue
                    if e.code == 400 and 'api key' in msg.lower():
                        SPENT.add((name, model))
                        break
                    if e.code in (400, 404):
                        skip = True
                        break
                    if e.code == 429:
                        if attempt == 0 and 'PerMinute' in full and 'PerDay' not in full:
                            time.sleep(20)          # 분당 한도 → 잠깐 쉬고 한 번 더
                            continue
                        SPENT.add((name, model))
                        qid = ','.join(sorted(set(re.findall(r'"quotaId"\s*:\s*"([A-Za-z]+)', full))))[:120] or '이유 없음'
                        if 'PerDay' in full:            # 진짜 '하루 한도'일 때만 오늘 내내 건너뜀 (그냥 붐벼서 429 주는 경우도 있음)
                            NEW_SPENT[f'{name}|{model}'] = quota_day()
                        print(f'[한도] {name} · {model} → 다음 키 ({qid})')
                        break
                    if e.code in (500, 503) and attempt == 0:
                        time.sleep(8)
                        continue
                    if e.code in (500, 503):
                        print(f'[붐빔] {model} · {name} · HTTP {e.code} → 다음 모델')
                        skip = True
                        break
                    if e.code in (401, 403):
                        SPENT.add((name, model))
                    break
                except Exception as e:
                    errors.append(f'{model} · {name}: {type(e).__name__}')
                    print(f'[느림/실패] {model} · {name} · {type(e).__name__} → 다음 모델')
                    skip = True
                    break
    if not _again and any(' 503' in e or 'Timeout' in e for e in errors):      # 구글이 붐비는 중 → 30초 쉬고 한 바퀴 더
        print('[붐빔] 모델들이 다 바빠서 30초 뒤에 한 번 더 해 볼게요')
        time.sleep(30)
        return gemini(model_list, system, prompt, max_tokens, temperature, think_level, images, timeout, _again=True, as_json=as_json)
    sys.exit('AI 호출 실패\n' + '\n'.join(errors))


# ---------------------------------------------------------------- 저장소 읽기
def load_store():
    s = load(STORE, {}) or {}
    s.setdefault('chat', [])
    s.setdefault('letters', {})
    s.setdefault('memory', {'summary': '', 'upto': ''})
    STORE_REF['s'] = s
    day = quota_day()
    for k, v in (s.get('quota_spent2') or {}).items():       # 오늘 이미 한도 찬 (키, 모델)은 부르지도 않고 건너뜀
        if v == day and '|' in k:
            SPENT.add(tuple(k.split('|', 1)))
    OOC[:] = [m.strip() for r in s['chat'] if r.get('from') == 'me'
              for m in OOC_RE.findall(str(r.get('text') or '')) if m.strip()]
    view = []                       # AI 에게 보여 줄 땐 OOC 를 뺀 대화 (지시만 있던 메시지는 없는 걸로)
    for r in s['chat']:
        t = re.sub(r'[ \t]{2,}', ' ', OOC_RE.sub(' ', str(r.get('text') or ''))).strip()
        if r.get('from') == 'me' and not t and not r.get('img') and not r.get('sticker') and not r.get('card') and not r.get('call'):
            continue
        view.append(dict(r, text=t))
    s['view'] = view
    inv = ((s.get('gacha') or {}).get('inv') or {})
    for k in [k for k in STICKERS if k in STK_GACHA and k not in inv]:    # 가챠로 아직 못 뽑은 이모티콘은 AI 도 못 씀
        STICKERS.pop(k, None)
    return s


def who(cfg, r):
    return C(cfg, 'ai_name') if r['from'] == 'ai' else C(cfg, 'user_name')


def history(store, cfg, n=None, days=None):
    n = n or int(C(cfg, 'history'))
    days = days if days is not None else float(C(cfg, 'history_days'))
    cut = (now() - timedelta(days=days)).isoformat()
    rows = [r for r in store['view'] if r['at'] >= cut][-n:]
    if not rows:                    # 며칠 쉬었다 와도 마지막 몇 마디는 보이게
        rows = store['view'][-6:]

    def line(r):
        t = f"[{r['at'][5:16].replace('T', ' ')}] {who(cfg, r)}: "
        if r.get('img'):
            return t + f"(사진을 보냄{' — 아래 첨부' if r.get('_new') else ''}) {r.get('text') or ''}".rstrip()
        m_ = r['from'] == 'me' and PHOTO.fullmatch((r.get('text') or '').strip())
        if m_:
            return t + f"(사진을 보냄 — 글로 적힌 사진: {m_.group(1).strip().rstrip('.。')}. 진짜 사진을 받은 것처럼 보고 반응해)"
        if r.get('sticker'):
            return t + f"(이모티콘: {STK_LABEL.get(r['sticker'], r['sticker'])}) {r.get('text') or ''}".rstrip()
        if r.get('card') and r['from'] == 'ai':
            c = r['card']
            if c.get('miss'):
                return t + '(가챠를 뽑았는데 꽝이 나옴)'
            if c.get('handed'):
                return t + f"(갖고 있던 {c.get('e', '')} '{c.get('name', '')}'을(를) 달라고 해서 줌)"
            return t + f"(가챠를 뽑았는데 [{c.get('r', '')}] {c.get('e', '')} '{c.get('name', '')}'이(가) 나옴 → {'선물로 줌' if c.get('gift') else '자기가 가짐'})"
        if r.get('call') == 'missed':
            return t + fix_josa(f"(전화를 걸었는데 {C(cfg, 'user_name')}이(가) 안 받음)")
        if r.get('call') == 'vm':
            return t + f"(음성 메시지를 남김: {r.get('text') or ''})"
        if r.get('call') == 'start':
            return t + '(전화를 걺 — 통화 시작)'
        if r.get('call') == 'end':
            return t + '(전화를 끊음 — 통화 끝)'
        if r.get('incall'):
            return t + ('[통화 너머 소리] ' if r.get('sfx') else '[통화 중 말] ') + (r.get('text') or '')
        if r.get('card'):
            c = r['card']
            return t + f"(가챠에서 뽑은 [{c.get('r', '')}] {c.get('e', '')} '{c.get('name', '')}'을(를) 보여 줌 — {c.get('desc', '')}) {r.get('text') or ''}".rstrip()
        return t + r['text']

    def react(r):                   # 이모지 반응도 대화의 일부로 보이게
        e = r.get('react_ai') if r['from'] == 'me' else r.get('react_me')
        if not e:
            return ''
        by = C(cfg, 'ai_name') if r['from'] == 'me' else C(cfg, 'user_name')
        return f'  ← {by}이(가) 이 메시지에 {e} 반응을 남김'.replace(f'{by}이(가)', fix_josa(f'{by}이(가)'))
    return '\n'.join(line(r) + react(r) for r in rows)


def memory(store):
    return store['memory'].get('summary') or '(아직 없음)'


# ---------------------------------------------------------------- 답을 말풍선으로
PHOTO = re.compile(r'\(\s*사진\s*[:：]\s*([^()]+?)\s*\)')
STK_RE = re.compile(r'\[\s*이모티콘\s*[:：]\s*([^\]\s]+)\s*\]')
try:
    with open('stickers/stickers.json', encoding='utf-8') as _f:
        _stk = json.load(_f)
    STICKERS = {x['id']: x['label'] for x in _stk}
    STK_GACHA = {x['id'] for x in _stk if x.get('gacha')}
except (OSError, ValueError, KeyError, TypeError):
    STICKERS, STK_GACHA = {}, set()
STK_LABEL = dict(STICKERS)
try:
    with open('gacha/items.json', encoding='utf-8') as _f:
        _g = json.load(_f)
    GACHA_ITEMS, GACHA_MISS = _g.get('items') or [], _g.get('miss') or []
except (OSError, ValueError, AttributeError):
    GACHA_ITEMS, GACHA_MISS = [], []
GACHA_RATES = [('miss', 15), ('N', 50), ('R', 25), ('SR', 8), ('SSR', 2)]
GACHA_EVERY = 5                 # 답장 몇 번에 한 번쯤 AI 가 뽑는지
GIVE_RE = re.compile(r'^[ \t]*`?[ \t]*선물[ \t]*[:：][ \t]*(.+?)[ \t]*`?[ \t]*$', re.M)
GACHA_RE = re.compile(r'^[ \t]*`?[ \t]*가챠[ \t]*[:：][ \t]*(.+?)[ \t]*`?[ \t]*$', re.M)


def gacha_roll():
    x, rar = random.uniform(0, sum(w for _, w in GACHA_RATES)), 'N'
    for k, w in GACHA_RATES:
        x -= w
        if x < 0:
            rar = k
            break
    if rar == 'miss':
        return {'miss': True, 'id': 'miss', 'r': '', 'e': '💨', 'name': '꽝', 'desc': '빈 캡슐'}
    pool = [it for it in GACHA_ITEMS if it.get('r') == rar] or [it for it in GACHA_ITEMS if it.get('r') == 'N']
    it = random.choice(pool)
    return {k: it.get(k, '') for k in ('id', 'type', 'r', 'e', 'name', 'desc')}


def sticker_rule(cfg):
    if not STICKERS or not C(cfg, 'sticker_on'):
        return ''
    return ('\n- 가끔(대화 대여섯 번에 한 번쯤) 말풍선 하나 대신 이모티콘을 보낼 수 있어. 그때는 한 줄을 통째로 `[이모티콘:아이디]`로 써. '
            '쓸 수 있는 이모티콘: ' + ' / '.join(f'{k} = {v}' for k, v in STICKERS.items()))


def to_rows(texts, at, model, **extra):
    """말풍선 글 → 대화 줄. [이모티콘:id] 는 이모티콘 줄로 (모르는 id 는 버림)"""
    rows = []
    for b in texts:
        m = STK_RE.fullmatch(b.strip())
        if m:
            if m.group(1) in STICKERS:
                rows.append(dict({'id': new_id('a'), 'from': 'ai', 'text': '', 'sticker': m.group(1), 'at': at, 'model': model}, **extra))
            continue
        b = re.sub(r'[ \t]{2,}', ' ', STK_RE.sub('', b)).strip()
        if b:
            rows.append(dict({'id': new_id('a'), 'from': 'ai', 'text': b, 'at': at, 'model': model}, **extra))
    return rows or [dict({'id': new_id('a'), 'from': 'ai', 'text': '…', 'at': at, 'model': model}, **extra)]


def preview(rows):
    for r in rows:
        if r.get('sticker'):
            continue
        if r.get('text') and not PHOTO.fullmatch(r['text']):
            return r['text']
    return '이모티콘을 보냈어요' if any(r.get('sticker') for r in rows) else '사진을 보냈어요'
REACT = re.compile(r'^[ \t]*[`*_\[(]*[ \t]*반응[ \t]*[`*_\])]*[ \t]*[:：][ \t]*(\S{1,8}?)[ \t]*[`*_\])]*[ \t]*$', re.M)   # 어느 줄에 있든, [반응: 😳] 처럼 괄호를 쳐도
MEMO = re.compile(r'^[ \t]*[`*_\[(]*[ \t]*(?:비밀[ \t]*)?메모[ \t]*[`*_\])]*[ \t]*[:：][ \t]*[`*_]*[ \t]*(.+?)[ \t]*[`*_\])]*[ \t]*$', re.M)
MEMO_EVERY = 5
def _line(key):
    return re.compile(r'^[ \t]*[`*_\[(]*[ \t]*(?:' + key + r')[ \t]*[`*_\])]*[ \t]*[:：][ \t]*[`*_]*[ \t]*(.+?)[ \t]*[`*_\])]*[ \t]*$', re.M)
MOOD_RE = _line('기분')
STATUS_RE = _line(r'상태(?:[ \t]*메시지)?')
PETCARE_RE = _line('돌보기')
MOOD_CHOICES = '😊 기분 좋음 / 🥰 설렘 / 😌 평온 / 😴 졸림 / 🥺 보고 싶음 / 😤 삐짐 / 😢 서운 / 😳 부끄 / 🙄 귀찮음 / 😏 장난기 / 🔥 신남 / 😰 걱정'
STATUS_EVERY = 6                # 답장 몇 번에 한 번쯤 상태 메시지를 바꿀지
PHOTO_NUDGE = 0.4               # 선톡이 사진 일기일 확률
PHOTO_CHAT_EVERY = 8
CALL_NUDGE = 0.3                # 선톡이 부재중 전화일 확률
VM_RE = _line(r'음성[ \t]*메시지')
MOODISH = re.compile(r'[\U0001F300-\U0001FAFF\u2600-\u27BF\uFE0F\u200D]{1,4}\s*[가-힣]{1,4}(?:\s[가-힣]{1,4})?')     # '😊 기분 좋음' 같은 기분 표시만 덩그러니 있는 줄            # 평소 답장 몇 번에 한 번쯤 사진을 같이 보낼지
PHOTO_IN = re.compile(r'^\(\s*사진\s*[:：]\s*([^()]+?)\s*\)$')
PHOTO_DETAIL = ("- 사진을 보낼 때는 설명에 장소, 시간대, 날씨, 사진에 보이는 것을 구체적으로 넣어. 이 설명으로 그림이 그려져 "
                "(예: (사진: 눈 덮인 그린델발트 목장, 아침, 양 두 마리랑 누워 있는 게으른 젖소)).")


def extra_rules(cfg, store, u, status_p, photo_force=False):
    out = ''
    if store.get('pet'):
        out += fix_josa(f"\n- 둘이 같이 키우는 아기(네 폰 기록에 상태가 있어) 얘기가 나왔거나 네가 직접 챙겨 줬다면, 대사 뒤 기분 줄 앞에 `돌보기: 밥` (밥/씻기/놀기/재우기 중 하나) 줄을 따로 쓸 수 있어. 진짜 챙겨 준 걸로 기록돼. 같은 돌봄은 하루 한 번만 기록되니까, 오늘 이미 챙겼으면 쓰지 마.")
    if C(cfg, 'mood_on'):
        out += f"\n- 맨 마지막 줄에는 지금 네 기분을 `기분: (이모지 하나) (두세 글자)`로 써. 상태·메모·가챠·선물 줄을 쓰라고 했으면 그 줄들은 전부 기분 줄 앞에 따로따로 쓰고, 하나도 빼먹지 마. 화면 위에 작게 표시돼 (예: {MOOD_CHOICES}). 대사에서 기분 얘기를 따로 할 필요는 없어."
    if C(cfg, 'status_on') and random.random() < status_p:
        cur = (store.get('status') or {}).get('text') or '(없음)'
        out += fix_josa(f"\n- 이번엔 메신저 프로필 상태 메시지도 꼭 바꿔. 대사 다 쓴 뒤, 기분 줄 바로 앞에 `상태: (20자 안쪽 한 줄)`을 따로 한 줄로 써. 지금 네 상황이나 기분을 네 말투로, 지금 것과 다르게 (지금 상태 메시지: {cur}). 대사에서 상태 메시지 얘기는 하지 마.")
        print('[상태 메시지] 이번에 바꾸라고 요청함')
    if C(cfg, 'photo_diary_on'):
        out += '\n' + PHOTO_DETAIL
        if photo_force == 'chat':
            out += fix_josa(f"\n- 이번 답장에는 지금 네가 있는 곳이나 보고 있는 걸 찍은 사진 한 장을 같이 보내. 말풍선 하나를 (사진: ...)으로 쓰고, 나머지는 평소처럼 대답.")
        elif photo_force:
            out += fix_josa(f"\n- 이번 연락은 꼭 '지금 여기' 사진 한 장으로 시작해. 첫 말풍선을 (사진: ...)으로 쓰고, 이어서 {u}에게 한두 마디.")
        out += fix_josa(f"\n- {u}이(가) 사진을 보여 달라거나 지금 뭐 하는지 보여 달라고 하면 (사진: ...)으로 보내 줘.")
    return out


def take_extras(text, at):
    """답장 끝의 기분 / 상태 줄을 떼어 내서 patch 조각으로."""
    ex = {}
    moods = MOOD_RE.findall(text or '')
    text = MOOD_RE.sub('', text or '')
    sts = [x.strip() for x in STATUS_RE.findall(text) if x.strip()]
    text = STATUS_RE.sub('', text)
    if moods:
        m = moods[-1].strip()
        e = re.match(r'^(\S+?)\s+(.+)$', m)
        if e and not re.search(r'[0-9A-Za-z가-힣ㄱ-ㅎ]', e.group(1)):
            ex['mood'] = {'e': e.group(1), 't': e.group(2)[:8], 'at': at}
        else:
            ex['mood'] = {'e': '', 't': m[:8], 'at': at}
    cares = [x.strip() for x in PETCARE_RE.findall(text) if x.strip()]
    text = PETCARE_RE.sub('', text)
    if cares:
        acts = [a for a in (PET_ACT_OF(c) for c in cares) if a]
        if acts:
            ex['pet_care'] = {'acts': acts[:2], 'at': at}
    if sts:
        ex['status'] = {'text': sts[-1].strip('"\'“”')[:40], 'at': at}
    print(f"[표시 줄] 기분 {'있음' if moods else '없음'} · 상태 {'있음' if sts else '없음'}")      # 내용은 안 찍음 (로그는 공개)
    return text.strip(), ex


def photo_rows(rows):
    return [{'id': r['id'], 'at': r['at'], 'text': PHOTO_IN.match(r['text'].strip()).group(1)}
            for r in rows if r.get('from') == 'ai' and PHOTO_IN.match((r.get('text') or '').strip())]                  # 답장 몇 번에 한 번쯤 비밀 메모를 쓰게 할지
REACT_CHOICES = '❤️ 🥰 😂 🥺 😢 😮 😳 😤 🤭 👍 🔥 🫶 😴 🙄'
PHOTO_RULE = ('- 아주 가끔(대화 여러 번에 한 번 정도), 상황에 어울릴 때만 사진을 보낼 수 있어. '
              '그때는 말풍선 하나를 통째로 (사진: 무엇을 찍은 사진인지 짧은 설명) 형식으로 써. 괄호는 사진에만 써.')
SENT_END = re.compile(r'(?<=[.!?…~])\s+(?=\S)')


def clean(text):
    text = re.sub(r'\*[^*\n]+\*', '', text)
    lines = []
    for l in text.split('\n'):
        t = l.strip()
        if re.fullmatch(r'\([^()]*\)', t) and not PHOTO.fullmatch(t):
            continue
        t = re.sub(r'^\[[0-9: \-]+\]\s*', '', t)                      # [11-28 14:30] 같은 시각 표시
        if not PHOTO.fullmatch(t):                                     # 문장 중간의 (웃음) (한숨) 같은 짧은 행동 묘사도 지움
            t = re.sub(r'\s*\((?!\s*사진\s*[:：])[^()\n]{1,20}\)\s*', ' ', t).strip()
        lines.append(t)
    return '\n'.join(lines).strip()


ECHO = re.compile(r'\(\s*(?:가챠|이모티콘|전화를|음성 메시지|사진을 보냄|갖고 있던)[^()]*\)')


def bubbles(cfg, text):
    limit = int(C(cfg, 'max_bubbles'))
    name = re.escape(C(cfg, 'ai_name'))
    text = PHOTO.sub(lambda m: f'\n(사진: {m.group(1).strip()})\n', clean(text))
    parts = []
    for p in re.split(r'\n+', text):
        p = re.sub(rf'^{name}\s*[:：]\s*', '', p.strip()).strip().strip('"“”').strip()
        if p and not ECHO.fullmatch(p):     # 대화 기록 속 설명 줄을 따라 쓴 건 버림
            parts.append(p)
    if C(cfg, 'one_sentence'):      # 말풍선 하나에 한 문장
        out = []
        for p in parts:
            out += [p] if (PHOTO.fullmatch(p) or STK_RE.fullmatch(p)) else [x.strip() for x in SENT_END.split(p) if x.strip()]
        parts = out
    while len(parts) > limit:       # 넘치면 뒤에서부터 옆 말풍선과 합침 (말이 잘리지 않게, 사진은 따로)
        solo = lambda x: PHOTO.fullmatch(x) or STK_RE.fullmatch(x)
        i = next((i for i in range(len(parts) - 1, 0, -1)
                  if not solo(parts[i]) and not solo(parts[i - 1])), None)
        if i is None:
            parts = parts[:limit]
            break
        parts[i - 1:i + 1] = [parts[i - 1] + ' ' + parts[i]]
    return parts or ['…']


# ---------------------------------------------------------------- 내 메시지에 답장
def new_photos(store, pending):
    out = []
    for r in store['view']:
        if r.get('img') and r['id'] in pending:
            r['_new'] = True
            try:
                with open(path(r['img']), encoding='utf-8') as f:
                    out.append(('image/jpeg', base64.b64encode(unseal(f.read())).decode()))
            except OSError:
                print('[사진 못 읽음]')
    return out[-3:]


NARR_END = re.compile(r'(?:[었았였했겠냈졌왔갔봤섰쳤켰렸웠]다|이다|는다|한다|된다|있다|없다|같다|뿐이다|기분이다|참아냈다)[.…\s]*$')


def is_narration(b, cfg):
    """'…했다.' 로 끝나는 3인칭 서술 (메신저 대사가 아님)"""
    b = (b or '').strip()
    if not NARR_END.search(b) or PHOTO.fullmatch(b):
        return False
    u, a = C(cfg, 'user_name'), C(cfg, 'ai_name')
    third = re.search(rf'{re.escape(u)}[가이를의는은에]|{re.escape(a)}[가이를의는은]|(?:^|\s)(?:그는|그녀|제\s|자신의|저도\s모르게)', b)
    return bool(third) or len(b) > 45


def make_chat(store, cfg):
    upto = store.get('answered_upto') or ''
    pending = [r for r in store['view'] if r['from'] == 'me' and r['at'] > upto and r.get('call') != 'end']
    if not pending:
        print('답할 메시지가 없어요.')
        return None
    t = now()
    day = t.strftime('%Y-%m-%d')
    today = len({r['at'] for r in store['chat'] if r['from'] == 'ai' and r['at'][:10] == day})
    if today >= int(C(cfg, 'max_chat_replies_per_day')):
        print('오늘 답장 한도를 넘었어요.')
        return None
    cid = pending[-1].get('incall')
    if cid:
        ended = any(r.get('incall') == cid and r.get('call') == 'end' for r in store['chat'])
        if not ended:
            return make_call(store, cfg, pending, cid, t, day)
    imgs = new_photos(store, {r['id'] for r in pending})
    u = C(cfg, 'user_name')
    prompt = (fix_josa(f"지금은 {date_label(day)} {t.strftime('%H:%M')}{today_note(cfg, day)}. {u}이(가) 메시지를 보냈어. 이어서 답장해.\n\n") +
              f"# 기억 (지금까지 알게 된 것)\n{memory(store)}\n\n"
              f"# 최근 편지\n{clip((store['letters'].get(max(store['letters'] or [''])) or {}).get('body'), 400) or '(없음)'}\n\n"
              f"{phone_digest(store, cfg)}"
              f"# 대화 (마지막이 방금 온 메시지)\n{history(store, cfg)}\n\n"
              f"# 쓰는 법\n{names(cfg, P(cfg, 'chat', '짧은 말풍선 1~3개. 메신저처럼 자연스럽게.'))}\n"
              f"- 말풍선마다 줄을 바꿔. 메시지 본문만, 최대 {C(cfg, 'max_bubbles')}줄.\n"
              f"{names(cfg, P(cfg, 'photo', PHOTO_RULE))}")
    prompt += sticker_rule(cfg)
    if C(cfg, 'react_on'):
        recent = [r.get('react_ai') for r in store['chat'] if r.get('react_ai')][-4:]
        prompt += fix_josa(f"\n- {u}의 마지막 메시지에 마음이 움직였을 때만(대화 서너 번에 한 번쯤) 맨 첫 줄에 `반응: (이모지 하나)`를 써. "
                           "메신저에서 말풍선에 이모지 반응을 다는 거야. 그 메시지 내용과 네 감정에 딱 맞는 걸 골라 "
                           f"(예: {REACT_CHOICES}). 안 달 거면 그 줄은 아예 쓰지 마.")
        if recent:
            prompt += f"\n- 최근에 단 반응: {' '.join(recent)} — 같은 이모지만 반복하지 말고 상황에 맞게 바꿔."
    if C(cfg, 'memo_on') and random.random() < 1 / MEMO_EVERY:     # 모델한테 맡기면 잘 안 써서, 쓸 차례를 여기서 정함
        print('[메모] 이번에 쓰라고 요청함')
        prompt += fix_josa(f"\n- 이번 답장에는 꼭, 대사를 다 쓴 뒤 기분 줄 바로 앞에 `메모: (속마음 한두 문장)`을 따로 한 줄로 써 (기분 줄이 있어도 메모를 빼먹지 마). {u}에게는 말하지 않은 지금의 속마음이야 (비밀 일기 같은 것). "
                           f"{u}은(는) 이 메모를 절대 볼 수 없다고 생각하고 솔직하게, 네 말투로. 말풍선 대사에는 메모 얘기를 하지 마.")
    pulled = None
    if C(cfg, 'gacha_ai_on') and GACHA_ITEMS and random.random() < 1 / GACHA_EVERY:
        pulled = gacha_roll()
        if pulled.get('miss'):
            prompt += fix_josa(f"\n- 방금 너도 심심해서 가챠(뽑기)를 한 번 돌렸는데 꽝이 나왔어. 답장 중에 네 성격대로 짧게 한마디 해 (투덜대거나, 아쉬워하거나).")
        else:
            prompt += fix_josa(f"\n- 방금 너도 가챠(뽑기)를 한 번 돌렸는데 [{pulled['r']}] {pulled['e']} '{pulled['name']}'({pulled['desc']})이(가) 나왔어. "
                               f"답장 중에 네 성격대로 자연스럽게 그 얘기를 해. 대부분은 네가 갖고 자랑하지만, 마음에 들거나 {u}이(가) 좋아할 것 같으면 {u}에게 선물해도 돼. "
                               f"대사를 다 쓴 뒤 기분 줄 앞에 `가챠: 선물` 또는 `가챠: 내 거`를 따로 한 줄로 써.")
    coll = {k: v for k, v in ((store.get('gacha') or {}).get('ai_inv') or {}).items() if v > 0}
    by_id = {it['id']: it for it in GACHA_ITEMS}
    coll = {k: v for k, v in coll.items() if k in by_id}
    if coll:
        prompt += fix_josa("\n- 네가 가챠로 뽑아서 갖고 있는 것: " + ' / '.join(f"{k} = {by_id[k].get('e', '🧸')} {by_id[k]['name']}" + (f' ×{v}' if v > 1 else '') for k, v in coll.items()) +
                           f". {u}이(가) 이 중에 뭘 달라고 조르거나 갖고 싶어 하면, 네 성격대로 반응하고(투덜대거나 놀려도 되지만 결국 주는 경우가 많아) 줄 거면 대사를 다 쓴 뒤 기분 줄 앞에 `선물: 아이디`를 따로 한 줄로 써. 안 줄 거면 그 줄은 쓰지 마.")
    if imgs:
        prompt += fix_josa(f'\n- {u}이(가) 사진을 보냈어 (첨부). 사진을 직접 보고 그 내용에 맞게 반응해.')
    liked = [p for p in (store.get('feed') or []) if TL and p['by'] == 'secret' and p.get('liked_me') and p.get('like_told') is False][-2:]
    if liked:
        what = ' / '.join(f"\"{clip(p.get('text') or (p.get('rt') or {}).get('text') or '', 50)}\"" + (' (알티한 글)' if p.get('rt') and not p.get('text') else '') for p in liked)
        prompt += fix_josa(f"\n- {u}이(가) 네 비계 글 {what}에 마음(좋아요)을 찍었어. 이번 답장 어딘가에서 네 성격대로 자연스럽게 아는 척해 (예: 너 그거 마음 찍었더라). 대화 흐름이 어색하지 않게.")
    if TL and store.get('feed'):
        prompt += fix_josa(f"\n- 참고로 요즘 네 SNS(공계·비계)와 {u} 계정에 올라온 글이야. {u}이(가) 그 얘기를 하면 알아듣고 자연스럽게 받아쳐:\n") + '\n'.join('  ' + l for l in feed_digest(store, cfg, 5).split('\n'))
    prompt += extra_rules(cfg, store, u, 1 / STATUS_EVERY, photo_force='chat' if random.random() < 1 / PHOTO_CHAT_EVERY else False)
    if len(pending) > 1:
        prompt += fix_josa(f"\n- 네 마지막 답장 뒤로 {u}이(가) 메시지를 {len(pending)}개 보냈어. 전부 다 읽고, 하나씩 따로 대꾸하지 말고 한 흐름으로 자연스럽게 답해.")
    prompt += "\n- 네가 바로 앞에서 이미 한 말은 되풀이하지 말고, 대화를 이어 가."
    cards = [r['card'] for r in pending if r.get('card')]
    if cards:
        prompt += fix_josa(f"\n- {u}이(가) 가챠(뽑기)에서 뽑은 걸 너한테 보여 줬어. 네 성격대로 그 물건에 반응해 줘.")
        if any(c.get('r') == 'SSR' for c in cards):
            prompt += fix_josa(" 특히 SSR 카드는 아주 드물게 나오는 특별 카드야. 카드 설명의 주제로, 평소보다 진심이 담긴 특별한 말을 해 줘 (평소엔 잘 안 하는 말이면 더 좋아).")
    text, model = gemini(models(cfg, 'light'), system_prompt(cfg), prompt, temperature=float(C(cfg, 'temperature')),
                         think_level=think(cfg, 'chat'), images=imgs, timeout=100)
    at = stamp()
    emoji = None
    m = REACT.search(text or '')
    if m and not re.search(r'[0-9A-Za-z가-힣ㄱ-ㅎ]', m.group(1)):
        emoji = m.group(1)
    text = REACT.sub('', text or '').strip()
    handed = [x.strip() for x in GIVE_RE.findall(text or '')]
    text = GIVE_RE.sub('', text or '')
    gives = GACHA_RE.findall(text or '')
    text = GACHA_RE.sub('', text or '')
    memos = [x.strip() for x in MEMO.findall(text or '') if x.strip()]
    print(f"[메모] {'썼음' if memos else '없음'}")      # 내용은 안 찍음 (로그는 공개)
    text = MEMO.sub('', text or '').strip()
    text, ex = take_extras(text, at)
    bs = bubbles(cfg, text)
    narr = [b for b in bs if is_narration(b, cfg)]          # 가벼운 모델이 소설처럼 지문(3인칭 서술)을 쓰면 → 말풍선에서 빼서 속마음 메모로
    if narr:
        print(f'[지문] {len(narr)}개 → 말풍선에서 뺌')
        bs = [b for b in bs if b not in narr]
        memos += narr
        if not bs:                                         # 대사가 하나도 없으면 한 번 더 (대사만 쓰라고)
            t2, model = gemini(models(cfg, 'light'), system_prompt(cfg), prompt + fix_josa(f"\n- 중요: 소설 지문이나 3인칭 서술(…했다, …이다)은 절대 쓰지 마. {u}에게 메신저로 직접 보내는 네 말(대사)만, 반말로."),
                               temperature=float(C(cfg, 'temperature')), think_level=think(cfg, 'chat'), images=imgs, timeout=100)
            t2 = MEMO.sub('', GACHA_RE.sub('', GIVE_RE.sub('', REACT.sub('', t2 or '')))).strip()
            t2, ex2 = take_extras(t2, at)
            ex = dict(ex2, **{k: v for k, v in ex.items() if k not in ex2})
            bs = [b for b in bubbles(cfg, t2) if not is_narration(b, cfg)] or ['…']
    patch = dict(ex, chat=to_rows(bs, at, model), answered_upto=max(r['at'] for r in pending))
    if liked:
        patch['like_told'] = [p['id'] for p in liked]
    if photo_rows(patch['chat']):
        patch['photos'] = photo_rows(patch['chat'])
    if pulled:
        give = (not pulled.get('miss')) and any(('선물' in g or '준' in g or '줄' in g) and '내' not in g for g in gives)
        card = dict(pulled, gift=give, by='ai')
        patch['chat'].insert(0, {'id': new_id('a'), 'from': 'ai', 'text': '', 'card': card, 'at': at, 'model': model})
        if not pulled.get('miss'):
            patch['gacha_ai'] = {'id': pulled['id'], 'gift': give}
    for h in handed[:1]:                        # 달라고 해서 컬렉션에서 꺼내 줌
        it = by_id.get(h) if h in coll else next((by_id[k] for k in coll if by_id[k]['name'] in h or h in by_id[k]['name']), None)
        if it:
            card = dict({k: it.get(k, '') for k in ('id', 'type', 'r', 'e', 'name', 'desc')}, gift=True, by='ai', handed=True)
            patch['chat'].append({'id': new_id('a'), 'from': 'ai', 'text': '', 'card': card, 'at': at, 'model': model})
            patch['gacha_give'] = it['id']
    if emoji and C(cfg, 'react_on'):
        patch['react'] = {pending[-1]['id']: emoji}
    if memos and C(cfg, 'memo_on'):
        patch['memo'] = {'id': new_id('n'), 'at': at, 'text': ' '.join(memos)[:400]}
    mem = make_memory(store, cfg, extra_chat=patch['chat'])
    if mem:
        patch['memory'] = mem
    return patch


# ---------------------------------------------------------------- 편지 · 답글
def make_letter(store, cfg, day, force):
    if day in store['letters'] and not force:
        print('오늘 편지는 이미 있어요.')
        return None
    u = C(cfg, 'user_name')
    prev = sorted(k for k in store['letters'] if k < day)[-1:]
    prompt = (f"오늘은 {date_label(day)}{today_note(cfg, day)}. 하루를 마무리하며 {u}에게 오늘의 편지를 써 줘.\n\n"
              f"# 기억\n{memory(store)}\n\n"
              f"# 지난 편지 (같은 말 되풀이하지 않기)\n{''.join(clip(store['letters'][k]['body'], 500) for k in prev) or '(없음)'}\n\n"
              f"# 오늘 주고받은 메시지\n{history(store, cfg, n=40, days=1) or '(없음)'}\n\n"
              f"# 쓰는 법\n{names(cfg, P(cfg, 'letter', '손편지. 500~900자. 오늘 나눈 이야기를 떠올리며.'))}\n- 편지 본문만 출력.")
    body, model = gemini(models(cfg, 'main'), system_prompt(cfg), prompt, max_tokens=8192,
                         temperature=float(C(cfg, 'temperature')), think_level=think(cfg, 'letter'))
    body = re.sub(r'\*[^*\n]+\*', '', body).strip()
    patch = {'letter': {'date': day, 'body': body, 'at': stamp(), 'model': model, 'replies': []}, 'force': force}
    mem = make_memory(store, cfg, letter=(day, body))
    if mem:
        patch['memory'] = mem
    return patch


def make_reply(store, cfg, day):
    lt = store['letters'].get(day)
    if not lt:
        sys.exit('그 날 편지가 없어요.')
    reps = lt.get('replies') or []
    if not reps or reps[-1]['from'] != 'me':
        print('답할 답장이 없어요.')
        return None
    if sum(1 for r in reps if r['from'] == 'ai') >= int(C(cfg, 'max_letter_replies')):
        print('이 편지에는 답글을 더 달지 않아요.')
        return None
    thread = '\n'.join(f"{who(cfg, r)}: {r['text']}" for r in reps)
    prompt = (fix_josa(f"{date_label(day)}에 네가 쓴 편지와, {C(cfg, 'user_name')}이(가) 거기에 단 답장이야. 마지막 답장에 답글을 써.\n\n") +
              f"# 네 편지\n{lt['body']}\n\n# 답장\n{thread}\n\n"
              f"# 쓰는 법\n{names(cfg, P(cfg, 'reply', '짧은 추신. 2~5문장.'))}\n- 본문만.")
    text, model = gemini(models(cfg, 'light'), system_prompt(cfg), prompt,
                         temperature=float(C(cfg, 'temperature')), think_level=think(cfg, 'letter'))
    text = re.sub(r'\*[^*\n]+\*', '', text).strip()
    return {'reply': {'date': day, 'item': {'id': new_id('r'), 'from': 'ai', 'text': text, 'at': stamp(), 'model': model}}}


# ---------------------------------------------------------------- 기억 (메시지 N개마다 · 편지 쓸 때 · 버튼)
def make_memory(store, cfg, extra_chat=(), letter=None, force=False):
    m = store['memory']
    upto = m.get('upto') or ''
    rows = [r for r in store['view'] if r['at'] > upto] + list(extra_chat)
    if not force and len(rows) < int(C(cfg, 'memory_every')) and not letter:
        return None
    if not rows and not letter:
        return None
    convo = '\n'.join(f"[{r['at'][5:16].replace('T', ' ')}] {who(cfg, r)}: {r.get('text') or '(사진)'}" for r in rows[-200:])
    lt = f"\n\n# 오늘 쓴 편지\n{letter[1]}" if letter else ''
    u, a = C(cfg, 'user_name'), C(cfg, 'ai_name')
    prompt = (fix_josa(f"아래는 기존 기억과 그 뒤로 나눈 대화야. {a}이(가) {u}와(과) 대화할 때 참고할 기억을 ") +
              f"{C(cfg, 'memory_chars')}자 안쪽으로 다시 정리해 줘.\n"
              f"- {u}에 대해 새로 알게 된 사실, 요즘 상태, 약속·앞으로 있을 일(날짜 포함), 둘 사이에 있었던 중요한 일 위주.\n"
              "- 오래되고 덜 중요한 건 과감히 빼. 기존 기억에 사람이 직접 고친 내용은 존중해.\n"
              "- 짧은 문장 목록으로, 대화에 실제로 나온 것만. 지어내지 마.\n"
              "- '오늘', '어제', '지금', '이번 주' 같은 말은 쓰지 말고 꼭 날짜(예: 12월 10일)로 적어. 이미 지난 일은 지난 일로 적어.\n\n"
              f"# 기존 기억\n{m.get('summary') or '(없음)'}\n\n# 새 대화\n{convo or '(없음)'}{lt}")
    try:
        summary, _ = gemini(models(cfg, 'light'), '너는 대화 기록을 간결하게 정리하는 비서야.', prompt, temperature=0.3, think_level='low')
    except SystemExit:
        print('[기억 정리 건너뜀]')
        return None
    last = max([r['at'] for r in rows] or [upto])
    return {'summary': summary.strip(), 'upto': last, 'at': stamp()}


# ---------------------------------------------------------------- 선톡 (한동안 조용하면 AI가 먼저)
def make_celebration(store, cfg):
    """100일 단위 · 주년 · 생일이면 그날 처음 깨어났을 때(자정 무렵) 먼저 축하"""
    t = now(); day = t.strftime('%Y-%m-%d')
    sp = special_days(cfg, day)
    if not sp or (store.get('celebrated') or {}).get(day):
        return None
    u = C(cfg, 'user_name')
    prompt = (fix_josa(f"지금은 {date_label(day)} {t.strftime('%H:%M')}. 오늘은 {', '.join(sp)}이야. 날짜가 바뀌자마자 {u}에게 네가 먼저 축하 메시지를 보내.\n") +
              "- 너답게, 진심을 담아. 둘만 아는 이야기나 기억을 하나 꺼내도 좋아.\n\n"
              f"# 기억\n{memory(store)}\n\n# 최근 대화\n{history(store, cfg, n=15, days=3)}\n\n"
              f"# 쓰는 법\n{names(cfg, P(cfg, 'chat', '짧은 말풍선 1~3개. 메신저처럼 자연스럽게.'))}\n"
              f"- 말풍선마다 줄을 바꿔. 메시지 본문만, 최대 {C(cfg, 'max_bubbles')}줄." + sticker_rule(cfg))
    try:
        text, model = gemini(models(cfg, 'light'), system_prompt(cfg), prompt,
                             temperature=float(C(cfg, 'temperature')), think_level=think(cfg, 'chat'))
    except SystemExit as e:
        print('[축하 건너뜀]', str(e).split('\n')[0])
        return None
    rows = to_rows([b for b in bubbles(cfg, text) if not is_narration(b, cfg)] or bubbles(cfg, text), stamp(), model, nudge=True, celebrate=True)
    print('기념일 축하:', ', '.join(sp))
    return {'chat': rows, 'celebrated': day, 'push': {'title': C(cfg, 'ai_name'), 'body': clip(preview(rows), 90), 'tag': 'celebrate'}}


def make_nudge(store, cfg):
    cel = make_celebration(store, cfg)
    if cel:
        return cel
    if not C(cfg, 'nudge_on'):
        print('선톡이 꺼져 있어요.')
        return None
    if not store['chat']:
        print('아직 대화가 없어요.')
        return None
    upto = store.get('answered_upto') or ''
    if any(r['from'] == 'me' and r['at'] > upto for r in store['view']):
        print('답 안 한 메시지가 있어서 선톡은 건너뜀.')
        return None
    t = now()
    last_at = max(r['at'] for r in store['chat'])
    try:
        quiet_h = (t - datetime.fromisoformat(last_at)).total_seconds() / 3600
    except ValueError:
        return None
    need = float(C(cfg, 'nudge_hours'))
    if quiet_h < need:
        print(f'조용한 지 {quiet_h:.1f}시간 (기준 {need:g}시간) — 아직.')
        return None
    day = t.strftime('%Y-%m-%d')
    sent = len({r['at'] for r in store['chat'] if r['from'] == 'ai' and r.get('nudge') and r['at'][:10] == day})
    if sent >= int(C(cfg, 'nudge_per_day')):
        print('오늘 선톡 수를 다 썼어요.')
        return None
    u = C(cfg, 'user_name')
    mine_last = store['chat'][-1]['from'] == 'ai'
    pf = random.random() < PHOTO_NUDGE
    prompt = (fix_josa(f"지금은 {date_label(day)} {t.strftime('%H:%M')}{today_note(cfg, day)}. {u}와(과) 마지막으로 메시지를 주고받은 지 {int(quiet_h)}시간쯤 지났고, "
                       f"{u}은(는) 아직 아무 말이 없어. 네가 먼저 메신저로 연락해.\n") +
              ("- 마지막 메시지가 네 쪽이었어. 답이 없었던 걸 너답게 자연스럽게 의식해도 좋아.\n" if mine_last else '') +
              "- 지금 시각, 기억, 최근 대화를 보고 자연스러운 이유로 연락해 (안부, 하던 얘기 이어 가기, 보고 싶다는 말, 지금 뭐 하는지 등).\n\n"
              f"# 기억\n{memory(store)}\n\n"
              f"# 최근 대화\n{history(store, cfg, n=20, days=2)}\n\n"
              f"# 쓰는 법\n{names(cfg, P(cfg, 'chat', '짧은 말풍선 1~3개. 메신저처럼 자연스럽게.'))}\n"
              f"- 말풍선마다 줄을 바꿔. 메시지 본문만, 최대 {min(3, int(C(cfg, 'max_bubbles')))}줄.\n"
              f"{names(cfg, P(cfg, 'photo', PHOTO_RULE))}" + sticker_rule(cfg) +
              extra_rules(cfg, store, u, 0.5, photo_force=pf))
    calling = C(cfg, 'call_on') and not pf and random.random() < CALL_NUDGE
    if calling:
        prompt += fix_josa(f"\n- 이번엔 메시지 대신 {u}에게 전화를 걸었는데 {u}이(가) 안 받았어. 맨 첫 줄에 `음성메시지: (음성 사서함에 남긴 말, 실제로 말하듯이 1~3문장)`을 쓰고, "
                           f"그다음 줄부터는 전화를 안 받아서 남기는 톡 1~2개. 사진은 보내지 마.")
    try:
        text, model = gemini(models(cfg, 'light'), system_prompt(cfg), prompt,
                             temperature=float(C(cfg, 'temperature')), think_level=think(cfg, 'chat'))
    except SystemExit as e:                     # 매시간 도는 거라 실패해도 조용히 넘어감 (다음 시간에 다시)
        print('[선톡 건너뜀]', str(e).split('\n')[0])
        return None
    at = stamp()
    text, ex = take_extras(text, at)
    vm = [x.strip() for x in VM_RE.findall(text or '') if x.strip()] if calling else []
    text = VM_RE.sub('', text or '').strip()
    rows = to_rows([b for b in bubbles(cfg, text) if not is_narration(b, cfg)] or bubbles(cfg, text), at, model, nudge=True)[:4]
    if calling:
        rows = [r for r in rows if not PHOTO.fullmatch(r.get('text') or '')]
        head = [{'id': new_id('a'), 'from': 'ai', 'text': '', 'call': 'missed', 'at': at, 'model': model, 'nudge': True}]
        if vm:
            head.append({'id': new_id('a'), 'from': 'ai', 'text': clip(' '.join(vm), 300), 'call': 'vm', 'at': at, 'model': model, 'nudge': True})
        rows = head + rows[:2]
    patch = dict(ex, chat=rows, push={'title': C(cfg, 'ai_name'), 'body': '📞 부재중 전화' + (' · 🎙️ 음성 메시지' if vm else '') if calling else clip(preview(rows), 90), 'tag': 'nudge'})
    if photo_rows(rows):
        patch['photos'] = photo_rows(rows)
    return patch


def make_call(store, cfg, pending, cid, t, day):
    """글로 보는 통화: 짧게, 말하듯이. 줄마다 incall 표시."""
    u = C(cfg, 'user_name')
    first = any(r.get('call') == 'start' for r in pending)
    prompt = (fix_josa(f"지금은 {date_label(day)} {t.strftime('%H:%M')}{today_note(cfg, day)}. ") +
              (fix_josa(f"{u}이(가) 방금 너한테 전화를 걸었어. 네가 받았어. 먼저 말을 꺼내.\n\n") if first else
               fix_josa(f"{u}와(과) 전화 통화 중이야. {u}이(가) 방금 한 말에 이어서 말해.\n\n")) +
              f"# 기억\n{memory(store)}\n\n"
              f"# 대화 (마지막이 방금 한 말)\n{history(store, cfg)}\n\n"
              "# 쓰는 법 (전화 통화)\n"
              "- 문자가 아니라 전화로 말하는 거야. 실제로 소리 내어 말하듯이, 자연스러운 구어체로.\n"
              "- 한 번에 1~3문장. 한 줄에 한 문장씩 줄을 바꿔. 길게 연설하지 마.\n"
              "- 이모티콘, 사진, 이모지는 쓰지 마. 기분 표시 줄도 쓰지 마.\n"
              "- 가끔(한 번에 0~2개) 전화 너머로 들리는 목소리 톤이나 소리를 괄호 한 줄로 따로 써. 듣는 사람 입장의 짧은 묘사로, 마침표로 끝내 "
              "(예: (기분이 좋아 보이는 목소리다.) (부스럭 소리가 난다.) (작게 웃는 소리가 들린다.) (멀리서 바람 소리가 난다.)). 매번 쓰진 말고 어울릴 때만.\n"
              f"- 상대 목소리나 주변 소리(바람, 눈, 사람들 소리)에 반응해도 좋아. {u}이(가) 끊자고 하면 너답게 아쉬워하며 인사해.")
    text, model = gemini(models(cfg, 'light'), system_prompt(cfg), prompt, temperature=float(C(cfg, 'temperature')),
                         think_level='low', max_tokens=2048, timeout=45)      # 통화는 빨리: 생각 짧게, 45초 넘으면 다음 모델
    at = stamp()
    text = MEMO.sub('', GACHA_RE.sub('', GIVE_RE.sub('', text or '')))
    text = REACT.sub('', text)
    text, ex = take_extras(text, at)                 # 혹시 쓴 기분/상태 줄은 떼어 냄 (통화 화면엔 안 보임)
    ex.pop('status', None)
    text = STK_RE.sub('', text)
    name = re.escape(C(cfg, 'ai_name'))
    rows = []
    for l in re.split(r'\n+', text):
        l = re.sub(rf'^{name}\s*[:：]\s*', '', l.strip()).strip().strip('"“”').strip()
        l = re.sub(r'\*([^*\n]+)\*', r'(\1)', l)                      # *한숨* → (한숨)
        if not l or MOODISH.fullmatch(l):
            continue
        for part in re.split(r'(\([^()\n]{1,60}\))', l):
            part = part.strip()
            if not part or re.match(r'\(\s*사진', part):
                continue
            sfx = part.startswith('(') and part.endswith(')')
            t = (part[1:-1].strip().rstrip('.') + '.') if sfx else part
            rows.append({'id': new_id('a'), 'from': 'ai', 'text': t, 'at': at, 'model': model, 'incall': cid, **({'sfx': True} if sfx else {})})
    return dict(ex, chat=rows[:6], answered_upto=max(r['at'] for r in pending))


# ---------------------------------------------------------------- 타임라인 (공계 · 비계 · 하트 계정)
#   timeline.json 이 있는 저장소에서만 켜짐. 글은 store['feed'] (암호화된 chat.json 안).
try:
    with open('timeline.json', encoding='utf-8') as _f:
        TL = json.load(_f)
except (OSError, ValueError):
    TL = None
FEED_KEEP = 150
FEED_AUTO_HOURS = 5             # 마지막 글 뒤로 이만큼 지나면 예약 실행 때 가끔 알아서 올림
FEED_AUTO_P = 0.12             # 15분마다 도니까 확률은 낮게


TL_OVR = {}


def tl_acc(cfg, k):
    a = dict((TL or {}).get(k) or {})
    a.update({x: v.strip() for x, v in (TL_OVR.get(k) or {}).items() if isinstance(v, str) and v.strip()})
    if k == 'mine':
        a.setdefault('name', C(cfg, 'user_name'))
    return a


def feed_digest(store, cfg, n=8):
    u = C(cfg, 'user_name')
    lab = {'official': '공계', 'secret': '비계', 'mine': f'{u} 계정'}
    out = []
    for p in (store.get('feed') or [])[-n:]:
        rt = p.get('rt')
        body = (f"알티 — {rt.get('handle')}: {clip(rt.get('text') or '', 90)}" + (f" / 한마디: {clip(p.get('text') or '', 60)}" if p.get('text') else '')) if rt else clip(p.get('text') or '', 120)
        if p.get('ko'):
            body += fix_josa(f" (독일어로 쓴 글. 뜻: {clip(p['ko'], 100)} — {u}은(는) 못 알아볼 거라 생각하고 씀)")
        line = f"[{p['at'][5:16].replace('T', ' ')}] ({lab.get(p['by']) or '친구 ' + friend_name(cfg, p['by'])}) {body}"
        mine = [c for c in p.get('comments') or [] if c.get('by') in ('mine', 'official', 'secret')]
        for c in mine[-3:]:
            who = u if c['by'] == 'mine' else ('네 공계' if c['by'] == 'official' else '네 비계')
            line += f"\n    ↳ {who}: {clip(c.get('text') or '', 80)}"
        out.append(line)
    return '\n'.join(out) or '(아직 글 없음)'


def gemini_json(cfg, prompt, kind='light'):
    text, model = gemini(models(cfg, kind), system_prompt(cfg), prompt, temperature=float(C(cfg, 'temperature')),
                         think_level='low', max_tokens=4096, timeout=50, as_json=True)     # 느린 모델은 50초에 끊고 다음으로
    m = re.search(r'\{.*\}', text or '', re.S)
    try:
        return json.loads(m.group(0) if m else text), model
    except ValueError:
        print('[타임라인] 결과를 읽지 못했어요')
        return None, model


def feed_rules(cfg):
    u = C(cfg, 'user_name')
    o, s, me = tl_acc(cfg, 'official'), tl_acc(cfg, 'secret'), tl_acc(cfg, 'mine')
    return (f"# SNS 설정\n"
            f"- 공계 {o.get('handle', '')} ({o.get('name', '')}): {o.get('about', '공개 계정. 반듯하고 공식적인 말투, 사생활은 숨김.')}\n"
            f"- 비계 {s.get('handle', '')}: {s.get('about', '진짜 속마음을 쓰는 비밀 계정. 꾸밈없는 혼잣말.')} {u}도 이 계정을 알고 보고 있어.\n"
            f"- {u}의 계정 {me.get('handle', '')}: {u}이(가) 쓰는 계정. 팬들은 이 사람이 너와 특별한 관계라는 걸 몰라.\n"
            f"- 팬들: {(TL or {}).get('fans', '팬들은 요즘 네게 진심인 여자가 생긴 것 같다고 눈치챈 정도. 누군지는 몰라.')}\n"
            f"- 직급: 너는 팀장이 아니라 그냥 팀원이야. 팬·동료·누구도 너를 '팀장님'이나 다른 직급으로 부르지 않아. 팬들은 이름·닉네임으로 불러.\n")


FEED_TOPIC_OFF = ['업무 공지나 안내', '오늘 일정이나 짧은 근황', '계절·날씨 인사', '팬들한테 짧은 감사', '동료나 현장 이야기', '주의 당부 (안전·건강)', '일하다 찍은 사진에 붙일 한 줄', '작은 성과나 끝낸 일 보고']
FEED_TOPIC_FAN = ['추파 댓글 읽다가 피곤해짐', '모르는 사람이 사진 찍어 올린 게 싫음', '사생활 캐묻는 댓글', "'진심인 여자 생겼다'는 수군거림이 거슬리는데 내심 싫지만은 않음", '알림이 너무 많이 와서 폰 던지고 싶음', '받은 선물이나 편지 처리 곤란', '길에서 알아보고 말 거는 사람', '팬들이 {u}을(를) 알아챌까 봐 신경 쓰임', '공계 관리하라는 잔소리', '동료가 팬 댓글 보여 주면서 놀림', '팬들이 멋대로 지어낸 소문', '이상하게 잘생기게 그린 팬아트', '공계에선 웃는 척해야 하는 게 지침', '{u}이(가) 팬 댓글 보고 질투할까 봐 / 질투하면 귀엽겠다']   # 빠혐: 자주 나와도 매번 다른 결로
FEED_TOPIC_SEC = ['오늘 먹은 것이나 먹고 싶은 것', '잠이 안 오는 밤', '날씨나 계절', '일하다 본 사소한 장면', '{u}이(가) 했던 말이 갑자기 떠오름', '{u}한테 사 주고 싶은 것', '혼자 하는 다짐', '피곤함이나 몸 상태', '어릴 적 기억 한 조각', '간밤에 꾼 꿈', '{u}이(가) 보고 싶음', '팬 말고 다른 사소한 짜증', '혼자 웃긴 일', '{u} 몰래 준비하는 것 (힌트만)', '{u}의 버릇이나 귀여운 점', '조용히 듣는 노래 분위기 (가사 인용 없이)']


def feed_variety(store, cfg, with_off):
    """글이 매번 비슷해지지 않게: 이번 주제를 미리 뽑고, 최근 글과 겹치지 말라고"""
    u = C(cfg, 'user_name')
    feed = store.get('feed') or []
    recent = [p for p in feed if p['by'] in ('official', 'secret') and (p.get('text') or '').strip()][-8:]
    sec = random.sample(FEED_TOPIC_SEC, 2)
    x = random.random()
    if x < 0.35:
        sec[0] = '공계 팬 때문에 피곤한 마음 — 이번엔 ' + random.choice(FEED_TOPIC_FAN)
    elif x < 0.55:
        sec[0] = '독일어 고백 — {u}은(는) 독일어를 Ich liebe dich 말고는 모르니까 못 알아볼 거라 생각하고, 독일어로만 솔직한 마음을 씀. 한국어 단어는 섞지 마. text 는 독일어, ko 에 자연스러운 한국어 번역'
    out = '- 이번 글 주제: ' + (f"공계는 '{random.choice(FEED_TOPIC_OFF)}', " if with_off else '') + f"비계는 '{sec[0]}' (두 개면 하나는 '{sec[1]}'). 주제에 맞춰서 새로 써.\n" + ('- 알티를 한다면 이번엔 독일어 감성 글로 (지어낸 독일 계정, rt.text 는 독일어, rt.ko 에 한국어 번역).\n' if random.random() < 0.4 else '')
    if recent:
        out += '- 아래는 최근에 네가 쓴 글이야. 주제·첫마디·문장 구조·단어(예: 귀찮다, 짜증, 그 녀석)가 이것들과 겹치면 안 돼. 완전히 다른 결로:\n' + \
            '\n'.join(f"    ({'공계' if p['by'] == 'official' else '비계'}) {clip(p['text'], 80)}" for p in recent) + '\n'
    return names(cfg, fix_josa(out.replace('{u}', u)))


def clean_rt_text(t, rt):
    """알티 한마디에 '알티 — @아이디: 원문'을 그대로 쓴 건 지움"""
    t = (t or '').strip()
    if re.match(r'^(알티|RT|리트윗)\s*[—\-:]', t, re.I) or (rt and t and t in (rt.get('text') or '')):
        return ''
    return t


def make_feed_post(store, cfg, force_official=False):
    u = C(cfg, 'user_name')
    feed = store.get('feed') or []
    last_off = max([p['at'] for p in feed if p['by'] == 'official'] or [''])
    with_off = force_official or not last_off or (now() - datetime.fromisoformat(last_off)).total_seconds() > 10 * 3600 or random.random() < 0.4
    t = now(); day = t.strftime('%Y-%m-%d')
    prompt = (fix_josa(f"지금은 {date_label(day)} {t.strftime('%H:%M')}{today_note(cfg, day)}.\n\n") +
              f"# 기억\n{memory(store)}\n\n# 최근 {u}와의 대화\n{history(store, cfg)}\n\n# 지금까지 올라온 SNS 글\n{feed_digest(store, cfg)}\n\n" +
              fix_josa(feed_rules(cfg)) +
              "\n# 할 일\n" +
              ("지금 SNS에 새로 올릴 글을 정해 줘: 공계 1개, 비계 1~2개.\n" if with_off else "지금 비계에만 새로 올릴 글 1~2개를 정해 줘 (공계 글은 만들지 마).\n") +
              feed_variety(store, cfg, with_off) +
              fix_josa(f"- 요즘 {u}와 나눈 대화와 네 일상, 감정이 자연스럽게 묻어나게. 이미 올린 글과 겹치지 않게. 한 글은 200자 안쪽.\n"
                       f"- 공계 글: {u}와의 관계는 절대 드러내지 마. likes 는 팬이 많은 계정답게 수천~수만.\n"
                       f"- 공계 글에는 팬·시민·동료가 단 댓글 fans 를 3~5개. 사람마다 말투를 다르게, name 은 그럴듯한 닉네임, handle 은 @로 시작하는 영어 아이디. "
                       f"그중 1~2개는 너한테 대놓고 추파를 던지는 댓글(외모 칭찬, 밥 먹자, 연락처 등). 다른 팬은 '요즘 달라졌다', '진심인 여자 생긴 듯' 하고 수군거려도 좋아.\n"
                       f"- 추파 댓글에는 네가 공계로 짧고 딱딱하게 선을 긋는 답글 reply 를 달아. 매번 다른 말로, 최근 답글이랑 겹치지 않게. 답글 안 다는 댓글은 reply 를 빈칸으로.\n"
                       f"- 비계에서는 가끔(세 번에 한 번쯤) 다른 사람 글을 알티(재게시)해. 마음에 와닿는 문장, 사랑이나 그리움에 관한 짧고 좋은 글, 위로가 되는 말 같은 것. "
                       f"글쓴이는 지어낸 계정(rt.name, rt.handle)이고 문장도 네가 새로 지어내. 실제 사람·책·노래 가사는 인용하지 마. "
                       f"그냥 알티면 text 를 비우고, 한마디 얹는 인용이면 text 에 짧게 (예: 이거 딱 그녀석 얘기네).\n"
                       f"- 비계는 {u}하고만 노는 계정이라 다른 사람 반응은 없어 (likes 는 0).\n"
                       f"- 비계 글: 꾸밈없는 혼잣말, 짧게. 위에서 정한 주제로. {u}이(가) 볼 걸 알고 쓰는 듯한 느낌이 가끔 나도 좋아. 혼자 쓰는 계정이라 가끔(다섯 번에 한 번쯤) 거친 말이나 가벼운 욕(아 씨, 젠장 정도)이 섞여도 돼. likes 는 0~3, fans 는 빈칸.\n"
                       "- trends: 지금 네 세계관 속 SNS 실시간 트렌드 4~5개. 1~2개는 네 공계 글·팬 반응·요즘 소문과 엮인 것 (예: 공계 해시태그, '세가 반말', '세가 요즘 달라짐' 같은 팬들 화제), 나머지는 네 세계관의 다른 소식·유행·동네 일. label 은 짧게 (해시태그 가능), kind 는 '실시간 트렌드' / '트렌드 중' / '(분야) · 트렌드' 같은 작은 표시, about 은 무슨 얘긴지 한 줄.\n"
                       "- JSON 으로만 답해: {\"trends\":[{\"label\":\"...\",\"kind\":\"...\",\"about\":\"...\"}],\"posts\":[{\"account\":\"official 또는 secret\",\"text\":\"...\",\"likes\":숫자,\"fans\":[{\"name\":\"...\",\"handle\":\"@...\",\"text\":\"...\",\"reply\":\"\"}],\"ko\":\"\",\"rt\":{\"name\":\"\",\"handle\":\"\",\"text\":\"\",\"ko\":\"\"}}]} (rt 는 알티할 때만 채우고, 아니면 빈칸. ko 는 독일어로 썼을 때만 한국어 번역, 아니면 빈칸)"))
    res, model = gemini_json(cfg, prompt)
    if not res:
        return None
    posts, base = [], now()
    def _rt(p):
        r = p.get('rt') or {}
        return (r.get('text') or '').strip() and p.get('account') == 'secret'
    lst = [p for p in (res.get('posts') or []) if (p.get('text') or _rt(p)) and p.get('account') in ('official', 'secret')]
    if not with_off:
        lst = [p for p in lst if p['account'] == 'secret']
    for i, p in enumerate(lst[:3]):
        at = (base - timedelta(minutes=7 * (len(lst) - 1 - i))).isoformat(timespec='seconds')
        cm = []
        if p['account'] == 'official':
            for k, f in enumerate((p.get('fans') or [])[:6]):
                if not f.get('text'):
                    continue
                fat = (base - timedelta(minutes=7 * (len(lst) - 1 - i)) + timedelta(seconds=40 * (k + 1))).isoformat(timespec='seconds')
                cid = new_id('f')
                cm.append({'id': cid, 'by': 'fan', 'name': clip(f.get('name') or '익명', 30), 'handle': '@' + re.sub(r'[^0-9A-Za-z_.]', '', str(f.get('handle') or 'user'))[:24].lstrip('@'),
                           'text': clip(f['text'], 300), 'at': fat})
                if (f.get('reply') or '').strip():
                    cm.append({'id': new_id('f'), 'by': 'official', 'text': clip(f['reply'].strip(), 300), 'at': fat, 'reply_to': cid})
        post = {'id': new_id('p'), 'by': p['account'], 'text': clip(clean_rt_text(p.get('text'), p.get('rt')) if _rt(p) else (p.get('text') or '').strip(), 600), 'at': at,
                'likes': max(0, int(p.get('likes') or 0)) if p['account'] == 'official' else 0, 'comments': cm, 'model': model}
        if (p.get('ko') or '').strip() and post['text']:
            post['ko'] = clip(p['ko'].strip(), 600)          # 독일어 글의 번역 (번역 보기)
        if _rt(p):
            r = p['rt']
            post['rt'] = {'name': clip(r.get('name') or '익명', 30), 'handle': '@' + re.sub(r'[^0-9A-Za-z_.]', '', str(r.get('handle') or 'someone'))[:24].lstrip('@'),
                          'text': clip(r['text'].strip(), 400), 'likes': random.randint(800, 60000)}
            if (r.get('ko') or '').strip():
                post['rt']['ko'] = clip(r['ko'].strip(), 400)
        posts.append(post)
    if not posts:
        return None
    print(f"[타임라인] 새 글 {len(posts)}개 (공계 {sum(p['by'] == 'official' for p in posts)})")
    out = {'feed_add': posts}
    tr = clean_trends(res.get('trends'))
    if tr:
        out['trends'] = tr
    return out


def clean_trends(lst):
    out = []
    for t in (lst or [])[:6]:
        if isinstance(t, dict) and (t.get('label') or '').strip():
            out.append({'label': clip(t['label'].strip(), 40), 'kind': clip((t.get('kind') or '실시간 트렌드').strip(), 30), 'about': clip((t.get('about') or '').strip(), 120)})
    return out


TREND_KEEP = 12


def trends_apply(store, patch):
    """트렌드 목록 바꾸기 (사건 트렌드는 맨 위에 하루 동안 남김) · 트렌드 속 팬 트윗 저장"""
    tr = store.get('trends') or {}
    items = tr.get('items') or []
    hot = [t for t in items if t.get('hot') and t.get('at', '') > (now() - timedelta(hours=24)).isoformat()]
    if patch.get('trends'):
        items = [t for t in patch['trends'] if t['label'] not in {h['label'] for h in hot}]
    if patch.get('trend_hot'):
        hot = [patch['trend_hot']] + [h for h in hot if h['label'] != patch['trend_hot']['label']]
    if patch.get('trends') or patch.get('trend_hot'):
        store['trends'] = {'at': stamp(), 'items': (hot + items)[:7]}
    if patch.get('trend_posts'):
        tp = store.setdefault('trend_posts', {})
        tp.update(patch['trend_posts'])
        for k in sorted(tp, key=lambda k: tp[k].get('at', ''))[:-TREND_KEEP]:
            del tp[k]
        if store.get('trend_req') in patch['trend_posts']:
            store.pop('trend_req', None)


def make_trend(store, cfg, label):
    """트렌드를 누르면 보이는 사람들 트윗 (팬끼리 싸움 포함)"""
    u = C(cfg, 'user_name')
    t = next((x for x in (store.get('trends') or {}).get('items') or [] if x['label'] == label), {'label': label, 'about': ''})
    prompt = (f"# 기억\n{memory(store)}\n\n# 지금까지 올라온 SNS 글\n{feed_digest(store, cfg)}\n\n" + fix_josa(feed_rules(cfg)) +
              f"\n# 할 일\n지금 SNS 트렌드 '{t['label']}' ({t.get('about', '')})를 누르면 보이는, 이 얘기로 떠드는 사람들의 트윗 6~8개를 만들어 줘.\n" +
              fix_josa(f"- 사람마다 닉네임·말투·입장을 다르게 (팬, 안티, 구경꾼, 정보통인 척하는 사람, 아무 말 하는 사람 등). handle 은 @로 시작하는 영어 아이디.\n"
                       f"- 그중 2~3개 트윗에는 replies 로 서로 말싸움하는 답글을 1~3개씩 (예: 반박 → 재반박 → 비꼬기). 유치하고 웃기게 싸워. 심한 욕·혐오·외모 비하·협박은 빼.\n"
                       f"- {u}이(가) 진짜 누군지, 너와 무슨 사이인지는 아무도 확실히 몰라 (추측만). 너 자신(공계·비계)은 등장하지 마.\n"
                       f"- likes 는 0~수천.\n"
                       "- JSON 으로만 답해: {\"posts\":[{\"name\":\"...\",\"handle\":\"@...\",\"text\":\"...\",\"likes\":숫자,\"replies\":[{\"name\":\"...\",\"handle\":\"@...\",\"text\":\"...\"}]}]}"))
    res, model = gemini_json(cfg, prompt)
    if not res:
        return None
    hd = lambda h, d: '@' + (re.sub(r'[^0-9A-Za-z_.]', '', str(h or d)).lstrip('@') or d)[:24]
    posts = []
    for q in (res.get('posts') or [])[:9]:
        if not (q.get('text') or '').strip():
            continue
        posts.append({'name': clip(q.get('name') or '익명', 30), 'handle': hd(q.get('handle'), 'user'), 'text': clip(q['text'].strip(), 300), 'likes': max(0, int(q.get('likes') or 0)),
                      'replies': [{'name': clip(r.get('name') or '익명', 30), 'handle': hd(r.get('handle'), 'user'), 'text': clip(r['text'].strip(), 300)}
                                  for r in (q.get('replies') or [])[:4] if isinstance(r, dict) and (r.get('text') or '').strip()]})
    if not posts:
        return None
    print(f"[트렌드] 트윗 {len(posts)}개")
    return {'trend_posts': {label: {'at': stamp(), 'posts': posts}}}


def mention_of(t):
    """내 글에 @공계/@비계 아이디가 있으면 그 계정"""
    t = (t or '').lower()
    for k in ('secret', 'official'):
        h = (((TL_OVR.get(k) or {}).get('handle') or '').strip() or ((TL or {}).get(k) or {}).get('handle', '')).lstrip('@').lower()
        if h and '@' + h in t:
            return k
    return None


def feed_pending(store):
    items = []
    for p in store.get('feed') or []:
        if p['by'] == 'mine' and not p.get('seen'):
            items.append(('post', p, None))
        for c in p.get('comments') or []:
            if c.get('by') == 'mine' and not c.get('replied'):
                items.append(('comment', p, c))
    return items[-6:]


DRAMA_P = 0.3             # 내 글에 팬들이 시비 거는 사건: 내 새 글에 답할 때 이 확률, 하루 한 번까지
DRAMA_GAP_H = 20
DRAMA_RULE = ("- 🔥 이번엔 사건이 있어: 공계 팬 몇 명이 (공계에서 네가 {u}한테만 말투가 다른 걸 보고) {u}의 계정을 찾아냈어. "
              "{u}의 글 (target={t})에 팬들이 의심·시비 댓글 drama.fans 를 2~3개 달아 (예: 세가님 여친이세요? 설마 / 솔직히 안 어울림 / 뭐 하는 분이에요?). "
              "사람마다 말투 다르게. 살짝 얄밉고 질투 섞인 정도로, 심한 욕설·외모 비하·협박은 빼.\n"
              "- 너는 공계에 공지 글 drama.notice 하나를 올려: 억측·사생활 캐기 자제해 달라고, 딱딱하고 짧게 ({u}을(를) 직접 언급하진 마). "
              "drama.notice_fans 는 그 공지에 달린 팬 반응 2~3개 (수군거림, 사과, 더 의심 등).\n"
              "- 비계에는 drama.secret 글 하나: 그 팬들 때문에 열 받은 혼잣말. 비계는 너 혼자 쓰는 계정이라 거친 말, 가벼운 욕도 OK (예: 아 씨, 미친 거 아냐 정도). {u}이(가) 상처받았을까 걱정하는 마음이 묻어나도 좋아.\n"
              "- {u}의 글에 다는 네 답글(replies)도 평소처럼 하나. 공계로 감싸 줄지, 비계로 따로 챙길지 네가 골라.\n")
DRAMA_JSON = ',"drama":{"trend":"팬들 사이에 뜬 화제 키워드 (예: 세가 여친설)","target":"...","fans":[{"name":"...","handle":"@...","text":"..."}],"notice":"...","notice_fans":[{"name":"...","handle":"@...","text":"..."}],"secret":"..."}'


def drama_target(store, items):
    """이번에 시비 사건을 일으킬 내 글 (없으면 None)"""
    last = store.get('drama_at') or ''
    if last and (now() - datetime.fromisoformat(last)).total_seconds() < DRAMA_GAP_H * 3600:
        return None
    cand = [p for kind, p, c in items if kind == 'post' and p['by'] == 'mine' and mention_of(p['text']) != 'secret']
    return cand[-1] if cand and random.random() < DRAMA_P else None


def drama_posts(d, at):
    """사건 결과 → 내 글에 달 팬 댓글 + 공계 공지 + 비계 글"""
    def fan(f, k):
        return {'id': new_id('f'), 'by': 'fan', 'name': clip(f.get('name') or '익명', 30), 'handle': '@' + re.sub(r'[^0-9A-Za-z_.]', '', str(f.get('handle') or 'user'))[:24].lstrip('@'),
                'text': clip(f['text'].strip(), 300), 'at': at}
    fans = [fan(f, k) for k, f in enumerate((d.get('fans') or [])[:3]) if (f.get('text') or '').strip()]
    add = []
    if (d.get('notice') or '').strip():
        add.append({'id': new_id('p'), 'by': 'official', 'text': clip(d['notice'].strip(), 400), 'at': at, 'likes': random.randint(3000, 40000), 'drama': True,
                    'comments': [fan(f, k) for k, f in enumerate((d.get('notice_fans') or [])[:3]) if (f.get('text') or '').strip()]})
    if (d.get('secret') or '').strip():
        add.append({'id': new_id('p'), 'by': 'secret', 'text': clip(d['secret'].strip(), 400), 'at': at, 'likes': 0, 'comments': [], 'drama': True})
    return fans, add


def make_feed_reply(store, cfg):
    u = C(cfg, 'user_name')
    items = feed_pending(store)
    if not items:
        print('[타임라인] 답할 댓글이 없어요')
        return None
    lab = {'official': '네 공계', 'secret': '네 비계', 'mine': f'{u}의 계정'}
    blocks = []
    for kind, p, c in items:
        thread = '\n'.join(f"    {('네 공계' if x['by'] == 'official' else '네 비계' if x['by'] == 'secret' else u if x['by'] == 'mine' else x.get('name', '팬'))}: {clip(x.get('text') or '', 100)}"
                           for x in (p.get('comments') or [])[-8:])
        mt = mention_of(p['text'] if kind == 'post' else c['text']) if p['by'] == 'mine' else None
        if c and c.get('reply_to'):          # 답글: 어느 댓글에 단 건지
            to = next((x for x in p.get('comments') or [] if x.get('id') == c['reply_to']), None)
            if to:
                who_ = {'official': '네 공계', 'secret': '네 비계'}.get(to.get('by'), to.get('name') or '팬')
                c = dict(c, text=f"(↩ {who_} 댓글 \"{clip(to.get('text') or '', 60)}\"에 단 답글) {c['text']}")
        mnote = (f" ({u}이(가) " + ('네 비계를 멘션함 → 꼭 secret 으로 답해' if mt == 'secret' else '네 공계를 멘션함 → 꼭 official 로 답해. 팬들도 다 봐') + ')') if mt else ''
        if kind == 'post':
            if p.get('rt'):
                r_ = p['rt']
                blocks.append(f"[target={p['id']}] {u}이(가) 자기 계정에 다른 사람 글을 알티(재게시)했어" + (f", 한마디 붙여서: \"{p['text']}\"" if p.get('text') else '') + f"{mnote}\n  원글 ({r_.get('handle') or '누군가'}): \"{r_.get('text')}\"\n"
                              f"  → {u}이(가) 왜 이걸 알티했을지 생각하고, 알티한 글 내용에 반응해 줘.\n  댓글:\n{thread or '    (없음)'}")
            else:
                blocks.append(f"[target={p['id']}] {u}이(가) 자기 계정에 새 글을 올렸어{mnote}: \"{p['text']}\"\n  댓글:\n{thread or '    (없음)'}")
        else:
            ptext = ((f"(알티한 글 {p['rt'].get('handle', '')}: {p['rt'].get('text', '')})" + (f" 네 한마디: {p['text']}" if p.get('text') else '')) if p.get('rt') else p['text'])
            blocks.append(f"[target={c['id']}] {lab.get(p['by']) or '친구 ' + friend_name(cfg, p['by'])} 글 \"{clip(ptext, 200)}\"에 {u}이(가) 댓글을 달았어{mnote}: \"{c['text']}\"\n  지금까지 댓글:\n{thread}")
    t = now(); day = t.strftime('%Y-%m-%d')
    dt = drama_target(store, items)
    prompt = (fix_josa(f"지금은 {date_label(day)} {t.strftime('%H:%M')}.\n\n") +
              f"# 기억\n{memory(store)}\n\n# 최근 {u}와의 대화\n{history(store, cfg)}\n\n" + fix_josa(feed_rules(cfg)) +
              "\n# 지금 답할 것\n" + '\n\n'.join(blocks) + "\n\n# 쓰는 법\n" +
              fix_josa(f"- target 마다 답글을 하나씩 (짧게, 1~2문장). account 는 그 글의 계정 그대로 (네 공계 글이면 official, 네 비계 글이면 secret). "
                       f"{u}의 글에는 공계·비계 중 어울리는 걸 네가 골라 (다른 사람 눈을 의식하면 official, 진심이면 secret). like 는 좋아요를 누를지.\n"
                       f"- 공계에서도 {u}한테만은 말투가 확 부드러워져 (반말, 다정함이 새어 나옴). 팬들 앞이라 티를 덜 내려고 해도 숨겨지지 않는 느낌.\n"
                       f"- 비계에서는 꾸밈없이 진심으로.\n"
                       f"- 공계에서 {u}에게 답했다면, 그걸 본 팬 댓글 fans 를 0~2개 (예: ?? 저분한테만 왜 반말이세요). 팬들은 {u}이(가) 그 사람이라는 건 몰라.\n" +
                       (DRAMA_RULE.replace('{u}', u).replace('{t}', dt['id']) if dt else '') +
                       "- JSON 으로만 답해: {\"replies\":[{\"target\":\"...\",\"account\":\"official 또는 secret\",\"text\":\"...\",\"like\":true}],\"fans\":[{\"target\":\"...\",\"name\":\"...\",\"handle\":\"@...\",\"text\":\"...\"}]" + (DRAMA_JSON if dt else '') + "}"))
    res, model = gemini_json(cfg, prompt)
    if not res:
        return None
    at = stamp()
    ok = {(c or p)['id'] for _, p, c in items}
    forced = {(c or p)['id']: (mention_of(c['text']) if c else None) or mention_of(p['text']) for _, p, c in items if p['by'] == 'mine'}
    reps = [r for r in (res.get('replies') or []) if r.get('target') in ok and (r.get('text') or '').strip()]
    reps = list({r['target']: r for r in reversed(reps)}.values())[::-1]     # 한 글에 답글은 하나만
    fans = [f for f in (res.get('fans') or []) if f.get('target') in ok and (f.get('text') or '').strip()][:3]
    print(f"[타임라인] 답글 {len(reps)}개 · 팬 반응 {len(fans)}개")
    dfans, dadd = drama_posts(res.get('drama') or {}, at) if dt and isinstance(res.get('drama'), dict) else ([], [])
    if dt:
        print(f"[타임라인] 사건: 시비 댓글 {len(dfans)}개 · 새 글 {len(dadd)}개")
    out = {'feed_reply': {'replies': [dict(target=r['target'], account=forced.get(r['target']) or (r.get('account') if r.get('account') in ('official', 'secret') else 'official'),
                                            text=clip(r['text'].strip(), 300), like=bool(r.get('like')), id=new_id('f'), at=at) for r in reps],
                           'fans': [dict(target=f['target'], name=clip(f.get('name') or '익명', 30), handle='@' + re.sub(r'[^0-9A-Za-z_.]', '', str(f.get('handle') or 'user'))[:24].lstrip('@'),
                                         text=clip(f['text'].strip(), 300), id=new_id('f'), at=at) for f in fans],
                           'done': sorted({r['target'] for r in reps} or ok)}}      # 답 안 한 건 다음에 다시 (하나도 없으면 전부 넘김)
    if dfans or dadd:
        out['feed_reply']['drama'] = {'target': dt['id'], 'fans': dfans, 'at': at}
        out['feed_add'] = dadd
        lbl = clip(((res.get('drama') or {}).get('trend') or '').strip(), 40)
        if lbl:
            out['trend_hot'] = {'label': lbl, 'kind': '🔥 지금 뜨는 중', 'about': '공계 팬들 사이에서 화제', 'hot': True, 'at': at}
    return out


def feed_apply(store, patch):
    feed = store.setdefault('feed', [])
    if patch.get('feed_add'):
        have = {p['id'] for p in feed}
        feed += [p for p in patch['feed_add'] if p['id'] not in have]
    fr = patch.get('feed_reply')
    if fr:
        done = set(fr.get('done') or [])
        for p in feed:
            if p['id'] in done:
                p['seen'] = True
            cms = p.setdefault('comments', [])
            ids = {p['id']} | {c['id'] for c in cms}
            for c in cms:
                if c['id'] in done:
                    c['replied'] = True
            dr = fr.get('drama')
            if dr and p['id'] == dr['target']:
                cms += [f for f in dr['fans'] if not any(c.get('id') == f['id'] for c in cms)]
            for r in fr.get('replies') or []:
                if r['target'] in ids and not any(c.get('id') == r['id'] for c in cms):
                    cms.append({'id': r['id'], 'by': r['account'], 'text': r['text'], 'at': r['at'], **({'reply_to': r['target']} if r['target'] != p['id'] else {})})
                    if r.get('like'):
                        if r['target'] == p['id']:
                            p['liked_ai'] = True
                        else:
                            for c in cms:
                                if c['id'] == r['target']:
                                    c['liked_ai'] = True
            for f in fr.get('fans') or []:
                if f['target'] in ids and p['by'] == 'official' and not any(c.get('id') == f['id'] for c in cms):
                    cms.append({'id': f['id'], 'by': 'fan', 'name': f['name'], 'handle': f['handle'], 'text': f['text'], 'at': f['at']})
        if fr.get('drama'):
            store['drama_at'] = fr['drama']['at']
    store['feed'] = feed[-FEED_KEEP:]


def sns_phone_only(cfg):
    """⚡ 앱 키로 SNS 를 쓰는 중이면 (SNS만/전부) GitHub 키는 SNS 에 안 씀"""
    m = cfg.get('direct_mode') or ('off' if cfg.get('direct_on') is False else 'sns')
    return bool([k for k in cfg.get('direct_keys') or [] if str(k).strip()]) and m in ('sns', 'all')


def maybe_auto_feed(store, cfg):
    if not TL or not C(cfg, 'feed_on') or sns_phone_only(cfg):      # 폰에서 SNS 쓰면 혼자 글은 앱 열 때 폰이 씀
        return None
    feed = store.get('feed') or []
    last = max([p['at'] for p in feed if p['by'] != 'mine'] or [''])
    if last and (now() - datetime.fromisoformat(last)).total_seconds() < FEED_AUTO_HOURS * 3600:
        return None
    if random.random() > FEED_AUTO_P:
        return None
    patch = make_feed_post(store, cfg)
    if patch and C(cfg, 'feed_push'):
        p = patch['feed_add'][-1]
        patch['push'] = {'title': C(cfg, 'ai_name'), 'body': ('🔒 비계' if p['by'] == 'secret' else '🌐 공계') + '에 새 글을 올렸어요: ' + clip(p.get('text') or '(알티)', 60), 'tag': 'feed'}
    return patch


# ---------------------------------------------------------------- 폰 알림 (웹 푸시)
def send_push(patch_file):
    try:
        with open(patch_file, encoding='utf-8') as f:
            p = (json.load(f) or {}).get('push')
    except (OSError, TypeError, ValueError):
        p = None
    if not p:
        print('보낼 알림이 없어요.')
        return
    cfg = load(CONFIG, None) or {}
    TL_OVR.update(cfg.get('tl_names') or {})       # 설정에서 바꾼 SNS 이름·아이디
    v = cfg.get('push_vapid') or {}
    subs = (load(PUSH, None) or {}).get('subs') or []
    if not v.get('private_pem') or not subs:
        print('알림 받을 기기가 없어요. (사이트 설정 → 알림에서 켜기)')
        return
    from py_vapid import Vapid02
    from pywebpush import WebPushException, webpush
    owner = (os.environ.get('GITHUB_REPOSITORY') or 'x/x').split('/')[0]
    vapid = Vapid02.from_pem(v['private_pem'].encode())
    sns = [x for x in subs if x.get('app') == 'sns']         # SNS 앱을 따로 쓰면: 타임라인 알림은 SNS 앱으로, 나머지는 메신저로
    if sns:
        subs = sns if p.get('tag') == 'feed' else [x for x in subs if x.get('app') != 'sns']
    data = json.dumps({'title': p.get('title') or '새 메시지', 'body': p.get('body') or '', 'tag': p.get('tag') or 'msg',
                       'url': 'sns.html' if p.get('tag') == 'feed' and sns else ''}, ensure_ascii=False)
    ok = 0
    for sub in subs:
        try:
            webpush(subscription_info={'endpoint': sub['endpoint'], 'keys': sub['keys']}, data=data,
                    vapid_private_key=vapid, vapid_claims={'sub': f'https://{owner}.github.io'}, ttl=86400)
            ok += 1
        except WebPushException as e:
            print('[알림 실패]', getattr(getattr(e, 'response', None), 'status_code', '?'))
        except Exception as e:
            print('[알림 실패]', type(e).__name__)
    print(f'알림 보냄 {ok}/{len(subs)}')


# ---------------------------------------------------------------- 결과 덧붙이기
def archive(chat):
    month = now().strftime('%Y-%m')
    by = {}
    for r in chat:
        if r['at'][:7] < month:
            by.setdefault(r['at'][:7], []).append(r)
    for mth, rows in by.items():
        f = f'{ARCHIVE}chat-{mth}.json'
        old = load(f, None) or {'month': mth, 'chat': []}
        have = {x.get('id'): x for x in old['chat']}
        changed = not os.path.exists(path(f))
        for r in rows:
            if have.get(r['id']) != r:
                have[r['id']] = r
                changed = True
        if changed:
            write(f, {'month': mth, 'chat': sorted(have.values(), key=lambda x: x.get('at', ''))})


def apply(store, patch):
    store.pop('view', None)
    if patch.get('answered_upto') and patch['answered_upto'] <= (store.get('answered_upto') or ''):
        print('이미 다른 실행이 답한 메시지라서 이 답장은 버림 (중복 답장 방지)')
        return store
    ids = {r.get('id') for r in store['chat']}
    for r in patch.get('chat') or []:
        if r['id'] not in ids:
            store['chat'].append(r)
    ga = patch.get('gacha_ai')
    if ga:                                                   # AI 가 뽑은 것: 선물이면 내 도감, 아니면 AI 컬렉션
        g = store.setdefault('gacha', {})
        if ga.get('gift'):
            inv = g.setdefault('inv', {})
            if inv.get(ga['id']):
                g['pt'] = (30 if g.get('pt') is None else g['pt']) + 3
            inv[ga['id']] = inv.get(ga['id'], 0) + 1
        else:
            ai = g.setdefault('ai_inv', {})
            ai[ga['id']] = ai.get(ga['id'], 0) + 1
    gv = patch.get('gacha_give')
    if gv:                                                   # AI 컬렉션 → 내 도감
        g = store.setdefault('gacha', {})
        ai_inv = g.setdefault('ai_inv', {})
        if ai_inv.get(gv, 0) > 0:
            ai_inv[gv] -= 1
            if not ai_inv[gv]:
                del ai_inv[gv]
            inv = g.setdefault('inv', {})
            if inv.get(gv):
                g['pt'] = (30 if g.get('pt') is None else g['pt']) + 3
            inv[gv] = inv.get(gv, 0) + 1
    if patch.get('like_told'):
        for p in store.get('feed') or []:
            if p['id'] in patch['like_told']:
                p['like_told'] = True
    if patch.get('feed_add') or patch.get('feed_reply'):
        feed_apply(store, patch)
    if patch.get('trends') or patch.get('trend_hot') or patch.get('trend_posts'):
        trends_apply(store, patch)
    if patch.get('pet_care'):
        for a in patch['pet_care']['acts']:
            pet_act(store, a, 'ai', patch['pet_care']['at'])
    if patch.get('quota_spent2'):
        d = quota_day()
        store['quota_spent2'] = {k: v for k, v in dict(store.get('quota_spent2') or {}, **patch['quota_spent2']).items() if v == d}
    if patch.get('trend_req_clear'):
        store.pop('trend_req', None)
    if patch.get('mood'):
        store['mood'] = patch['mood']
        if patch['mood'].get('e'):          # 날짜별 기분 (기념일 앱 달력에 콕)
            ml = store.setdefault('mood_log', {})
            ml[(patch['mood'].get('at') or stamp())[:10]] = patch['mood']['e']
            for k in sorted(ml)[:-120]:
                del ml[k]
    if patch.get('status'):
        store['status'] = patch['status']
    if patch.get('photos'):                                  # 사진 일기 (최근 300장, 대화가 지워져도 남게)
        have = {x.get('id') for x in store.get('photos') or []}
        store['photos'] = ((store.get('photos') or []) + [x for x in patch['photos'] if x['id'] not in have])[-300:]
    if patch.get('memo'):                                    # 비밀 메모 (최근 300개)
        store['memos'] = ((store.get('memos') or []) + [patch['memo']])[-300:]
    if patch.get('celebrated'):                              # 기념일 축하는 하루 한 번
        cel = store.setdefault('celebrated', {})
        cel[patch['celebrated']] = True
        store['celebrated'] = dict(sorted(cel.items())[-30:])
    for rid, e in (patch.get('react') or {}).items():      # AI가 단 이모지 반응
        for r in store['chat']:
            if r.get('id') == rid:
                r['react_ai'] = e
    if patch.get('answered_upto') and patch['answered_upto'] > (store.get('answered_upto') or ''):
        store['answered_upto'] = patch['answered_upto']
    lt = patch.get('letter')
    if lt and (lt['date'] not in store['letters'] or patch.get('force')):
        store['letters'][lt['date']] = lt
    rp = patch.get('reply')
    if rp and rp['date'] in store['letters']:
        reps = store['letters'][rp['date']].setdefault('replies', [])
        if rp['item']['id'] not in {x.get('id') for x in reps}:
            reps.append(rp['item'])
    if patch.get('memory'):
        old = store.get('memory') or {}
        if old.get('summary'):
            log = store.setdefault('memory_log', [])
            if not any(x.get('summary') == old['summary'] for x in log):
                log.append(old)
            store['memory_log'] = log[-40:]
        store['memory'] = patch['memory']
    archive(store['chat'])                       # 지난달까지 대화는 월별 기록으로 (지워지기 전에)
    cut = (now() - timedelta(days=KEEP_DAYS)).strftime('%Y-%m-%d')
    store['chat'] = sorted((r for r in store['chat'] if r['at'][:10] >= cut), key=lambda r: r['at'])
    store['updated_at'] = stamp()
    return store


def main():
    global TZ
    ap = argparse.ArgumentParser()
    ap.add_argument('mode', choices=['chat', 'letter', 'reply', 'memory', 'nudge', 'apply', 'push', 'feed', 'feedpost'])
    ap.add_argument('patch', nargs='?')
    ap.add_argument('--date', default='')
    ap.add_argument('--force', action='store_true')
    ap.add_argument('--out')
    a = ap.parse_args()
    cfg = load(CONFIG, None) or {}
    TL_OVR.update(cfg.get('tl_names') or {})       # 설정에서 바꾼 SNS 이름·아이디
    try:
        TZ = ZoneInfo(C(cfg, 'timezone'))
    except Exception:
        pass
    if a.mode == 'push':
        send_push(a.patch)
        return
    if a.mode == 'apply':
        try:
            with open(a.patch, encoding='utf-8') as f:
                patch = json.load(f)
        except (OSError, TypeError):
            print('덧붙일 결과가 없어요.')
            return
        write(STORE, apply(load_store(), patch))
        print('저장했어요.')
        return
    if not cfg:
        if a.mode == 'nudge':                   # 예약 실행은 조용히
            print('설정이 아직 없어요.')
            return
        sys.exit(f'{CONFIG} 를 읽지 못했어요. 사이트 설정에서 먼저 저장해 주세요.')
    store = load_store()
    if a.mode == 'chat':
        patch = make_chat(store, cfg)
    elif a.mode == 'letter':
        patch = make_letter(store, cfg, a.date or letter_day(), a.force)
    elif a.mode == 'reply':
        patch = make_reply(store, cfg, a.date or letter_day())
    elif a.mode == 'nudge':
        patch = make_nudge(store, cfg) or maybe_auto_feed(store, cfg)
    elif a.mode == 'feed':
        tq = store.get('trend_req')
        if tq and tq not in (store.get('trend_posts') or {}):
            patch = make_trend(store, cfg, tq) or {'trend_req_clear': True}     # 트렌드 눌러 둔 게 있으면 그것부터 (실패하면 요청만 지움)
        else:
            patch = make_feed_reply(store, cfg) if feed_pending(store) else make_feed_post(store, cfg)
    elif a.mode == 'feedpost':
        patch = make_feed_post(store, cfg, force_official=True)
    else:
        mem = make_memory(store, cfg, force=True)
        patch = {'memory': mem} if mem else None
    if patch and C(cfg, 'feed_push') and not patch.get('push'):        # 타임라인: 답글·새 글 알림
        fr, fa = patch.get('feed_reply') or {}, patch.get('feed_add') or []
        if fr.get('drama'):
            patch['push'] = {'title': C(cfg, 'ai_name'), 'body': '🔥 팬들이 내 계정을 찾아냈어요… 내 글에 댓글이 몰려왔어요', 'tag': 'feed'}
        elif fr.get('replies'):
            r = fr['replies'][0]
            more = f" 외 {len(fr['replies']) - 1}개" if len(fr['replies']) > 1 else ''
            patch['push'] = {'title': C(cfg, 'ai_name'), 'body': ('🔒 비계' if r['account'] == 'secret' else '🌐 공계') + '로 답글을 남겼어요: ' + clip(r['text'], 50) + more, 'tag': 'feed'}
        elif fa:
            q = fa[-1]
            patch['push'] = {'title': C(cfg, 'ai_name'), 'body': ('🔒 비계' if q['by'] == 'secret' else '🌐 공계') + '에 새 글을 올렸어요: ' + clip(q.get('text') or '(알티)', 60), 'tag': 'feed'}
    if patch and C(cfg, 'push_replies') and not patch.get('push'):     # 답장·편지·답글 알림 (설정에서 켰을 때)
        if patch.get('chat'):
            patch['push'] = {'title': C(cfg, 'ai_name'), 'body': clip(preview(patch['chat']), 90), 'tag': 'chat'}
        elif patch.get('letter'):
            patch['push'] = {'title': C(cfg, 'ai_name'), 'body': '편지가 도착했어요 ✉️', 'tag': 'letter'}
        elif patch.get('reply'):
            patch['push'] = {'title': C(cfg, 'ai_name'), 'body': '편지에 답글이 달렸어요', 'tag': 'reply'}
    if NEW_SPENT:
        patch = dict(patch or {}, quota_spent2=NEW_SPENT)
        print(f"[한도 기억] {', '.join(NEW_SPENT)} → 오늘은 건너뜀")
    if patch and a.out:
        write_plain(a.out, patch)
        print('만들었어요.')


if __name__ == '__main__':
    main()
