import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { mark } from './art.js?v=20261109';
import { toTrad, fixAddressOrder } from './text.js?v=20261109';
import { suggestCats } from './categorize.js?v=20261109';
import { WHEN_TYPES, WHEN_LABEL, guessWhen } from './bdaytime.js?v=20261123';
import { parseListText } from './listparse.js?v=20261109';

const $ = (sel) => document.querySelector(sel);
const sb = createClient(SUPABASE_URL, SUPABASE_KEY);

let running = false;
let stopRequested = false;

function show(which) {
  $('#loading').hidden = true;
  $('#panel-login').hidden = which !== 'login';
  $('#panel-denied').hidden = which !== 'denied';
  $('#panel-main').hidden = which !== 'main';
}

function say(el, text, kind = '') {
  el.textContent = text;
  el.className = `status ${kind ? 'is-' + kind : ''}`.trim();
}

function log(text, kind = '') {
  const li = document.createElement('li');
  if (kind) li.className = `is-${kind}`;
  li.textContent = text;
  $('#log').appendChild(li);
  li.scrollIntoView({ block: 'nearest' });
}

/* ---------- 登入 ---------- */

async function route() {
  const { data } = await sb.auth.getSession();
  const session = data.session;
  if (!session) return show('login');
  const { data: isEditor, error } = await sb.rpc('is_editor');
  if (error || !isEditor) {
    $('#denied-email').textContent = `目前登入的信箱：${session.user.email || '未知'}`;
    return show('denied');
  }
  show('main');
  refreshStats();
  loadBdayList();
  refreshBcLeft();
  loadBcMiss();
}

async function logout() {
  await sb.auth.signOut();
  route();
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('#login-email').value.trim();
  const status = $('#login-status');
  const btn = $('#login-btn');
  btn.disabled = true;
  say(status, '確認中');
  // 先比對白名單：不在名單內的信箱，不會寄出登入信
  const check = await sb.rpc('email_allowed', { p_email: email });
  if (!check.error && check.data === false) {
    btn.disabled = false;
    say(status, '這個信箱沒有管理權限，所以不會寄出登入連結。', 'error');
    return;
  }
  say(status, '寄送中');
  const redirect = location.origin + location.pathname;
  const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: redirect } });
  btn.disabled = false;
  if (error) {
    say(status, `寄不出去：${error.message}。若剛寄過，請等一下再試。`, 'error');
  } else {
    say(status, '已寄出。請到信箱點登入連結，會自動回到這一頁。', 'ok');
  }
});

$('#logout').addEventListener('click', logout);
$('#denied-logout').addEventListener('click', logout);

sb.auth.onAuthStateChange((event) => {
  if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') route();
});

/* ---------- 補齊資料 ---------- */

async function refreshStats() {
  const total = await sb.from('restaurants').select('id', { count: 'exact', head: true });
  const todo = await sb
    .from('restaurants')
    .select('id', { count: 'exact', head: true })
    .is('hours_updated_at', null);
  $('#stat-total').textContent = total.error ? '讀取失敗' : `${total.count} 間`;
  $('#stat-todo').textContent = todo.error ? '讀取失敗' : `${todo.count} 間`;
  // 全部都查過就收起「補齊」，有新的待查店才會再出現
  if (!running) $('#fill-block').hidden = !todo.error && todo.count === 0;
  refreshUsage();
  const changed = await sb.from('restaurants').select('id', { count: 'exact', head: true }).gte('hours_change_count', 1);
  $('#stat-changed').textContent = changed.error ? '尚未啟用' : `${changed.count} 間`;
  return todo.count;
}

// 這兩個數字要和 Google Cloud 設定的上限一致，改了額度就跟著改這裡
const DAILY_LIMIT = 200;
const MONTHLY_FREE = 1000;

async function refreshUsage() {
  const { data, error } = await sb.rpc('api_usage_summary');
  const t = $('#usage-today');
  const m = $('#usage-month');
  if (error || !data) {
    t.textContent = '尚未啟用';
    m.textContent = '尚未啟用';
    return;
  }
  const dayLeft = Math.max(0, DAILY_LIMIT - data.today);
  const monLeft = Math.max(0, MONTHLY_FREE - data.month);
  t.textContent = `${dayLeft} 次（已用 ${data.today} 次，上限 ${DAILY_LIMIT}）`;
  m.textContent = `${monLeft} 次（已用 ${data.month} 次，上限 ${MONTHLY_FREE}）`;
  t.classList.toggle('is-low', dayLeft < 20);
  m.classList.toggle('is-low', monLeft < 100);
}

async function callFill(body) {
  const { data, error } = await sb.functions.invoke('fill-places', { body });
  if (error) {
    let msg = error.message;
    try {
      const j = await error.context.json();
      if (j && j.error) msg = j.error;
    } catch {
      /* 保留原本的訊息 */
    }
    throw new Error(msg);
  }
  return data;
}

function setRunning(on, dry = false) {
  running = on;
  $('#run-btn').disabled = on;
  $('#dry-btn').disabled = on;
  $('#stop-btn').hidden = !on || dry;
}

async function dryRun() {
  setRunning(true, true);
  $('#log').innerHTML = '';
  try {
    const r = await callFill({ dryRun: true, limit: 25 });
    log(`試跑完成：還有 ${r.remaining} 間沒查過，下一批會查 ${r.wouldProcess.length} 間。`, 'ok');
    if (r.wouldProcess.length) log(`下一批：${r.wouldProcess.join('、')}`);
  } catch (e) {
    log(`試跑失敗：${e.message}`, 'error');
  } finally {
    setRunning(false);
  }
}

async function run() {
  setRunning(true);
  stopRequested = false;
  $('#log').innerHTML = '';
  let round = 0;
  let totalMatched = 0;
  let totalNotFound = 0;
  try {
    while (!stopRequested) {
      round += 1;
      log(`第 ${round} 批處理中`);
      const r = await callFill({ limit: 20 });
      totalMatched += r.matched;
      totalNotFound += r.notFound.length;
      log(
        `第 ${round} 批完成：查到 ${r.matched} 間，沒找到 ${r.notFound.length} 間，` +
          `其中 ${r.withoutHours} 間 Google 沒有營業時間。還剩 ${r.remaining} 間。`,
        r.failed.length ? 'error' : 'ok'
      );
      if (r.notFound.length) log(`沒找到：${r.notFound.join('、')}`);
      if (r.failed.length) {
        log(`出錯：${r.failed.map((f) => `${f.name}（${f.error}）`).join('；')}`, 'error');
        log('先停下來，避免繼續出錯。處理好後再按一次，查過的不會重複。', 'error');
        break;
      }
      if (r.remaining === 0 || r.processed === 0) break;
    }
    if (stopRequested) log('已停止。', 'error');
    else log(`結束。這次共查到 ${totalMatched} 間，沒找到 ${totalNotFound} 間。`, 'ok');
  } catch (e) {
    log(`失敗：${e.message}`, 'error');
  } finally {
    setRunning(false);
    refreshStats();
  }
}

$('#run-btn').addEventListener('click', () => !running && run());
$('#dry-btn').addEventListener('click', () => !running && dryRun());
$('#stop-btn').addEventListener('click', () => {
  stopRequested = true;
});

/* ---------- 共用：回傳筆數不足的說明，以及把待處理的內容記在這台瀏覽器 ---------- */

function shortReason(results, sent) {
  const last = results.length ? String(results[results.length - 1].message || '') : '';
  if (/Google (403|429)/.test(last)) return 'Google 額度或權限出了問題，剩下的先停下。請看上一行的錯誤訊息。';
  return `送出 ${sent} 筆，只收到 ${results.length} 筆結果，沒收到結果的先留在文字框。可能是 add-places 還沒更新到最新版，請重新部署後再試。`;
}

// 沒處理完的內容存在這台瀏覽器，重新開頁面還在
function keepText(sel, key) {
  const el = $(sel);
  try {
    const saved = localStorage.getItem(key);
    if (saved && !el.value) el.value = saved;
  } catch {
    /* 瀏覽器不讓存就算了 */
  }
  const save = () => {
    try {
      if (el.value.trim()) localStorage.setItem(key, el.value);
      else localStorage.removeItem(key);
    } catch {
      /* 同上 */
    }
  };
  el.addEventListener('input', save);
  return save;
}

/* ---------- 抽查營業時間 ---------- */

let rechecking = false;
$('#recheck-btn').addEventListener('click', async () => {
  if (rechecking) return;
  rechecking = true;
  $('#recheck-btn').disabled = true;
  const out = $('#recheck-log');
  out.innerHTML = '';
  const addLog = (text, kind = '') => {
    const li = document.createElement('li');
    if (kind) li.className = `is-${kind}`;
    li.textContent = text;
    out.appendChild(li);
  };
  try {
    addLog('抽查中，約需 40 秒，請不要關掉這一頁。');
    const r = await callFill({ mode: 'recheck', limit: 10 });
    addLog(`抽查 ${r.checked} 間：營業時間有變 ${r.changed.length} 間，沒變 ${r.same.length} 間。`, 'ok');
    if (r.changed.length) addLog(`有變而且已更新：${r.changed.join('、')}`);
    if (r.same.length) addLog(`沒變：${r.same.join('、')}`);
    if (r.notFound.length) addLog(`Google 沒對到：${r.notFound.join('、')}`, 'error');
    if (r.failed.length) addLog(`出錯：${r.failed.map((f) => `${f.name}（${f.error}）`).join('；')}`, 'error');
  } catch (e) {
    addLog(`失敗：${e.message}`, 'error');
  } finally {
    rechecking = false;
    $('#recheck-btn').disabled = false;
    refreshStats();
  }
});

/* ---------- 整理地址與地區 ---------- */

let fixing = false;
async function fixAddresses() {
  fixing = true;
  $('#fix-btn').disabled = true;
  const out = $('#fix-log');
  out.innerHTML = '';
  const addLog = (text, kind = '') => {
    const li = document.createElement('li');
    if (kind) li.className = `is-${kind}`;
    li.textContent = text;
    out.appendChild(li);
  };
  try {
    const [rs, ar] = await Promise.all([
      sb.from('restaurants').select('id,name,address,area_id').limit(3000),
      sb.from('areas').select('id,name,county').limit(200),
    ]);
    if (rs.error) throw new Error(rs.error.message);
    if (ar.error) throw new Error(ar.error.message);
    const data = rs.data;
    const other = ar.data.find((x) => x.name === '其他地區');
    const areaOf = (addr) => {
      const t = String(addr || '').replace(/臺/g, '台');
      const hit = ar.data.find((x) => x.county !== '其他' && t.includes(x.county + x.name));
      return hit ? hit.id : other ? other.id : null;
    };
    const plan = new Map();
    for (const r of data) {
      if (!r.address) continue;
      const next = fixAddressOrder(r.address);
      const upd = {};
      if (next !== r.address) upd.address = next;
      // 只修「現在被歸在其他地區或沒有地區」的店，避免動到你手動調整過的
      if (!r.area_id || r.area_id === other?.id) {
        const id = areaOf(next);
        if (id && id !== r.area_id) upd.area_id = id;
      }
      if (Object.keys(upd).length) plan.set(r.id, upd);
    }
    const todo = data.filter((r) => plan.has(r.id));
    if (!todo.length) {
      addLog(`檢查了 ${data.length} 間，地址和地區都沒有需要修的。`, 'ok');
      return;
    }
    let done = 0;
    for (const r of todo) {
      const upd = plan.get(r.id);
      const next = upd.address || r.address;
      const { error: e } = await sb.from('restaurants').update(upd).eq('id', r.id);
      if (e) {
        addLog(`失敗：${r.name}（${e.message}）`, 'error');
        continue;
      }
      done += 1;
      addLog(`${r.name}：${next}${upd.area_id ? '（已重新判斷地區）' : ''}`);
    }
    addLog(`完成：檢查 ${data.length} 間，改了 ${done} 間。`, done === todo.length ? 'ok' : 'error');
  } catch (e) {
    addLog(`失敗：${e.message}`, 'error');
  } finally {
    fixing = false;
    $('#fix-btn').disabled = false;
  }
}
$('#fix-btn').addEventListener('click', () => !fixing && fixAddresses());

/* ---------- 自動分類未分類的店 ---------- */

let catting = false;
async function autoCategorize() {
  catting = true;
  $('#cat-btn').disabled = true;
  const out = $('#cat-log');
  out.innerHTML = '';
  const addLog = (text, kind = '') => {
    const li = document.createElement('li');
    if (kind) li.className = `is-${kind}`;
    li.textContent = text;
    out.appendChild(li);
  };
  try {
    const [rs, cs, links] = await Promise.all([
      sb.from('restaurants').select('id,name').limit(3000),
      sb.from('categories').select('id,name').limit(500),
      sb.from('restaurant_categories').select('restaurant_id').limit(10000),
    ]);
    for (const x of [rs, cs, links]) if (x.error) throw new Error(x.error.message);
    const has = new Set(links.data.map((l) => l.restaurant_id));
    const idByName = new Map(cs.data.map((c) => [c.name, c.id]));
    const names = [...idByName.keys()];
    const todo = rs.data.filter((r) => !has.has(r.id));
    if (!todo.length) {
      addLog('每一間都已經有分類了。', 'ok');
      return;
    }
    const rows = [];
    let hit = 0;
    for (const r of todo) {
      const picked = suggestCats(r.name, [], names);
      if (!picked.length) continue;
      hit += 1;
      for (const n of picked) rows.push({ restaurant_id: r.id, category_id: idByName.get(n) });
      addLog(`${r.name}：${picked.join('、')}`);
    }
    if (rows.length) {
      const { error } = await sb.from('restaurant_categories').insert(rows);
      if (error) throw new Error(error.message);
    }
    addLog(`完成：${todo.length} 間未分類，分好 ${hit} 間，${todo.length - hit} 間對不上，留在未分類。`, 'ok');
  } catch (e) {
    addLog(`失敗：${e.message}`, 'error');
  } finally {
    catting = false;
    $('#cat-btn').disabled = false;
  }
}
$('#cat-btn').addEventListener('click', () => !catting && autoCategorize());

/* ---------- 貼連結新增 ---------- */

const ADD_CHUNK = 6;
let adding = false;

async function callAdd(lines) {
  const { data, error } = await sb.functions.invoke('add-places', { body: { lines } });
  if (error) {
    let msg = error.message;
    try {
      const j = await error.context.json();
      if (j && j.error) msg = j.error;
    } catch {
      /* 保留原本的訊息 */
    }
    throw new Error(msg);
  }
  return data.results || [];
}

async function addPlaces() {
  const lines = $('#add-input')
    .value.split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!lines.length) return;
  adding = true;
  $('#add-btn').disabled = true;
  const out = $('#add-log');
  out.innerHTML = '';
  const addLog = (text, kind = '') => {
    const li = document.createElement('li');
    if (kind) li.className = `is-${kind}`;
    li.textContent = text;
    out.appendChild(li);
    li.scrollIntoView({ block: 'nearest' });
  };
  let added = 0;
  let exists = 0;
  let failed = 0;
  const failedLines = [];
  try {
    for (let i = 0; i < lines.length; i += ADD_CHUNK) {
      const chunk = lines.slice(i, i + ADD_CHUNK);
      addLog(`處理第 ${i + 1} 到 ${i + chunk.length} 筆，共 ${lines.length} 筆`);
      // 共同備註放前面，每行自己的備註接在後面；文字框裡留的仍是原本那行，重試時不會重複加
      const common = $('#add-note').value.trim();
      const sent = chunk.map((line) => {
        const m = line.match(/https?:\/\/\S+/);
        if (!m || !common) return line;
        const own = line.replace(m[0], '').trim();
        return `${m[0]} ${[common, own].filter(Boolean).join(' ')}`;
      });
      const results = await callAdd(sent);
      results.forEach((r, k) => {
        if (r.status === 'added') {
          added += 1;
          addLog(`新增：${r.name}（${r.message.replace('已新增，', '').replace('已新增', '')}）`.replace('（）', ''), 'ok');
        } else if (r.status === 'exists') {
          exists += 1;
          addLog(`略過：${r.name}（${r.message}）`);
        } else {
          failed += 1;
          failedLines.push(chunk[k]);
          addLog(`失敗：${r.input}（${r.message}）`, 'error');
        }
      });
      if (results.length < chunk.length) {
        failed += chunk.length - results.length;
        failedLines.push(...chunk.slice(results.length));
        addLog(shortReason(results, chunk.length), 'error');
        break;
      }
    }
    addLog(`結束：新增 ${added} 間，已存在 ${exists} 間，失敗 ${failed} 間。`, failed ? 'error' : 'ok');
    // 只留下失敗的，方便修正後再按一次
    $('#add-input').value = failedLines.join('\n');
    saveAdd();
  } catch (e) {
    addLog(`失敗：${e.message}`, 'error');
  } finally {
    adding = false;
    $('#add-btn').disabled = false;
    refreshStats();
  }
}
$('#add-btn').addEventListener('click', () => !adding && addPlaces());

/* ---------- 貼清單文字新增（依店名） ---------- */

const normKey = (s) => toTrad(String(s || '')).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
let listAdding = false;
let listStop = false;

$('#list-parse').addEventListener('click', () => {
  const names = parseListText($('#list-input').value);
  $('#list-names').value = names.join('\n');
  saveNames();
  const out = $('#list-log');
  out.innerHTML = '';
  const li = document.createElement('li');
  li.textContent = names.length ? `解析出 ${names.length} 間。請看一下有沒有不是店名的行，刪掉再新增。` : '沒有解析出店名。';
  out.appendChild(li);
});

async function addByNames() {
  const names = $('#list-names')
    .value.split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!names.length) return;
  const note = $('#list-note').value.trim() || null;
  listAdding = true;
  listStop = false;
  $('#list-add').disabled = true;
  $('#list-stop').hidden = false;
  $('#list-stop').disabled = false;
  const out = $('#list-log');
  out.innerHTML = '';
  const addLog = (text, kind = '') => {
    const li = document.createElement('li');
    if (kind) li.className = `is-${kind}`;
    li.textContent = text;
    out.appendChild(li);
    li.scrollIntoView({ block: 'nearest' });
  };
  let added = 0;
  let exists = 0;
  let failed = 0;
  const retry = []; // Google 暫時出錯或額度用完，下次可以直接再試
  const miss = []; // Google 有回應但對不到店，要改店名再試，不然只會浪費次數
  let todo = names;
  let done = 0; // todo 裡已經送出並收到結果的筆數
  // 每處理完一批就更新文字框：成功與已存在的拿掉，只留還沒處理和要重試的
  const sync = () => {
    $('#list-names').value = [...retry, ...todo.slice(done)].join('\n');
    saveNames();
    if (miss.length) {
      const prev = $('#list-miss').value.trim();
      const all = [...new Set([...(prev ? prev.split('\n') : []), ...miss])];
      $('#list-miss').value = all.join('\n');
      saveMiss();
      miss.length = 0;
    }
  };
  try {
    const { data: have, error } = await sb.from('restaurants').select('name').limit(5000);
    if (error) throw new Error(error.message);
    const haveKeys = (have || []).map((r) => normKey(r.name));
    todo = [];
    for (const n of names) {
      const k = normKey(n);
      if (k && haveKeys.some((h) => h === k || (k.length >= 4 && (h.includes(k) || k.includes(h)) && Math.min(h.length, k.length) >= 4))) {
        exists += 1;
        addLog(`略過：${n}（名稱已在清單裡）`);
      } else todo.push(n);
    }
    sync();
    addLog(`要查詢 ${todo.length} 間，每間約 4 秒，請不要關掉這一頁。`);
    for (let i = 0; i < todo.length; i += ADD_CHUNK) {
      if (listStop) {
        addLog('已停止。剩下的店名留在文字框，之後再按一次就好。', 'error');
        break;
      }
      const chunk = todo.slice(i, i + ADD_CHUNK);
      addLog(`處理第 ${i + 1} 到 ${i + chunk.length} 筆，共 ${todo.length} 筆`);
      const { data, error: e } = await sb.functions.invoke('add-places', {
        body: { items: chunk.map((name) => ({ name, note })) },
      });
      if (e) {
        let msg = e.message;
        try {
          const j = await e.context.json();
          if (j && j.error) msg = j.error;
        } catch {
          /* 保留原本的訊息 */
        }
        throw new Error(msg);
      }
      const results = data.results || [];
      results.forEach((r, k) => {
        if (r.status === 'added') {
          added += 1;
          addLog(`新增：${r.name}（${r.message.replace('已新增，', '').replace('已新增', '')}）`.replace('（）', ''), 'ok');
        } else if (r.status === 'exists') {
          exists += 1;
          addLog(`略過：${r.name}（${r.message}）`);
        } else {
          failed += 1;
          const temporary = /Google (403|429|5\d\d)|寫入失敗/.test(String(r.message));
          (temporary ? retry : miss).push(chunk[k]);
          addLog(`沒新增：${r.input}（${r.message}）`, 'error');
        }
      });
      done = i + results.length;
      sync();
      if (results.length < chunk.length) {
        addLog(shortReason(results, chunk.length), 'error');
        break;
      }
    }
    addLog(`結束：新增 ${added} 間，已存在 ${exists} 間，沒新增 ${failed} 間。`, failed ? 'error' : 'ok');
    if ($('#list-names').value.trim()) addLog('還沒處理完的店名留在上面的文字框，額度恢復後再按一次就好。');
    if ($('#list-miss').value.trim()) addLog('Google 對不到的店名放在下面「對不到的店名」，改好店名再貼回上面。');
  } catch (e) {
    sync();
    addLog(`失敗：${e.message}。已處理的店已從文字框拿掉，剩下的可以再按一次。`, 'error');
  } finally {
    listAdding = false;
    $('#list-add').disabled = false;
    $('#list-stop').hidden = true;
    refreshStats();
  }
}
$('#list-add').addEventListener('click', () => !listAdding && addByNames());
$('#list-stop').addEventListener('click', () => {
  listStop = true;
  $('#list-stop').disabled = true;
  $('#list-log').insertAdjacentHTML('beforeend', '<li>收到，這一批處理完就停（最多 6 間）。</li>');
});

/* ---------- 壽星優惠 ---------- */

const BDAY_CHUNK = 10;
let bdayRunning = false;
let bdayStop = false;

function parseBdayLine(line) {
  const f = line.split(/[｜|]/).map((s) => s.trim());
  return { brand: f[0] || '', offer: f[1] || '', tags: f[2] || '', note: f[3] || '', source: f[4] || '', keyword: f[5] || '' };
}

let bdayRows = [];
const escA = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

async function loadBdayList() {
  const el = $('#bday-list');
  const { data, error } = await sb
    .from('birthday_brands')
    .select('*')
    .order('brand');
  if (error) {
    el.innerHTML = `<li class="muted">${/does not exist|schema cache/.test(error.message) ? '尚未啟用，請先執行 009_birthday.sql' : '讀取失敗'}</li>`;
    return;
  }
  bdayRows = data;
  $('#bday-summary').textContent = `修改或刪除現有優惠（共 ${data.length} 筆）`;
  if (!data.length) {
    el.innerHTML = '<li class="muted">還沒有資料</li>';
    return;
  }
  el.innerHTML = data.map(bdayRowHtml).join('');
  filterBdayList();
}

function bdayRowHtml(b) {
  return `<li data-id="${b.id}" data-name="${escA(`${b.brand} ${(b.tags || []).join(' ')}`.toLowerCase())}">
    <div><strong>${escA(b.brand)}</strong><span class="muted">${escA(b.offer)}</span></div>
    <span class="bday-actions">
      <button type="button" class="btn-text" data-bday-edit="${b.id}">修改</button>
      <button type="button" class="btn-text" data-bday-del="${b.id}">刪除</button>
    </span>
  </li>`;
}

// 修改表單：直接在那一列展開，存檔後回到一般顯示
function bdayEditHtml(b) {
  const f = (label, name, value, area = false) =>
    `<label class="field field-wide"><span>${label}</span>${
      area
        ? `<textarea name="${name}" rows="2">${escA(value)}</textarea>`
        : `<input type="text" name="${name}" value="${escA(value)}" />`
    }</label>`;
  return `<li data-id="${b.id}" class="is-editing">
    <form class="bday-edit" data-bday-form="${b.id}">
      ${f('品牌', 'brand', b.brand)}
      ${f('優惠內容', 'offer', b.offer, true)}
      ${f('標籤（用逗號隔開）', 'tags', (b.tags || []).join(', '))}
      <label class="field field-wide"><span>使用時間</span><select name="when_type">${WHEN_TYPES.map(
        (w) => `<option value="${w}"${(b.when_type || guessWhen(b.offer, b.note)) === w ? ' selected' : ''}>${WHEN_LABEL[w]}</option>`
      ).join('')}</select></label>
      ${f('備註', 'note', b.note || '', true)}
      ${f('有分店的縣市（用逗號隔開，空白代表不確定或全台都有）', 'counties', (b.counties || []).join(', '))}
      ${f('沒有分店的縣市（用逗號隔開，例如 新竹市, 新竹縣）', 'no_counties', (b.no_counties || []).join(', '))}
      ${f('來源（可以放多個網址，用空白隔開）', 'source', b.source || '')}
      <div class="row actions">
        <button type="submit" class="btn-primary">儲存</button>
        <button type="button" class="btn-secondary" data-bday-cancel="${b.id}">取消</button>
      </div>
      <p class="status" aria-live="polite"></p>
    </form>
  </li>`;
}

// 依輸入的文字只顯示符合的品牌（也比對標籤）
function filterBdayList() {
  const q = $('#bday-search').value.trim().toLowerCase();
  document.querySelectorAll('#bday-list li[data-name]').forEach((li) => {
    li.hidden = !!q && !li.dataset.name.includes(q);
  });
}
$('#bday-search').addEventListener('input', filterBdayList);

$('#bday-list').addEventListener('click', async (e) => {
  const edit = e.target.closest('[data-bday-edit]');
  if (edit) {
    const b = bdayRows.find((x) => x.id === Number(edit.dataset.bdayEdit));
    if (b) edit.closest('li').outerHTML = bdayEditHtml(b);
    return;
  }
  const cancel = e.target.closest('[data-bday-cancel]');
  if (cancel) {
    const b = bdayRows.find((x) => x.id === Number(cancel.dataset.bdayCancel));
    if (b) cancel.closest('li').outerHTML = bdayRowHtml(b);
    return;
  }
  const btn = e.target.closest('[data-bday-del]');
  if (!btn) return;
  // 按第一次變成「確定刪除？」，再按一次才刪，避免誤按
  if (!btn.dataset.armed) {
    btn.dataset.armed = '1';
    btn.textContent = '確定刪除？';
    setTimeout(() => {
      delete btn.dataset.armed;
      btn.textContent = '刪除';
    }, 4000);
    return;
  }
  const { error } = await sb.from('birthday_brands').delete().eq('id', Number(btn.dataset.bdayDel));
  if (error) btn.textContent = '刪除失敗';
  else loadBdayList();
});

$('#bday-list').addEventListener('submit', async (e) => {
  const form = e.target.closest('[data-bday-form]');
  if (!form) return;
  e.preventDefault();
  const id = Number(form.dataset.bdayForm);
  const v = (n) => form.elements[n].value.trim();
  const status = form.querySelector('.status');
  if (!v('brand') || !v('offer')) {
    say(status, '品牌和優惠內容都要填', 'error');
    return;
  }
  const upd = {
    brand: v('brand'),
    offer: v('offer'),
    tags: v('tags').split(/[,，、]/).map((t) => t.trim()).filter(Boolean),
    note: v('note') || null,
    source: v('source') || null,
    when_type: v('when_type'),
    counties: v('counties').split(/[,，、]/).map((x) => x.trim().replace(/臺/g, '台')).filter(Boolean),
    counties_status: 'manual',
    no_counties: v('no_counties').split(/[,，、]/).map((x) => x.trim().replace(/臺/g, '台')).filter(Boolean),
    updated_at: new Date().toISOString(),
  };
  say(status, '儲存中');
  const { error } = await sb.from('birthday_brands').update(upd).eq('id', id);
  if (error) {
    say(status, /duplicate|unique/.test(error.message) ? '已經有同名的品牌了' : `儲存失敗：${error.message}`, 'error');
    return;
  }
  const b = bdayRows.find((x) => x.id === id);
  Object.assign(b, upd);
  form.closest('li').outerHTML = bdayRowHtml(b);
  filterBdayList();
});

async function addBdays() {
  const lines = $('#bday-input')
    .value.split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!lines.length) return;
  bdayRunning = true;
  bdayStop = false;
  $('#bday-add').disabled = true;
  $('#bday-stop').hidden = false;
  $('#bday-stop').disabled = false;
  const out = $('#bday-log');
  out.innerHTML = '';
  const addLog = (text, kind = '') => {
    const li = document.createElement('li');
    if (kind) li.className = `is-${kind}`;
    li.textContent = text;
    out.appendChild(li);
    li.scrollIntoView({ block: 'nearest' });
  };
  let done = 0;
  const retry = [];
  const sync = () => {
    $('#bday-input').value = [...retry, ...lines.slice(done)].join('\n');
    saveBday();
  };
  try {
    for (let i = 0; i < lines.length; i += BDAY_CHUNK) {
      if (bdayStop) {
        addLog('已停止。剩下的留在文字框，之後再按一次就好。', 'error');
        break;
      }
      const chunk = lines.slice(i, i + BDAY_CHUNK);
      addLog(`處理第 ${i + 1} 到 ${i + chunk.length} 個品牌，共 ${lines.length} 個`);
      // 只存品牌與優惠，不再找分店，所以不用呼叫 Google，也不花查詢額度
      const results = [];
      for (const line of chunk) {
        const it = parseBdayLine(line);
        const tags = it.tags.split(/[,，、]/).map((t) => t.trim()).filter(Boolean);
        if (!it.brand || !it.offer) {
          results.push({ brand: it.brand || '(空白)', status: 'failed', message: '品牌和優惠都要填' });
          continue;
        }
        const { error } = await sb.from('birthday_brands').upsert(
          {
            brand: it.brand,
            offer: it.offer,
            tags,
            note: it.note || null,
            source: it.source || null,
            keyword: it.keyword || null,
            when_type: guessWhen(it.offer, it.note),
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'brand' }
        );
        results.push(error ? { brand: it.brand, status: 'failed', message: error.message } : { brand: it.brand, status: 'ok', message: '已存好' });
      }
      results.forEach((r, k) => {
        if (r.status === 'ok') addLog(`${r.brand}：${r.message}`, 'ok');
        else {
          retry.push(chunk[k]);
          addLog(`${r.brand}：${r.message}`, 'error');
        }
      });
      done = i + results.length;
      sync();
      if (results.length < chunk.length) {
        addLog(shortReason(results, chunk.length), 'error');
        break;
      }
    }
    addLog('結束。', 'ok');
  } catch (e) {
    sync();
    addLog(`失敗：${e.message}`, 'error');
  } finally {
    bdayRunning = false;
    $('#bday-add').disabled = false;
    $('#bday-stop').hidden = true;
    loadBdayList();
    refreshStats();
  }
}
$('#bday-add').addEventListener('click', () => !bdayRunning && addBdays());
$('#bday-stop').addEventListener('click', () => {
  bdayStop = true;
  $('#bday-stop').disabled = true;
});

/* ---------- 用 Google 查壽星優惠品牌的分店縣市 ---------- */

let bcRunning = false;
let bcStop = false;

async function refreshBcLeft() {
  const { count, error } = await sb.from('birthday_brands').select('id', { count: 'exact', head: true }).is('counties_checked_at', null);
  $('#bc-left').textContent = error ? '尚未啟用，請先執行 015_birthday_counties_checked.sql' : `還有 ${count} 個品牌沒查過。`;
  return error ? 0 : count;
}

async function runBc() {
  bcRunning = true;
  bcStop = false;
  $('#bc-run').disabled = true;
  $('#bc-stop').hidden = false;
  $('#bc-stop').disabled = false;
  const out = $('#bc-log');
  out.innerHTML = '';
  const addLog = (text, kind = '') => {
    const li = document.createElement('li');
    if (kind) li.className = `is-${kind}`;
    li.textContent = text;
    out.appendChild(li);
    li.scrollIntoView({ block: 'nearest' });
  };
  try {
    for (;;) {
      if (bcStop) {
        addLog('已停止，之後再按一次會從沒查過的繼續。', 'error');
        break;
      }
      addLog('查詢中，每個品牌約 4 秒，請不要關掉這一頁。');
      const { data, error } = await sb.functions.invoke('bday-counties', { body: { limit: 8 } });
      if (error) {
        let msg = error.message;
        try {
          const j = await error.context.json();
          if (j && j.error) msg = j.error;
        } catch {
          /* 保留原本的訊息 */
        }
        throw new Error(msg);
      }
      const results = data.results || [];
      // 在網頁端把結果狀態寫回去，就算函式是舊版也能分出大型連鎖和找不到
      for (const r of results) {
        if (['found', 'big', 'none'].includes(r.status)) {
          await sb.from('birthday_brands').update({ counties_status: r.status }).eq('brand', r.brand);
        }
      }
      for (const r of results) {
        if (r.status === 'found') addLog(`${r.brand}：${r.counties.join('、')}`, 'ok');
        else if (r.status === 'big') addLog(`${r.brand}：大型連鎖，留空白`);
        else if (r.status === 'none') addLog(`${r.brand}：Google 找不到分店，留空白`);
        else addLog(`${r.brand}：${r.message}`, 'error');
      }
      if (results.some((r) => r.status === 'failed')) {
        addLog('遇到錯誤先停下。如果是額度用完，過了台灣下午 3 點再按一次。', 'error');
        break;
      }
      if (!results.length || !data.left) {
        addLog('全部查完了。', 'ok');
        break;
      }
    }
  } catch (e) {
    addLog(`失敗：${e.message}`, 'error');
  } finally {
    bcRunning = false;
    $('#bc-run').disabled = false;
    $('#bc-stop').hidden = true;
    refreshBcLeft();
    refreshStats();
    loadBdayList();
    loadBcMiss();
  }
}

// Google 找不到分店的品牌，整理出來讓站主手動補
async function loadBcMiss() {
  const el = $('#bc-miss');
  // 舊版查詢函式不會記錄狀態，所以「查過、縣市空白、沒有狀態」的也算找不到
  const { data, error } = await sb
    .from('birthday_brands')
    .select('id,brand,counties,counties_status,counties_checked_at')
    .or('counties_status.eq.none,and(counties_status.is.null,counties_checked_at.not.is.null,counties.eq.{})')
    .order('brand');
  if (error) {
    $('#bc-miss-box').hidden = true;
    return;
  }
  $('#bc-miss-box').hidden = !data.length;
  $('#bc-miss-summary').textContent = `Google 找不到分店的品牌（${data.length} 個，請手動補）`;
  el.innerHTML = data
    .map(
      (b) => `<li class="bc-miss-row" data-id="${b.id}">
        <div><strong>${escA(b.brand)}</strong>
          <a class="muted" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(b.brand)}" target="_blank" rel="noopener noreferrer">在 Google Map 查</a></div>
        <form class="bc-miss-form" data-bc-form="${b.id}">
          <input type="text" name="counties" placeholder="例如 台北市, 新北市" aria-label="${escA(b.brand)} 有分店的縣市" />
          <button type="submit" class="btn-secondary">儲存</button>
          <button type="button" class="btn-text" data-bc-all="${b.id}">全台都有</button>
        </form>
      </li>`
    )
    .join('');
}

$('#bc-miss').addEventListener('submit', async (e) => {
  const form = e.target.closest('[data-bc-form]');
  if (!form) return;
  e.preventDefault();
  const counties = form.elements.counties.value.split(/[,，、\s]+/).map((x) => x.trim().replace(/臺/g, '台')).filter(Boolean);
  if (!counties.length) return;
  const { error } = await sb.from('birthday_brands').update({ counties, counties_status: 'manual' }).eq('id', Number(form.dataset.bcForm));
  if (!error) loadBcMiss();
});
$('#bc-miss').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-bc-all]');
  if (!btn) return;
  const { error } = await sb.from('birthday_brands').update({ counties: [], counties_status: 'manual' }).eq('id', Number(btn.dataset.bcAll));
  if (!error) loadBcMiss();
});
$('#bc-run').addEventListener('click', () => !bcRunning && runBc());
$('#bc-stop').addEventListener('click', () => {
  bcStop = true;
  $('#bc-stop').disabled = true;
});

const saveAdd = keepText('#add-input', 'fooood:pending-links');
const saveNames = keepText('#list-names', 'fooood:pending-names');
const saveMiss = keepText('#list-miss', 'fooood:missed-names');
const saveBday = keepText('#bday-input', 'fooood:pending-bday');

$('#brand-mark').innerHTML = mark();
route();
