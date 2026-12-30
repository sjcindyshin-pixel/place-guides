/**
 * 방콕 정산 동기화  v1.5.2
 * 방콕 6박 7일(12/26~1/1) 지현·동생 2인 정산용 독립 시트 + 웹 앱 API
 * 시트: 방콕 정산 데이터  (탭: 정산내역, 설정, 일정상태)
 * v1.1.0: split 'settle'(정산 송금) 저장 지원 — 앱은 하위 호환을 위해 split 'mine' + 제목 '[정산송금]' 접두어로도 보낸다.
 * v1.2.0: 지현 ↔ 도빙이 실시간 일정 동기화 — `일정상태` 탭(key/value)에 공유 일정 상태 JSON만 저장
 *   · GET  action=plan_get → { ok:true, version, updated_at, state }
 *   · POST action=plan_set → { ok:true, updated_at }  (공유 일정 상태 필드만 통과 · 카드·비번·호실·Wi-Fi·개인 지출 없음)
 * v1.3.0: 구글 지도 짧은 링크 풀기 — `resolve_map`
 *   · GET  action=resolve_map&url=<maps.app.goo.gl | goo.gl/maps | google.com/maps ...>
 *        → { ok:true, final_url, hops, status }  (구글 지도 도메인만 · 최대 4홉 리다이렉트 추적 · SSRF 방지)
 * v1.4.0: Google Places API (New) 실시간 검색 프록시 (일일 30회 상한 · 6시간 캐시 · 키는 스크립트 속성 PLACES_API_KEY)
 *   · GET  action=places_search&q=<2~80자>&lat=<위도>&lng=<경도> → { ok:true, places:[{id,name,addr,ll,rating,reviews,open_now,hours,map,primaryType,types,photo_name,dist_m}] }
 *   · GET  action=places_nearby&lat=<위도>&lng=<경도> → 반경 250m · 가까운 순 최대 5곳 (동일 형식)
 *   · GET  action=places_photo&name=places/<id>/photos/<id> → { ok:true, photo_url }  (name 화이트리스트 · SSRF 방지)
 * v1.5.0: 해외 카드 문자 기본 경로를 개인 지출로 — 지현(jihyun·기본값) 해외승인 문자는 공유 `정산내역`에 넣지 않고
 *   개인 `지출 트래커 데이터`(`지출내역` 10열)로 직행. `취소`·금액≤0 문자는 양쪽 모두 저장하지 않고 skip.
 *   도현('sis') 문자는 기존 그대로 `정산내역`(half)에 저장.
 * v1.5.1: 지현·도빙이 실시간 장소 투표 — 별도 `장소투표` 탭(key/who/vote/name/updated_at) · plan_set과 완전 분리
 *   · GET  action=votes_get → { ok:true, version, updated_at, votes:{ "<key>": { j:"up", d:"mid", _name?, _ts } } }
 *   · POST/GET action=vote_set (key, who='j'|'d'|[a-z0-9_-]{1,16}, vote='up'|'mid'|'no', name?) → { ok:true, version, key, who, vote, entry, updated_at }
 *        vote='' 이면 해당 (key, who) 행 삭제(해제). entry는 그 key의 남은 투표(없으면 null).
 * v1.5.2: 실시간 교통 소요 시간 — Google Routes API(computeRoutes · TRAFFIC_AWARE) 프록시 `route_live`
 *   · 키: ScriptProperties `ROUTES_API_KEY`(있으면) → 없으면 Places와 같은 `PLACES_API_KEY`(Places API (New)+Routes API 허용)
 *   · GET  action=route_live&olat=&olng=&dlat=&dlng=[&mode=DRIVE|TWO_WHEELER][&pairs=olat,olng,dlat,dlng;...]
 *        → { ok:true, version:"1.5.2", mode, cached, duration_min, static_min, distance_km, delay_min, traffic }
 *        pairs(최대 4구간)면 구간별 `pairs:[{ok,cached,duration_min,static_min,distance_km,delay_min,traffic}]` + 합계 필드
 *   · traffic: delay_min(duration_min - static_min) ≥10 heavy · ≥4 moderate · 그 외 light · 캐시 300초(좌표 소수 3자리 ~100m)
 */
var SHEET_ID = '1ALhO-ImiopqpizDNyfgBQJYMEXwVOBnlLDrBJWqqK9E';
var TAB_ITEMS = '정산내역';
var TAB_CONFIG = '설정';
var TAB_PLAN = '일정상태';
var TAB_VOTES = '장소투표';
var VOTE_HEADER = ['key', 'who', 'vote', 'name', 'updated_at'];
var VOTE_VALUES = ['up', 'mid', 'no'];
var VOTE_WHO_RE = /^[a-z0-9_-]{1,16}$/;
var HEADER = ['id', 'ts', 'day', 'payer', 'title', 'currency', 'amount', 'krw', 'split', 'source', 'raw'];
var VERSION = '1.5.2';
var PLAN_SCHEMA = 1;
var PLAN_FIELDS = ['off', 'moves', 'adds', 'orders', 'alts', 'timeOverrides', 'dayTitles', 'variants', 'custom', 'corrAdds'];
var TZ = 'Asia/Seoul';
var TRIP_DAYS = ['12/26', '12/27', '12/28', '12/29', '12/30', '12/31', '1/1'];
var SEED = {
  id: 'seed_stay',
  day: '사전',
  payer: 'jihyun',
  title: '숙소 6박 (패밀리 스위트 통로)',
  currency: 'KRW',
  amount: 693161,
  krw: 693161,
  split: 'half',
  source: 'seed',
  raw: ''
};
var OVERSEAS_RE = /해외|THB|USD|EUR|JPY|SGD|VND|GBP|BKK|BANGKOK|THAILAND|GRAB|BOLT|AGODA|AIRBNB|7-ELEVEN|BOOTS|WATSONS|ICONSIAM|SIAM|EMSPHERE|TERMINAL/i;
var CARD_RE = /삼성카드|신한카드|KB국민카드|국민카드|현대카드|NH농협카드|농협카드|롯데카드|하나카드|우리카드|BC카드|카카오뱅크|토스뱅크|케이뱅크|IBK기업은행|기업은행|SC제일은행|씨티카드/g;
var STATUS_RE = /해외승인|해외결제|승인취소|승인|일시불|할부|결제|취소|입금|출금|누적|잔액/g;
/* v1.5.0 — 지현 님 해외승인 카드 문자는 도현 님과 공유하는 정산내역이 아니라 개인 `지출 트래커 데이터`로 직행 */
var TZ_BKK = 'Asia/Bangkok';
var TRACKER_SHEET_ID = '1o6Akew4XDV0ShMMROJVsPfzBiVRbQ5V36ab0If_bn_E';
var TRACKER_TAB = '지출내역';
var TRACKER_HEADER = ['messageId', 'date', 'amount', 'category', 'method', 'memo', 'issuer', 'subject', 'mailDate', 'createdAt'];
var TRACKER_CAT_RULES = [
  [/GRAB|BOLT|TAXI|BTS|MRT/i, '교통'],
  [/STARBUCKS|CAFE|COFFEE|ROASTER|AMAZON/i, '카페·간식'],
  [/SPA|MASSAGE|HOSPITAL|CLINIC|PHARMACY/i, '의료·건강'],
  [/SIAM|PARAGON|ICONSIAM|EMSPHERE|TERMINAL|DEPT|MART|7-ELEVEN|BOOTS|WATSONS|BIG C/i, '쇼핑']
];

/* ------------------------------------------------------------------ setup */

function setupSheet() {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  try { if (ss.getName() !== '방콕 정산 데이터') ss.rename('방콕 정산 데이터'); } catch (e) {}

  var sh = ss.getSheetByName(TAB_ITEMS) || ss.insertSheet(TAB_ITEMS);
  if (sh.getLastRow() === 0 || String(sh.getRange(1, 1).getValue()) !== 'id') {
    sh.getRange(1, 1, 1, HEADER.length).setValues([HEADER]);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, HEADER.length).setFontWeight('bold').setBackground('#efeae0');
  }
  if (sh.getLastRow() < 2) {
    sh.appendRow(rowFromSeed_());
  }

  var cf = ss.getSheetByName(TAB_CONFIG) || ss.insertSheet(TAB_CONFIG);
  cf.getRange('A1:B1').setValues([['key', 'value']]).setFontWeight('bold').setBackground('#efeae0');
  if (String(cf.getRange('A2').getValue()) !== 'rate') {
    cf.getRange('A2:B2').setValues([['rate', 39]]);
  }
  if (String(cf.getRange('A3').getValue()) !== 'usd') {
    cf.getRange('A3:B3').setValues([['usd', 1430]]);
  }
  cf.getRange('B2:B3').setNumberFormat('0.##');

  /* v1.2.0: 일정상태 탭 (key/value — plan_json, updated_at, schema_ver) */
  ensurePlanTab_(ss);
  /* v1.5.1: 장소투표 탭 (key/who/vote/name/updated_at) — 일정상태와 분리 */
  ensureVotesTab_(ss);

  // remove other default tabs (keep only 정산내역, 설정, 일정상태, 장소투표)
  ss.getSheets().forEach(function (s) {
    var n = s.getName();
    if (n !== TAB_ITEMS && n !== TAB_CONFIG && n !== TAB_PLAN && n !== TAB_VOTES && ss.getSheets().length > 4) ss.deleteSheet(s);
  });
  try { if (ss.getSheetByName(TAB_ITEMS).getIndex() !== 1) ss.setActiveSheet(ss.getSheetByName(TAB_ITEMS)); ss.moveActiveSheet(1); } catch (e) {}

  Logger.log('OK ' + ss.getUrl() + ' | rate=' + getRate_(ss) + ' | rows=' + sh.getLastRow());
  return ss.getUrl();
}

function rowFromSeed_() {
  return [SEED.id, Date.now(), SEED.day, SEED.payer, SEED.title, SEED.currency, SEED.amount, SEED.krw, SEED.split, SEED.source, SEED.raw];
}

function getRate_(ss) { return getNumSetting_((ss || SpreadsheetApp.openById(SHEET_ID)), 'rate', 39); }
function getUsdRate_(ss) { return getNumSetting_((ss || SpreadsheetApp.openById(SHEET_ID)), 'usd', 1430); }

function getNumSetting_(ss, key, dflt) {
  var cf = ss.getSheetByName(TAB_CONFIG);
  if (!cf) return dflt;
  var last = Math.max(cf.getLastRow(), 1);
  var vals = cf.getRange(1, 1, last, 2).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0]).trim() === key) {
      var n = Number(String(vals[i][1]).replace(/,/g, ''));
      return (isFinite(n) && n > 0) ? n : dflt;
    }
  }
  return dflt;
}

function setNumSetting_(ss, key, value) {
  var cf = ss.getSheetByName(TAB_CONFIG) || ss.insertSheet(TAB_CONFIG);
  var last = Math.max(cf.getLastRow(), 1);
  var vals = cf.getRange(1, 1, last, 2).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0]).trim() === key) {
      cf.getRange(i + 1, 2).setValue(value);
      return value;
    }
  }
  cf.appendRow([key, value]);
  return value;
}

/* -------------------------------------------------------------------- api */

function doGet(e) {
  return handle_(e, true);
}

function doPost(e) {
  return handle_(e, false);
}

function handle_(e, isGet) {
  /* v1.4.0 — Places 프록시는 시트를 열지 않고, 스크립트 잠금 없이 처리한다(외부 API 대기 중 다른 동기화를 막지 않게) */
  var pEarly = readParams_(e);
  var actEarly = String(pEarly.action || '').trim();
  if (actEarly === 'places_search') return out_(placesSearch_(pEarly));
  if (actEarly === 'places_nearby') return out_(placesNearby_(pEarly));
  if (actEarly === 'places_photo') return out_(placesPhoto_(pEarly));
  if (actEarly === 'route_live') return out_(routeLive_(pEarly));
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (err) {
    return out_({ ok: false, error: 'busy' });
  }
  try {
    var p = readParams_(e);
    var action = String(p.action || '').trim();
    if (!action) {
      if (p.id && p.action === '') action = '';
      action = (p.text || p.sms) ? 'sms' : 'list';
    }
    var ss = SpreadsheetApp.openById(SHEET_ID);

    if (action === 'ping') return out_({ ok: true, version: VERSION, rate: getRate_(ss) });
    if (action === 'list') return out_(listPayload_(ss));
    if (action === 'add') return out_(addItem_(ss, p));
    if (action === 'delete') return out_(deleteItem_(ss, p));
    if (action === 'setRate') return out_(setRate_(ss, p));
    if (action === 'sms') return out_(addFromSms_(ss, p));
    if (action === 'plan_get') return out_(planPayload_(ss));
    if (action === 'plan_set') return out_(planSet_(ss, p));
    if (action === 'votes_get') return out_(votesPayload_(ss));
    if (action === 'vote_set') return out_(voteSet_(ss, p));
    if (action === 'resolve_map') return out_(resolveMapUrl_(p.url));
    return out_({ ok: false, error: 'unknown_action', action: action });
  } catch (err) {
    return out_({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function readParams_(e) {
  var p = {};
  var i;
  if (e && e.parameter) {
    for (i in e.parameter) p[i] = e.parameter[i];
  }
  var raw = (e && e.postData && e.postData.contents) ? String(e.postData.contents) : '';
  if (raw) {
    var body = null;
    try { body = JSON.parse(raw); } catch (err2) { body = null; }
    if (body && typeof body === 'object') {
      for (i in body) p[i] = body[i];
    } else if (!p.text && !p.sms) {
      p.text = raw;
    }
  }
  return p;
}

function listPayload_(ss) {
  var sh = ss.getSheetByName(TAB_ITEMS);
  var items = [];
  if (sh && sh.getLastRow() >= 2) {
    var vals = sh.getRange(2, 1, sh.getLastRow() - 1, HEADER.length).getValues();
    for (var i = 0; i < vals.length; i++) {
      var r = vals[i];
      if (!r[0]) continue;
      items.push(itemObj_(r));
    }
  }
  return { ok: true, version: VERSION, rate: getRate_(ss), usd: getUsdRate_(ss), items: items };
}

function itemObj_(r) {
  return {
    id: String(r[0]),
    ts: Number(r[1]) || 0,
    day: String(r[2] || ''),
    payer: String(r[3] || 'jihyun'),
    title: String(r[4] || ''),
    currency: String(r[5] || 'KRW'),
    amount: Number(r[6]) || 0,
    krw: Number(r[7]) || 0,
    split: String(r[8] || 'half'),
    source: String(r[9] || ''),
    raw: String(r[10] || '')
  };
}

function addItem_(ss, p) {
  var rate = getRate_(ss);
  var usd = getUsdRate_(ss);
  var payer = normPayer_(p.payer);
  var cur = String(p.currency || 'THB').toUpperCase();
  if (cur === '바트' || cur === '฿') cur = 'THB';
  if (cur === '원' || cur === '₩') cur = 'KRW';
  if (['THB', 'KRW', 'USD'].indexOf(cur) < 0) return { ok: false, error: 'bad_currency' };
  var amount = num_(p.amount);
  if (!(amount > 0)) return { ok: false, error: 'bad_amount' };
  var title = String(p.title || '').trim() || '지출';
  var day = String(p.day || '').trim() || dayFor_(new Date());
  var sp = String(p.split || 'half').toLowerCase();
  var split = (sp === 'mine') ? 'mine' : (sp === 'settle' ? 'settle' : 'half');
  var krw = krwOf_(cur, amount, rate, usd);
  var row = [
    'p_' + Date.now() + '_' + rand_(),
    Date.now(),
    day,
    payer,
    title.slice(0, 80),
    cur,
    amount,
    krw,
    split,
    'manual',
    String(p.raw || '')
  ];
  var sh = sheet_(ss);
  sh.appendRow(row);
  return { ok: true, item: itemObj_(row) };
}

function deleteItem_(ss, p) {
  var id = String(p.id || '').trim();
  if (!id) return { ok: false, error: 'bad_id' };
  var sh = sheet_(ss);
  var last = sh.getLastRow();
  if (last >= 2) {
    var ids = sh.getRange(2, 1, last - 1, 1).getValues();
    for (var i = ids.length - 1; i >= 0; i--) {
      if (String(ids[i][0]) === id) {
        sh.deleteRow(i + 2);
        return { ok: true, deleted: id };
      }
    }
  }
  return { ok: false, error: 'not_found', id: id };
}

function setRate_(ss, p) {
  var r = num_(p.rate);
  if (!(r > 0 && r < 1000)) return { ok: false, error: 'bad_rate' };
  setNumSetting_(ss, 'rate', r);
  return { ok: true, rate: r };
}

/* --------------------------------------------------- 일정 동기화 (v1.2.0) */
function ensurePlanTab_(ss) {
  var sh = ss.getSheetByName(TAB_PLAN);
  if (!sh) sh = ss.insertSheet(TAB_PLAN);
  if (String(sh.getRange('A1').getValue()) !== 'key' || String(sh.getRange('B1').getValue()) !== 'value') {
    sh.getRange('A1:B1').setValues([['key', 'value']]).setFontWeight('bold').setBackground('#efeae0');
  }
  return sh;
}
function sanitizePlan_(st) {
  var out = {};
  if (!st || typeof st !== 'object' || Object.prototype.toString.call(st) === '[object Array]') return out;
  PLAN_FIELDS.forEach(function (k) {
    if (Object.prototype.hasOwnProperty.call(st, k)) out[k] = st[k];
  });
  return out;
}
function planPayload_(ss) {
  var sh = ss.getSheetByName(TAB_PLAN);
  var state = null, updated = 0, schema = 0;
  if (sh && sh.getLastRow() >= 1) {
    var vals = sh.getRange(1, 1, sh.getLastRow(), 2).getValues();
    for (var i = 0; i < vals.length; i++) {
      var k = String(vals[i][0] || '').trim();
      var v = vals[i][1];
      if (k === 'plan_json') {
        try {
          var o = JSON.parse(String(v || ''));
          if (o && typeof o === 'object' && !(o instanceof Array)) state = sanitizePlan_(o);
        } catch (e) { state = null; }
      } else if (k === 'updated_at') updated = Number(v) || 0;
      else if (k === 'schema_ver') schema = Number(v) || 0;
    }
  }
  return { ok: true, version: VERSION, updated_at: updated, schema_ver: schema || PLAN_SCHEMA, state: state };
}
function planSet_(ss, p) {
  var st = p.state;
  if (typeof st === 'string') { try { st = JSON.parse(st); } catch (e) { st = null; } }
  if (!st || typeof st !== 'object' || st instanceof Array) return { ok: false, error: 'bad_state' };
  var clean = sanitizePlan_(st);
  var json = JSON.stringify(clean);
  if (json.length > 200000) return { ok: false, error: 'too_large' };
  var now = Date.now();
  var sh = ensurePlanTab_(ss);
  sh.getRange('A2:B4').setValues([['plan_json', json], ['updated_at', now], ['schema_ver', PLAN_SCHEMA]]);
  return { ok: true, version: VERSION, updated_at: now, schema_ver: PLAN_SCHEMA };
}

/* --------------------------------------------------- 실시간 장소 투표 (v1.5.1)
   · 별도 `장소투표` 탭: key, who, vote(up|mid|no), name, updated_at — `일정상태`(plan_json)와 완전히 분리.
   · vote_set(vote='')는 해당 (key, who) 행 삭제(해제). 같은 key의 다른 사람 행은 건드리지 않는다.
   · 시트 수식 주입 방지: key·name이 =, +, @ 로 시작하면 거절. who는 '_'로 시작 불가(메타 _name/_ts 예약). */
function ensureVotesTab_(ss) {
  var sh = ss.getSheetByName(TAB_VOTES);
  if (!sh) sh = ss.insertSheet(TAB_VOTES);
  if (sh.getLastRow() === 0 || String(sh.getRange(1, 1).getValue()) !== 'key') {
    sh.getRange(1, 1, 1, VOTE_HEADER.length).setValues([VOTE_HEADER]);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, VOTE_HEADER.length).setFontWeight('bold').setBackground('#efeae0');
  }
  return sh;
}
function voteClean_(v) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function votesRead_(sh) {
  var votes = {}, names = {}, updated = 0;
  var last = sh.getLastRow();
  if (last >= 2) {
    var vals = sh.getRange(2, 1, last - 1, VOTE_HEADER.length).getValues();
    for (var i = 0; i < vals.length; i++) {
      var key = voteClean_(vals[i][0]);
      var who = String(vals[i][1] == null ? '' : vals[i][1]).trim().toLowerCase();
      var vote = String(vals[i][2] == null ? '' : vals[i][2]).trim().toLowerCase();
      var name = voteClean_(vals[i][3]);
      var ts = Number(vals[i][4]) || 0;
      if (!key || !who || VOTE_VALUES.indexOf(vote) < 0) continue;
      if (!votes[key]) { votes[key] = {}; names[key] = { name: '', ts: -1 }; }
      votes[key][who] = vote;
      if (name && ts >= names[key].ts) { names[key].name = name; names[key].ts = ts; }
      if (ts > (votes[key]._ts || 0)) votes[key]._ts = ts;
      if (ts > updated) updated = ts;
    }
  }
  for (var k in votes) {
    if (names[k] && names[k].name) votes[k]._name = names[k].name;
  }
  return { votes: votes, updated_at: updated };
}
function votesPayload_(ss) {
  var sh = ensureVotesTab_(ss);
  var r = votesRead_(sh);
  return { ok: true, version: VERSION, updated_at: r.updated_at, votes: r.votes };
}
function voteSet_(ss, p) {
  var key = voteClean_(p.key);
  var who = String(p.who == null ? '' : p.who).trim().toLowerCase();
  if (!who) who = 'j';
  if (p.vote === null || p.vote === undefined) return { ok: false, error: 'bad_vote', version: VERSION };
  var vote = String(p.vote).trim().toLowerCase();
  var name = voteClean_(p.name).slice(0, 80);
  if (!key || key.length > 120 || /^[=+@]/.test(key)) return { ok: false, error: 'bad_key', version: VERSION };
  if (!VOTE_WHO_RE.test(who) || who.charAt(0) === '_') return { ok: false, error: 'bad_who', version: VERSION };
  if (vote !== '' && VOTE_VALUES.indexOf(vote) < 0) return { ok: false, error: 'bad_vote', version: VERSION };
  if (/^[=+@]/.test(name)) return { ok: false, error: 'bad_name', version: VERSION };

  var sh = ensureVotesTab_(ss);
  var last = sh.getLastRow();
  var hit = -1;
  if (last >= 2) {
    var keys = sh.getRange(2, 1, last - 1, 2).getValues();
    for (var i = 0; i < keys.length; i++) {
      if (voteClean_(keys[i][0]) === key && String(keys[i][1] == null ? '' : keys[i][1]).trim().toLowerCase() === who) {
        hit = i + 2;
        break;
      }
    }
  }
  var now = Date.now();
  if (vote === '') {
    if (hit > 0) {
      var delName = voteClean_(sh.getRange(hit, 4).getValue());
      sh.deleteRow(hit);                          // 해제: 이 (key, who) 행만 삭제
      if (delName) {                              // 지운 행이 장소명을 갖고 있었다면 남은 같은 key 행으로 승계
        var last2 = sh.getLastRow();
        if (last2 >= 2) {
          var rest = sh.getRange(2, 1, last2 - 1, 4).getValues();
          for (var k = rest.length - 1; k >= 0; k--) {
            if (voteClean_(rest[k][0]) === key && !voteClean_(rest[k][3])) {
              sh.getRange(k + 2, 4).setValue(delName);
              break;
            }
          }
        }
      }
    }
  } else if (hit > 0) {
    var prevName = voteClean_(sh.getRange(hit, 4).getValue());
    sh.getRange(hit, 3, 1, 3).setValues([[vote, name || prevName, now]]);
  } else {
    sh.getRange(sh.getLastRow() + 1, 1, 1, VOTE_HEADER.length).setValues([[key, who, vote, name, now]]);
  }
  var r = votesRead_(sh);
  return {
    ok: true,
    version: VERSION,
    key: key,
    who: who,
    vote: vote,
    entry: r.votes[key] || null,
    updated_at: now
  };
}

/* --------------------------------------------------- 구글 지도 짧은 링크 풀기 (v1.3.0)
   · 화이트리스트: maps.app.goo.gl · goo.gl/maps · (www.|maps.)google.com|co.th/maps
   · UrlFetchApp 은 리다이렉트를 자동으로 따라가므로 followRedirects:false 로 Location 헤더를 직접 최대 4홉 추적
   · 매 홉 대상 URL 도 화이트리스트 검사 — 다른 도메인으로 우회하면 즉시 중단(SSRF 방지) */
var MAP_ALLOW_HOST_RE = /^(?:www\.|maps\.)?google\.(?:com|co\.th)$/i;
function resolveMapAllowed_(u) {
  if (!u) return false;
  var m = /^https?:\/\/([^\/?#]+)([^?#]*)/i.exec(String(u));
  if (!m) return false;
  var host = String(m[1]).toLowerCase().replace(/:\d+$/, '');
  var path = String(m[2] || '');
  if (host === 'maps.app.goo.gl') return true;
  if (host === 'goo.gl' && /^\/maps(\/|$)/i.test(path)) return true;
  if (MAP_ALLOW_HOST_RE.test(host) && /^\/maps(\/|$)/i.test(path)) return true;
  return false;
}
function resolveMapAbs_(base, loc) {
  var x = String(loc || '').trim();
  if (!x) return '';
  if (/^https?:\/\//i.test(x)) return x;
  var mm = /^(https?:\/\/[^\/?#]+)/i.exec(String(base || ''));
  if (!mm) return '';
  if (x.indexOf('//') === 0) return (mm[1].split(':')[0] || 'https') + ':' + x;
  if (x.charAt(0) === '/') return mm[1] + x;
  return '';
}
function resolveMapUrl_(raw) {
  var u = String(raw == null ? '' : raw).trim();
  if (!u) return { ok: false, error: 'missing_url' };
  u = u.replace(/&amp;/g, '&');
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  if (!resolveMapAllowed_(u)) return { ok: false, error: 'bad_url', version: VERSION };
  var hops = [];
  var cur = u;
  for (var i = 0; i < 4; i++) {
    var res;
    try {
      res = UrlFetchApp.fetch(cur, { followRedirects: false, muteHttpExceptions: true });
    } catch (err) {
      return { ok: false, error: 'fetch_failed', message: String(err && err.message ? err.message : err), final_url: cur, hops: hops.length, version: VERSION };
    }
    var code = Number(res.getResponseCode()) || 0;
    var hdr = res.getHeaders() || {};
    var loc = hdr['Location'] || hdr['location'] || hdr['LOCATION'] || '';
    if (!(code >= 300 && code < 400) || !loc) {
      return { ok: true, version: VERSION, final_url: cur, hops: hops.length, status: code };
    }
    var next = resolveMapAbs_(cur, loc);
    if (!next || !resolveMapAllowed_(next)) {
      return { ok: false, error: 'bad_redirect', final_url: cur, hops: hops.length, version: VERSION };
    }
    if (next === cur) return { ok: true, version: VERSION, final_url: cur, hops: hops.length, status: code };
    hops.push(next);
    cur = next;
  }
  return { ok: true, version: VERSION, final_url: cur, hops: hops.length, truncated: true };
}

/* ------------------------------------------------------------------- sms */

function addFromSms_(ss, p, dryRun) {
  var raw = String(p.text || p.sms || p.raw || '').trim();
  if (!raw) return { ok: false, error: 'empty_text' };
  if (!OVERSEAS_RE.test(raw)) return { ok: true, skipped: true, reason: 'non_overseas' };

  var rate = getRate_(ss);
  var usd = getUsdRate_(ss);
  var money = parseMoney_(raw, rate, usd);
  var payer = normPayer_(p.payer);
  var title = cleanMerchant_(raw);
  var amount = money ? money.amount : 0;

  /* v1.5.0 — 지현(기본값) 해외 문자는 공유 정산내역에 절대 쓰지 않고 개인 지출 트래커로 직행.
     `취소` 포함 · 금액≤0 문자는 양쪽 모두 저장하지 않는다. 도현('sis')은 기존 그대로 정산내역(half). */
  if (payer !== 'sis') {
    if (/취소/.test(raw) || !(amount > 0)) return { ok: true, skipped: 'cancelled' };
    return appendTrackerFromSms_(money, raw, title, rate, usd, dryRun);
  }

  // 중복 방지: 최근 5분 내 같은 payer + 같은 amount + 같은 raw
  var sh = sheet_(ss);
  var last = sh.getLastRow();
  if (last >= 2) {
    var from = Math.max(2, last - 49);
    var vals = sh.getRange(from, 1, last - from + 1, HEADER.length).getValues();
    var now = Date.now();
    for (var i = vals.length - 1; i >= 0; i--) {
      var r = itemObj_(vals[i]);
      if (r.payer === payer && r.amount === amount && String(r.raw) === raw && (now - r.ts) < 5 * 60 * 1000) {
        return { ok: true, routed: 'split', duplicate: true, reason: 'recent_same', item: r };
      }
    }
  }

  var row = [
    'sms-' + Date.now() + '-' + rand_(),
    Date.now(),
    dayFor_(new Date()),
    payer,
    title,
    money ? money.currency : 'THB',
    amount,
    money ? money.krw : 0,
    'half',
    'sms',
    raw
  ];
  if (dryRun) return { ok: true, routed: 'split', dryRun: true, item: itemObj_(row) };
  sh.appendRow(row);
  return { ok: true, routed: 'split', item: itemObj_(row) };
}

/* v1.5.0 — 지현 님 해외승인 문자 → 개인 `지출 트래커 데이터`의 `지출내역` 탭(10열)에 직접 append.
   ID는 원문 MD5의 base64url 앞 18자(트래커 smsId_와 같은 형식) — 같은 문자를 다시 받아도 중복으로 추가되지 않는다. */
function appendTrackerFromSms_(money, raw, title, rate, usd, dryRun) {
  var currency = money ? money.currency : 'THB';
  var orig = money ? money.amount : 0;
  var krw = krwOf_(currency, orig, rate, usd);
  var bkkDate = Utilities.formatDate(new Date(), TZ_BKK, 'yyyy-MM-dd');
  var id = trackerSmsId_(raw);
  var category = trackerCategory_(raw);
  var issuer = trackerIssuer_(raw);
  var memo = title + ' (' + currency + ' ' + orig + ', 개인 SMS 자동 · 청구 전 임시)';
  var out = { ok: true, routed: 'tracker', id: id, amount: krw, category: category, currency: currency, memo: memo, issuer: issuer, date: bkkDate };
  if (dryRun) { out.dryRun = true; return out; }

  var ts = SpreadsheetApp.openById(TRACKER_SHEET_ID);
  var sh = ts.getSheetByName(TRACKER_TAB);
  if (!sh) return { ok: false, error: 'tracker_tab_missing' };
  var head = sh.getRange(1, 1, 1, TRACKER_HEADER.length).getValues()[0].join(',');
  if (head !== TRACKER_HEADER.join(',')) return { ok: false, error: 'tracker_header_mismatch', header: head };
  var last = sh.getLastRow();
  if (last >= 1) {
    var ids = sh.getRange(1, 1, last, 1).getValues();
    for (var i = 1; i < ids.length; i++) {   // 1행은 헤더
      if (String(ids[i][0]) === id) {
        out.duplicate = true;
        return out;
      }
    }
  }
  var row = [id, bkkDate, krw, category, '신용(일시불)', memo, issuer, '문자(SMS) ' + raw, bkkDate, new Date()];
  sh.getRange(last + 1, 1, 1, TRACKER_HEADER.length).setValues([row]);
  out.row = last + 1;
  return out;
}

function trackerSmsId_(raw) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, String(raw));
  return 'sms-' + Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '').slice(0, 18);
}

function trackerCategory_(raw) {
  for (var i = 0; i < TRACKER_CAT_RULES.length; i++) {
    if (TRACKER_CAT_RULES[i][0].test(raw)) return TRACKER_CAT_RULES[i][1];
  }
  return '기타';
}

function trackerIssuer_(raw) {
  if (/신한/.test(raw)) return '신한카드';
  if (/농협|NH/i.test(raw)) return 'NH카드';
  return '삼성카드';
}

function normPayer_(v) {
  var s = String(v || '').toLowerCase();
  return (s === 'sis' || s === '동생' || s === 'sister') ? 'sis' : 'jihyun';
}

function num_(v) {
  if (typeof v === 'number') return v;
  var s = String(v === null || v === undefined ? '' : v).replace(/[^0-9.\-]/g, '');
  var n = parseFloat(s);
  return isFinite(n) ? n : 0;
}

function rand_() {
  return Math.random().toString(36).slice(2, 6);
}

function krwOf_(cur, amount, rate, usd) {
  if (cur === 'THB') return Math.round(amount * rate);
  if (cur === 'USD') return Math.round(amount * usd);
  return Math.round(amount);
}

function parseMoney_(text, rate, usd) {
  var s = String(text || '');
  var m;
  m = s.match(/(?:THB|฿)\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i) ||
      s.match(/([0-9][0-9,]*(?:\.[0-9]+)?)\s*(?:THB|바트|฿)/i);
  if (m) {
    var a = num_(m[1]);
    if (a > 0) return { currency: 'THB', amount: a, krw: Math.round(a * rate) };
  }
  m = s.match(/(?:USD|US\$|\$)\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i) ||
      s.match(/([0-9][0-9,]*(?:\.[0-9]+)?)\s*USD/i);
  if (m) {
    var u = num_(m[1]);
    if (u > 0) return { currency: 'USD', amount: u, krw: Math.round(u * usd) };
  }
  m = s.match(/([0-9][0-9,]*(?:\.[0-9]+)?)\s*원/);
  if (m) {
    var k = num_(m[1]);
    if (k > 0) return { currency: 'KRW', amount: k, krw: Math.round(k) };
  }
  return null;
}

function cleanMerchant_(raw) {
  var s = String(raw || '');
  s = s.replace(/\[Web\s*발신\]|\[WEB발신\]|\(Web발신\)|\(광고\)|\[광고\]/gi, ' ');
  s = s.replace(CARD_RE, ' ');
  s = s.replace(STATUS_RE, ' ');
  // 카드 소유자 마스킹: 신*현, 신 * 현, 신지현, 신*현님
  s = s.replace(/신\s?지현|신\s?\*\s?현/g, ' ');
  s = s.replace(/[가-힣]{1,3}\s?\*{1,4}\s?[가-힣]?님?/g, ' ');
  // 날짜·시간·카드번호
  s = s.replace(/20\d{2}[-.\/년]\s*\d{1,2}[-.\/월]\s*\d{1,2}일?/g, ' ');
  s = s.replace(/\d{4}-?\d{2}-?\*{2,4}-?\d{2,4}/g, ' ');
  s = s.replace(/\d{1,2}\/\d{1,2}/g, ' ');
  s = s.replace(/\d{1,2}:\d{2}(?::\d{2})?/g, ' ');
  // 금액
  s = s.replace(/(?:THB|USD|US\$|\$|฿)\s*[0-9][0-9,]*(?:\.[0-9]+)?/gi, ' ');
  s = s.replace(/[0-9][0-9,]*(?:\.[0-9]+)?\s*(?:THB|USD|원|바트|฿)/gi, ' ');
  // 남은 구분자·기호
  s = s.replace(/[*:;|\\\/]+/g, ' ');
  s = s.replace(/[,]{1}/g, ' ');
  s = s.replace(/\s{2,}/g, ' ');
  s = s.replace(/^[-–·\s]+|[-–·\s]+$/g, '');
  // 괄호만 남은 조각 정리
  s = s.replace(/\(\s*\)/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (!s) return '해외결제';
  return s.slice(0, 70);
}

function dayFor_(d) {
  var md = Number(Utilities.formatDate(d, TZ, 'M')) + '/' + Number(Utilities.formatDate(d, TZ, 'd'));
  if (TRIP_DAYS.indexOf(md) >= 0) return md;
  var y = Number(Utilities.formatDate(d, TZ, 'yyyy'));
  var mo = Number(Utilities.formatDate(d, TZ, 'M'));
  var da = Number(Utilities.formatDate(d, TZ, 'd'));
  var key = y * 10000 + mo * 100 + da;
  if (key < 20261226) return '사전';
  if (key > 20270101) return md;
  return md;
}

function sheet_(ss) {
  var sh = ss.getSheetByName(TAB_ITEMS);
  if (!sh) {
    setupSheet();
    sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName(TAB_ITEMS);
  }
  return sh;
}

/* --------------------------------------------------- Google Places API (New) (v1.4.0)
   · 키: PropertiesService.getScriptProperties().getProperty('PLACES_API_KEY') (코드·시트·로그에 키 값 없음)
   · 캐시: CacheService 6시간(21600초) — 같은 검색은 외부 API 0회 호출
   · 일일 30회 상한(Google Cloud Quota)을 아끼기 위해 places_nearby 는 앱에서 버튼을 눌렀을 때만 호출된다 */
var PLACES_HOST = 'https://places.googleapis.com/v1/';
var PLACES_FIELDS = 'places.id,places.displayName,places.formattedAddress,places.shortFormattedAddress,places.location,places.rating,places.userRatingCount,places.regularOpeningHours.weekdayDescriptions,places.currentOpeningHours.openNow,places.googleMapsUri,places.primaryType,places.types,places.photos.name,places.businessStatus';
var PLACES_TTL = 21600;
var PLACES_CENTER = { lat: 13.7367, lng: 100.5231 };
var PLACES_BIAS_RADIUS = 15000.0;
var PLACES_DEFAULT_RADIUS = 25000.0;
var PLACES_NEARBY_RADIUS = 250.0;

function placesKey_() {
  try { return String(PropertiesService.getScriptProperties().getProperty('PLACES_API_KEY') || ''); } catch (e) { return ''; }
}
function placesHash_(s) {
  var str = String(s || '');
  var h1 = 2166136261, h2 = 5381;
  for (var i = 0; i < str.length; i++) {
    h1 ^= str.charCodeAt(i); h1 = (h1 * 16777619) % 4294967296;
    h2 = (h2 * 33 + str.charCodeAt(i)) % 4294967296;
  }
  return ('0000000' + h1.toString(16)).slice(-8) + ('0000000' + h2.toString(16)).slice(-8);
}
function placesQuery_(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
}
function placesCoords_(p) {
  if (!p || p.lat === '' || p.lng === '' || p.lat == null || p.lng == null) return null;
  var lat = Number(p.lat), lng = Number(p.lng);
  if (!isFinite(lat) || !isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  if (lat === 0 && lng === 0) return null;
  return { lat: lat, lng: lng };
}
function placesHaversine_(a, b) {
  var R = 6371000;
  var dLat = (b[0] - a.lat) * Math.PI / 180;
  var dLng = (b[1] - a.lng) * Math.PI / 180;
  var la1 = a.lat * Math.PI / 180, la2 = b[0] * Math.PI / 180;
  var x = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}
function placesBkkDow_() {
  return new Date(Date.now() + 7 * 3600 * 1000).getUTCDay();
}
function placesPad2_(n) { return (n < 10 ? '0' : '') + n; }
/* '월요일: 오전 10:00 – 오후 10:00' / 'Monday: 10 AM – 10 PM' → '10:00–22:00' (오늘 하루만) */
function placesFmtHours_(desc) {
  var s = String(desc || '').trim();
  if (!s) return '';
  var i = s.indexOf(':');
  if (i >= 0 && i <= 14) s = s.slice(i + 1).trim();
  if (/24\s*시간|open\s*24\s*hours|24\s*hours/i.test(s)) return '24시간';
  if (/휴무|closed/i.test(s)) return '오늘 휴무';
  var to24 = function (ap, h, m) {
    var hh = Number(h), mm = Number(m);
    var pm = /오후|pm/i.test(ap);
    if (pm && hh < 12) hh += 12;
    if (!pm && hh === 12) hh = 0;
    return placesPad2_(hh) + ':' + placesPad2_(mm);
  };
  s = s.replace(/(오전|오후|AM|PM)\s*(\d{1,2}):(\d{2})/gi, function (_, ap, h, m) { return to24(ap, h, m); });
  s = s.replace(/(\d{1,2}):(\d{2})\s*(AM|PM|오전|오후)/gi, function (_, h, m, ap) { return to24(ap, h, m); });
  var out = [], re = /(\d{1,2}):(\d{2})\s*[–~—\-]\s*(\d{1,2}):(\d{2})/g, r;
  while ((r = re.exec(s))) out.push(placesPad2_(Number(r[1])) + ':' + r[2] + '–' + placesPad2_(Number(r[3])) + ':' + r[4]);
  return out.join(' · ');
}
/* Places 응답 1곳 → 앱이 쓰는 깔끔한 JSON 1줄 (영구 폐업은 null) */
function placesClean_(pl, org) {
  if (!pl || typeof pl !== 'object') return null;
  if (String(pl.businessStatus || '') === 'CLOSED_PERMANENTLY') return null;
  var loc = pl.location || {};
  var ll = (typeof loc.latitude === 'number' && typeof loc.longitude === 'number') ? [loc.latitude, loc.longitude] : null;
  var rating = (typeof pl.rating === 'number') ? (Math.round(pl.rating * 10) / 10) : null;
  var reviews = Number(pl.userRatingCount) || 0;
  var wd = (pl.regularOpeningHours && pl.regularOpeningHours.weekdayDescriptions) || [];
  var todayDesc = (wd.length === 7) ? String(wd[(placesBkkDow_() + 6) % 7] || '') : '';
  var openNow = (pl.currentOpeningHours && typeof pl.currentOpeningHours.openNow === 'boolean') ? pl.currentOpeningHours.openNow : null;
  var photos = pl.photos || [];
  var photoName = (photos.length && photos[0] && photos[0].name) ? String(photos[0].name) : '';
  var out = {
    id: String(pl.id || ''),
    name: (pl.displayName && pl.displayName.text) ? String(pl.displayName.text) : '',
    addr: String(pl.formattedAddress || pl.shortFormattedAddress || ''),
    short_addr: String(pl.shortFormattedAddress || ''),
    ll: ll,
    rating: rating,
    reviews: reviews,
    open_now: openNow,
    hours: placesFmtHours_(todayDesc),
    hours_today: todayDesc,
    map: String(pl.googleMapsUri || ''),
    primaryType: String(pl.primaryType || ''),
    types: (pl.types && pl.types.length) ? pl.types.slice(0, 12) : [],
    photo_name: photoName
  };
  if (org && ll) out.dist_m = Math.round(placesHaversine_(org, ll));
  return out;
}
function placesFetch_(method, body, key) {
  var res;
  try {
    res = UrlFetchApp.fetch(PLACES_HOST + method, {
      method: 'post',
      contentType: 'application/json',
      headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': PLACES_FIELDS },
      payload: JSON.stringify(body),
      muteHttpExceptions: true
    });
  } catch (err) {
    return { ok: false, err: { ok: false, error: 'fetch_failed', version: VERSION } };
  }
  var code = Number(res.getResponseCode()) || 0;
  var txt = res.getContentText();
  var json = null;
  try { json = JSON.parse(txt); } catch (e) {}
  if (code === 200 && json) return { ok: true, json: json };
  var st = (json && json.error && json.error.status) ? String(json.error.status) : '';
  var msg = (json && json.error && json.error.message) ? String(json.error.message) : '';
  if (code === 429 || st === 'RESOURCE_EXHAUSTED' || /quota|exceeded/i.test(msg + ' ' + st)) {
    return { ok: false, err: { ok: false, error: 'quota_exceeded', version: VERSION } };
  }
  return { ok: false, err: { ok: false, error: 'places_failed', status: code, version: VERSION } };
}
function placesSearch_(p) {
  var q = placesQuery_(p && p.q);
  if (q.length < 2 || q.length > 80) return { ok: false, error: 'bad_query', version: VERSION };
  var key = placesKey_();
  if (!key) return { ok: false, error: 'no_key', version: VERSION };
  var org = placesCoords_(p);
  var f2 = function (n) { return (Math.round(n * 100) / 100).toFixed(2); };
  var ck = 'ps_' + placesHash_(q.toLowerCase() + '|' + (org ? f2(org.lat) : '') + '|' + (org ? f2(org.lng) : ''));
  var cache = CacheService.getScriptCache();
  var hit = null;
  try { hit = cache.get(ck); } catch (e) {}
  if (hit) {
    try {
      var hj = JSON.parse(hit);
      if (hj && hj.ok === true) { hj.cached = true; return hj; }
    } catch (e2) {}
  }
  var center = org || { lat: PLACES_CENTER.lat, lng: PLACES_CENTER.lng };
  var radius = org ? PLACES_BIAS_RADIUS : PLACES_DEFAULT_RADIUS;
  var tq = /bangkok|방콕/i.test(q) ? q : (q + ' Bangkok');
  var body = {
    textQuery: tq,
    languageCode: 'ko',
    regionCode: 'TH',
    maxResultCount: 5,
    locationBias: { circle: { center: { latitude: center.lat, longitude: center.lng }, radius: radius } }
  };
  var res = placesFetch_('places:searchText', body, key);
  if (!res.ok) return res.err;
  var raw = (res.json && res.json.places && res.json.places.length) ? res.json.places : [];
  var out = [];
  for (var i = 0; i < raw.length; i++) {
    var c = placesClean_(raw[i], org);
    if (c) out.push(c);
  }
  if (org) out.sort(function (a, b) { return (a.dist_m == null ? 1e12 : a.dist_m) - (b.dist_m == null ? 1e12 : b.dist_m); });
  var payload = { ok: true, version: VERSION, q: q, near: !!org, places: out };
  try { cache.put(ck, JSON.stringify(payload), PLACES_TTL); } catch (e3) {}
  return payload;
}
function placesNearby_(p) {
  var org = placesCoords_(p);
  if (!org) return { ok: false, error: 'bad_coords', version: VERSION };
  var key = placesKey_();
  if (!key) return { ok: false, error: 'no_key', version: VERSION };
  var f3 = function (n) { return (Math.round(n * 1000) / 1000).toFixed(3); };
  var ck = 'pn_' + placesHash_(f3(org.lat) + '|' + f3(org.lng));
  var cache = CacheService.getScriptCache();
  var hit = null;
  try { hit = cache.get(ck); } catch (e) {}
  if (hit) {
    try {
      var hj = JSON.parse(hit);
      if (hj && hj.ok === true) { hj.cached = true; return hj; }
    } catch (e2) {}
  }
  var body = {
    maxResultCount: 5,
    rankPreference: 'DISTANCE',
    languageCode: 'ko',
    regionCode: 'TH',
    locationRestriction: { circle: { center: { latitude: org.lat, longitude: org.lng }, radius: PLACES_NEARBY_RADIUS } }
  };
  var res = placesFetch_('places:searchNearby', body, key);
  if (!res.ok) return res.err;
  var raw = (res.json && res.json.places && res.json.places.length) ? res.json.places : [];
  var out = [];
  for (var i = 0; i < raw.length; i++) {
    var c = placesClean_(raw[i], org);
    if (c) out.push(c);
  }
  out.sort(function (a, b) { return (a.dist_m == null ? 1e12 : a.dist_m) - (b.dist_m == null ? 1e12 : b.dist_m); });
  out = out.slice(0, 5);
  var payload = { ok: true, version: VERSION, near: true, radius_m: PLACES_NEARBY_RADIUS, places: out };
  try { cache.put(ck, JSON.stringify(payload), PLACES_TTL); } catch (e3) {}
  return payload;
}
function placesPhoto_(p) {
  var name = String((p && p.name) || '').trim();
  if (!/^places\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+$/.test(name)) return { ok: false, error: 'bad_name', version: VERSION };
  var key = placesKey_();
  if (!key) return { ok: false, error: 'no_key', version: VERSION };
  var ck = 'pp_' + placesHash_(name);
  var cache = CacheService.getScriptCache();
  var hit = null;
  try { hit = cache.get(ck); } catch (e) {}
  if (hit) {
    try {
      var hj = JSON.parse(hit);
      if (hj && hj.ok === true) { hj.cached = true; return hj; }
    } catch (e2) {}
  }
  var res;
  try {
    res = UrlFetchApp.fetch(PLACES_HOST + name + '/media?maxWidthPx=800&skipHttpRedirect=true', {
      headers: { 'X-Goog-Api-Key': key },
      muteHttpExceptions: true
    });
  } catch (err) {
    return { ok: false, error: 'fetch_failed', version: VERSION };
  }
  var code = Number(res.getResponseCode()) || 0;
  var txt = res.getContentText();
  var json = null;
  try { json = JSON.parse(txt); } catch (e3) {}
  if (code === 200 && json && json.photoUri) {
    var payload = { ok: true, version: VERSION, photo_url: String(json.photoUri) };
    try { cache.put(ck, JSON.stringify(payload), PLACES_TTL); } catch (e4) {}
    return payload;
  }
  var st = (json && json.error && json.error.status) ? String(json.error.status) : '';
  var msg = (json && json.error && json.error.message) ? String(json.error.message) : '';
  if (code === 429 || st === 'RESOURCE_EXHAUSTED' || /quota|exceeded/i.test(msg + ' ' + st)) {
    return { ok: false, error: 'quota_exceeded', version: VERSION };
  }
  return { ok: false, error: 'photo_failed', status: code, version: VERSION };
}

/* --------------------------------------------------- 실시간 교통 소요 시간 — Google Routes API (v1.5.2)
   · 키: ScriptProperties `ROUTES_API_KEY`(있으면) → 없으면 Places와 같은 `PLACES_API_KEY`(Places API (New)+Routes API 허용 키)
   · TRAFFIC_AWARE(실시간 교통 · Compute Routes Pro SKU) · FieldMask 최소(duration, staticDuration, distanceMeters)
   · 캐시: CacheService 300초(5분), 좌표 소수 3자리(~100m) 반올림 키 → 같은 구간은 외부 API 0회
   · traffic: delay_min = duration_min - static_min · ≥10 heavy · ≥4 moderate · 그 외 light
   · 시트를 열지 않고 스크립트 잠금 없이 처리(외부 API 대기 중 다른 동기화를 막지 않게). 키·원문 오류 메시지는 응답에 넣지 않는다. */
var ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
var ROUTES_FIELDS = 'routes.duration,routes.staticDuration,routes.distanceMeters';
var ROUTES_TTL = 300;
var ROUTES_MODES = ['DRIVE', 'TWO_WHEELER'];
var ROUTES_MAX_PAIRS = 4;
var ROUTES_BOX = { minLat: 12.5, maxLat: 15.0, minLng: 99.5, maxLng: 101.8 };   // 방콕·인근(파타야·아유타야·나콘빠톰 포함)

function routesKey_() {
  try {
    var rk = PropertiesService.getScriptProperties().getProperty('ROUTES_API_KEY');
    if (rk) return String(rk);
  } catch (e) {}
  return placesKey_();
}
function routeNum_(v) {
  if (v === '' || v === null || v === undefined) return NaN;
  var n = Number(String(v).trim());
  return isFinite(n) ? n : NaN;
}
function routePoint_(latV, lngV) {
  var lat = routeNum_(latV), lng = routeNum_(lngV);
  if (!isFinite(lat) || !isFinite(lng)) return null;
  if (lat < ROUTES_BOX.minLat || lat > ROUTES_BOX.maxLat) return null;
  if (lng < ROUTES_BOX.minLng || lng > ROUTES_BOX.maxLng) return null;
  return { lat: lat, lng: lng };
}
function routeTraffic_(delayMin) {
  if (delayMin >= 10) return 'heavy';
  if (delayMin >= 4) return 'moderate';
  return 'light';
}
function routeSec_(v) {
  var s = String(v == null ? '' : v).trim();
  var m = /^(\d+(?:\.\d+)?)s$/.exec(s);
  if (m) return Number(m[1]);
  var n = Number(s.replace(/s$/, ''));
  return isFinite(n) ? n : NaN;
}
/* pairs=olat,olng,dlat,dlng;olat,olng,dlat,dlng (최대 4구간) — 배열로 와도 허용 */
function routeParsePairs_(raw) {
  var s = (raw && Object.prototype.toString.call(raw) === '[object Array]') ? raw.join(';') : String(raw == null ? '' : raw);
  s = s.trim();
  if (!s) return { error: 'bad_pairs' };
  var parts = s.split(';'), out = [];
  for (var i = 0; i < parts.length; i++) {
    var t = parts[i].trim();
    if (!t) continue;
    var f = t.split(',');
    if (f.length !== 4) return { error: 'bad_pairs' };
    var o = routePoint_(f[0], f[1]), d = routePoint_(f[2], f[3]);
    if (!o || !d) return { error: 'bad_coords' };
    out.push({ o: o, d: d });
  }
  if (!out.length) return { error: 'bad_pairs' };
  if (out.length > ROUTES_MAX_PAIRS) return { error: 'too_many_pairs' };
  return { pairs: out };
}
function routeCacheKey_(mode, o, d) {
  var f3 = function (n) { return n.toFixed(3); };
  return 'rl_' + mode.charAt(0) + '_' + placesHash_(f3(o.lat) + ',' + f3(o.lng) + '>' + f3(d.lat) + ',' + f3(d.lng));
}
function routeFetchPair_(mode, o, d, key) {
  var body = {
    origin: { location: { latLng: { latitude: o.lat, longitude: o.lng } } },
    destination: { location: { latLng: { latitude: d.lat, longitude: d.lng } } },
    travelMode: mode,
    routingPreference: 'TRAFFIC_AWARE',
    units: 'METRIC'
  };
  var res;
  try {
    res = UrlFetchApp.fetch(ROUTES_URL, {
      method: 'post',
      contentType: 'application/json',
      headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': ROUTES_FIELDS },
      payload: JSON.stringify(body),
      muteHttpExceptions: true
    });
  } catch (err) {
    return { ok: false, error: 'fetch_failed' };
  }
  var code = Number(res.getResponseCode()) || 0;
  var txt = res.getContentText();
  var json = null;
  try { json = JSON.parse(txt); } catch (e) {}
  if (code !== 200) {
    var st = (json && json.error && json.error.status) ? String(json.error.status) : '';
    var msg = (json && json.error && json.error.message) ? String(json.error.message) : '';
    if (code === 429 || st === 'RESOURCE_EXHAUSTED' || /quota|exceeded/i.test(msg + ' ' + st)) return { ok: false, error: 'quota_exceeded' };
    if (code === 403 || st === 'PERMISSION_DENIED') return { ok: false, error: 'routes_denied', status: code };
    return { ok: false, error: 'routes_failed', status: code };
  }
  var r = (json && json.routes && json.routes.length) ? json.routes[0] : null;
  if (!r) return { ok: false, error: 'no_route' };
  var durS = routeSec_(r.duration), staS = routeSec_(r.staticDuration), distM = Number(r.distanceMeters);
  if (!isFinite(durS) || durS <= 0) return { ok: false, error: 'no_route' };
  var durMin = Math.round(durS / 60);
  var staMin = (isFinite(staS) && staS > 0) ? Math.round(staS / 60) : durMin;
  if (staMin > durMin) staMin = durMin;
  var delayMin = durMin - staMin;
  return {
    ok: true,
    duration_min: durMin,
    static_min: staMin,
    distance_km: (isFinite(distM) && distM > 0) ? Math.round(distM / 100) / 10 : 0,
    delay_min: delayMin,
    traffic: routeTraffic_(delayMin)
  };
}
function routeLive_(p) {
  var mode = String((p && p.mode) || 'DRIVE').trim().toUpperCase();
  if (ROUTES_MODES.indexOf(mode) < 0) return { ok: false, error: 'bad_mode', version: VERSION };
  var listRes;
  if (p && p.pairs !== undefined && String(p.pairs).trim() !== '') {
    var pr = routeParsePairs_(p.pairs);
    if (pr.error) return { ok: false, error: pr.error, version: VERSION };
    listRes = pr.pairs;
  } else {
    var o = routePoint_(p && p.olat, p && p.olng);
    var d = routePoint_(p && p.dlat, p && p.dlng);
    if (!o || !d) return { ok: false, error: 'bad_coords', version: VERSION };
    listRes = [{ o: o, d: d }];
  }
  var key = routesKey_();
  if (!key) return { ok: false, error: 'no_key', version: VERSION };
  var cache = CacheService.getScriptCache();
  var items = [], allCached = true;
  var sumDur = 0, sumSta = 0, sumDist = 0;
  for (var i = 0; i < listRes.length; i++) {
    var oo = listRes[i].o, dd = listRes[i].d;
    var ck = routeCacheKey_(mode, oo, dd);
    var hit = null;
    try { hit = cache.get(ck); } catch (e) {}
    var item = null;
    if (hit) {
      try {
        var hj = JSON.parse(hit);
        if (hj && hj.ok === true) { hj.cached = true; item = hj; }
      } catch (e2) {}
    }
    if (!item) {
      var got = routeFetchPair_(mode, oo, dd, key);
      if (!got.ok) {
        var errOut = { ok: false, error: got.error, version: VERSION };
        if (got.status) errOut.status = got.status;
        if (listRes.length > 1) errOut.index = i;
        return errOut;
      }
      item = got;
      item.cached = false;
      try { cache.put(ck, JSON.stringify(item), ROUTES_TTL); } catch (e3) {}
    }
    if (!item.cached) allCached = false;
    sumDur += item.duration_min;
    sumSta += item.static_min;
    sumDist += item.distance_km;
    items.push(item);
  }
  if (items.length === 1) {
    var one = items[0];
    return {
      ok: true, version: VERSION, mode: mode, cached: allCached,
      duration_min: one.duration_min, static_min: one.static_min,
      distance_km: one.distance_km, delay_min: one.delay_min, traffic: one.traffic
    };
  }
  var delayTotal = sumDur - sumSta;
  return {
    ok: true, version: VERSION, mode: mode, cached: allCached,
    pairs: items,
    duration_min: sumDur, static_min: sumSta,
    distance_km: Math.round(sumDist * 10) / 10, delay_min: delayTotal,
    traffic: routeTraffic_(delayTotal)
  };
}

/* --------------------------------------------------------------- helpers */

function pingTest() {
  var p = { action: 'ping' };
  Logger.log(doGet({ parameter: p }).getContent());
}

function version() { return VERSION; }
