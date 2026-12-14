// 指導員の画面：週ごとの割り当て、確定と通知、キャンセル希望の対応、確認状況
import { getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut } from "./backend.js";
import {
  doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc, collection, collectionGroup, query, where, getDocs,
  serverTimestamp, writeBatch, Timestamp, onSnapshot, increment
} from "./backend.js";
import {
  CFG, app as fbApp, db, WD, P, ymOf, dateStr, parseDate, addDays, mondayOf, today, md, label, slotKey, esc,
  toast, sheet, closeSheet, onOverlayClose, friendlyError, enablePush, pushReasonText, listenForeground,
  installButton, firstVisitInstall, indexLinkOf, sendNow, pushStatusHtml, isPC, applyView, onViewChange, lookSettingsHtml, getPref, isMikiwame, kenteiOn, kentei1AgeNg, kentei2Limit, kentei2LimitNg, kentei2Soon, KENTEI2_MSG, lessonPlan, lessonItems, nextSpecial, isHwType, noRange, lessonMin, doneOf, bookingEnd, paceOf, paceText, karimenExpiryOf, expiriesOf, expiryText, trackAccess, noticeHead, busySheet, noticeRow, mdS, saveNotices, noticeHistoryHtml, DEMO } from "./common.js";

const auth = getAuth(fbApp);
self.__boot && self.__boot.push("instructor");
const root = document.getElementById("app");
const S = {
  uid: null, me: null, view: "assign", week: addDays(mondayOf(today()), getPref("startweek", "next") === "this" ? 0 : 7), mode: "slot", balOpen: getPref("balopen", "0") === "1", pick: null, ptype: null,
  off: {}, offWeek: addDays(mondayOf(today()), 7), offTimers: {}, students: [], avail: {}, late: {}, bookings: [], pending: [], confirmed: false, cancelReqs: [], loading: false, indexLinks: new Set()
};
const wid = () => dateStr(S.week);
const days = () => { const r = []; for (let i = 0; i < 7; i++) { const d = addDays(S.week, i); if (CFG.openDays.includes(d.getDay())) r.push(dateStr(d)); } return r; };
const ST = tok => S.students.find(s => s.token === tok);
// 教習生の名前の出し方：「山田 太郎さん（0001）」（教習生番号が無い人は番号なし。依頼者指定）
const nm = s => s ? `${s.name}さん${s.studentNo ? `（${s.studentNo}）` : ""}` : "";
const shortName = s => (s.name || "").split(/[\s　]/)[0].slice(0, 4);
const dayMax = s => CFG.dailyMax[s.stage] || 2;

/* ---------- ログイン ---------- */
function renderLogin(msg = "") {
  root.innerHTML = `<section class="panel"><div class="phead"><div><h2>職員ログイン</h2><small>${esc(CFG.schoolName)} 指導員用</small></div></div>
  <div class="body"><form id="lf" onsubmit="return false">
  <div class="field"><label for="em">メールアドレス</label><input id="em" type="email" autocomplete="username" required></div>
  <div class="field"><label for="pw">パスワード</label><input id="pw" type="password" autocomplete="current-password" required></div>
  ${msg ? `<div class="banner warn">${esc(msg)}</div>` : ""}
  <button class="btn accent full" data-act="login">ログイン</button></form><p class="center" style="margin:10px 0 0">${installButton()}<a class="linkbtn" href="guide-instructor.html">使い方</a></p></div></section>`;
  // QRのURL（?e=メールアドレス）から開いた時は、メールアドレスを入れておく
  const e = new URLSearchParams(location.search).get("e"); if (e && !document.getElementById("em").value) document.getElementById("em").value = e;
}
firstVisitInstall("staff");
// ログアウトさせた理由（signOut の後に呼ばれる「ログアウト時の描き直し」で消えないように取っておく）
let loginMsg = "";
onAuthStateChanged(auth, async user => {
  self.__boot && self.__boot.push("instructor:ログイン確認");
  if (!user) { stopWatch(); stopCancelWatch(); S.uid = null; S.me = null; showView("assign", true); renderNav(); renderLogin(loginMsg); loginMsg = ""; return; }
  S.uid = user.uid;
  try {
    const me = await getDoc(doc(db, "instructors", user.uid));
    if (!me.exists()) { loginMsg = `指導員として登録されていません。事務所に確認してください。（このアカウントのユーザーUID：${user.uid}）`; await signOut(auth); return; }
    S.me = me.data(); renderNav(); trackAccess("instructor", user.uid);
    listenForeground(() => loadWeek());
    watchCancelReqs();
    await loadWeek();
    showStaffNotice();
    if (location.hash === "#manage") showView("manage");
    else if (location.hash === "#settings") showView("settings");
    else if (location.hash === "#notice") showView("notice");
    else if (location.hash === "#off") showView("off");
  } catch (e) {
    // ログインはできているので、ログイン画面には戻さず、理由とやり直しのボタンを出す
    noteIndex(e);
    root.innerHTML = `<section class="panel"><div class="body"><div class="banner warn">${esc(friendlyError(e))}</div>${indexBanner()}
      <div class="list"><button class="btn primary full" data-act="retry">もう一度読み込む</button><button class="btn full" data-act="logout">ログアウト</button></div></div></section>`;
  }
});
// アプリを開いた時のお知らせ：あいさつと、キャンセル希望・本日の検定・チェック待ちなどを箇条書き（0件でも出す）
let noticeAt = 0, seenKeys = null, staffPending = false;
// お知らせの項目（key は新着かどうかを見分けるため）。1項目1行に収まるよう短く書く
const nsName = s => esc(nm(s));
function staffItems() {
  const items = [];
  cancelReqGroups().forEach(b => { const s = ST(b.token), ps = b.pairId ? S.cancelReqs.filter(x => x.pairId === b.pairId && x.token === b.token).map(x => x.period).sort((m, n) => m - n) : [b.period]; items.push([`cr:${b.id}`, noticeRow("キャンセル希望", `${nsName(s)}<small>${mdS(b.date)}${ps.join("・")}限</small>`, "warn")]); });
  S.students.filter(s => kenteiOn(s)).forEach(s => items.push([`kt:${s.token}:${dateStr(today())}`, noticeRow("本日検定", nsName(s), "ok")]));
  kenteiDue().forEach(s => items.push([`kr:${s.token}:${s[`mikiwame${s.stage}`].kenteiDate}`, noticeRow("検定結果", `${nsName(s)}<small>${KN(s)}の結果を入れてください</small>`, "warn")]));
  const unchecked = uncheckedItems();
  if (unchecked.length) items.push([`unc:${unchecked.map(it => it.bookings[0].id).join(",")}`, noticeRow("実施チェック", `終わった教習のチェック待ち ${unchecked.length}件`, "warn")]);
  S.students.flatMap(s => expiriesOf(s).map(e => [s, e])).sort((a, b) => a[1].days - b[1].days)
    .forEach(([s, e]) => items.push([`ex:${s.token}:${e.key}:${e.date}`, noticeRow("期限", `${nsName(s)}<small>${e.label} ${mdS(e.date)}（${e.days < 0 ? `${-e.days}日過ぎ` : e.days === 0 ? "今日" : `あと${e.days}日`}）</small>`, "warn")]));
  S.students.map(s => [s, kentei2Soon(s)]).filter(([, k]) => k).forEach(([s, k]) => items.push([`k2:${s.token}:${k.limit}`, noticeRow("検定期限", `${nsName(s)}<small>卒業検定の期限 ${mdS(k.limit)}（${k.days < 0 ? `${-k.days}日過ぎ` : k.days === 0 ? "今日" : `あと${k.days}日`}）</small>`, "warn")]));
  S.students.map(s => [s, paceOf(s)]).filter(([, pc]) => pc).forEach(([s, pc]) => items.push([`pace:${s.token}:${pc.label}`, noticeRow("ペース", `${nsName(s)}<small>${pc.label}に間に合わない見込み${pc.eta ? `（${mdS(pc.eta)}）` : ""}</small>`, "warn")]));
  S.students.map(s => [s, planOf(s)]).filter(([, pl]) => !pl.ok).forEach(([s, pl]) => items.push([`ng:${s.token}:${pl.reason}`, noticeRow("順番のずれ", `${nsName(s)}<small>${esc(pl.reason)}</small>`, "warn")]));
  const gones = S.bookings.filter(goneDraft);
  if (gones.length) items.push([`gone:${gones.map(b => b.id).join(",")}`, noticeRow("◯の取り消し", `未確定の予約から◯が外されました ${gones.length}件`, "warn")]);
  return items;
}
function showStaffNotice() {
  if (!S.uid || !S.me) return;
  noticeAt = Date.now();
  const items = staffItems(), prev = seenKeys;
  seenKeys = new Set(items.map(x => x[0]));
  const isNew = k => prev && !prev.has(k);
  saveNotices(`staff_${S.uid}`, items.map(([key, html]) => ({ key, html })));
  if (S.view === "notice") renderNoticeTab();
  sheet(`${noticeHead()}<p class="greet"><b>${esc(S.me.name)}さん</b>　お疲れ様です！</p>
    <p style="margin:0;text-align:center"><b>お知らせ ${items.length}件</b></p>
    ${items.length ? `<ul class="notice-list">${items.map(([k, x]) => `<li>${isNew(k) ? '<b class="newtag">新着</b>' : ""}${x}</li>`).join("")}</ul>` : `<p style="color:var(--muted);text-align:center">今日のお知らせはありません。</p>`}
    <div class="list"><button class="btn primary full" data-act="close">OK</button></div>`, { notice: true });
}
// 新着（キャンセル希望が届いた、◯が外された など）があれば、開いたままでもお知らせを出す
function checkStaffNews() {
  if (!S.uid || !S.me || !seenKeys || S.loading) return;
  if (!staffItems().some(([k]) => !seenKeys.has(k))) return;
  if (busySheet()) staffPending = true; else showStaffNotice();
}
setInterval(() => { if (staffPending && !busySheet()) { staffPending = false; checkStaffNews(); } }, 2000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && S.uid && Date.now() - noticeAt > 10 * 60 * 1000 && !document.querySelector("#overlay .sheet")) showStaffNotice();
});
// 索引が無い時は「索引を作る」リンクを画面に出す（管理者がPCで押すと作られる。数分かかる）
function noteIndex(e) { const u = indexLinkOf(e); if (u) S.indexLinks.add(u); }
const indexBanner = () => S.indexLinks.size ? `<div class="banner warn"><b>索引（検索用のデータ）がまだ作られていません。</b><br>管理者の方は、下のリンクを押して「インデックスを作成」してください。作成に数分かかります。終わったら画面を読み込み直してください。${[...S.indexLinks].map((u, i) => `<br><a href="${esc(u)}" target="_blank" rel="noopener">索引を作る（${i + 1}）</a>`).join("")}</div>` : "";

/* ---------- 読み込み ---------- */
async function loadWeek() {
  S.loading = true; render();
  try {
    const sq = query(collection(db, "students"), where("instructorUid", "==", S.uid), where("active", "==", true));
    S.students = (await getDocs(sq)).docs.map(d => ({ token: d.id, ...d.data() })).sort((a, b) => String(a.studentNo || "").localeCompare(String(b.studentNo || "")));
    const yms = [...new Set(days().map(ds => ds.slice(0, 7)))];
    await watchAvail(yms);
    await loadOff(yms);
    const bq = query(collectionGroup(db, "bookings"), where("instructorUid", "==", S.uid), where("weekId", "==", wid()));
    // この週の予約。教習生が「確認しました」を押すと（ackAt）、開いたままの画面にもすぐ「確認済」を出す
    await new Promise((resolve, reject) => {
      let first = true;
      unwatch.push(onSnapshot(bq, r => {
        const docs = r.docs.map(d => ({ id: d.id, token: d.ref.parent.parent.id, ...d.data() }));
        if (first) { first = false; S.bookings = docs.filter(b => b.status !== "cancelled"); resolve(); return; }
        const m = new Map(docs.map(d => [d.id, d]));
        S.bookings.forEach(b => { const d = m.get(b.id); if (d) b.ackAt = d.ackAt || null; });
        laterRender();
      }, e => { if (first) { first = false; reject(e); } }));
    });
    // ほかの指導員から頼まれた教習（この週の分）
    try {
      const sq2 = query(collectionGroup(db, "bookings"), where("subUid", "==", S.uid), where("weekId", "==", wid()));
      S.subs = (await getDocs(sq2)).docs.map(d => ({ id: d.id, token: d.ref.parent.parent.id, ...d.data() })).filter(b => b.status !== "cancelled");
    } catch (e) { S.subs = []; noteIndex(e); }
    const w = await getDoc(doc(db, "weeks", `${S.uid}_${wid()}`));
    S.confirmed = w.exists();
    const cq = query(collectionGroup(db, "bookings"), where("instructorUid", "==", S.uid), where("cancelRequested", "==", true));
    S.cancelReqs = (await getDocs(cq)).docs.map(d => ({ id: d.id, token: d.ref.parent.parent.id, ...d.data() })).filter(b => b.status === "confirmed");
    // まだ実施チェックの済んでいない予約（週をまたいで全部）。何時限目かの計算と、実施チェックに使う
    const pq = query(collectionGroup(db, "bookings"), where("instructorUid", "==", S.uid), where("result", "==", null), where("status", "in", ["draft", "confirmed"]));
    S.pending = (await getDocs(pq)).docs.map(d => ({ id: d.id, token: d.ref.parent.parent.id, ...d.data() }));
  } catch (e) { noteIndex(e); toast(friendlyError(e)); }
  S.loading = false; render();
}

/* ---------- 空き時間のリアルタイム更新 ---------- */
// 教習生が◯を付け外しすると、開いたままの画面にもすぐ反映する（予約・キャンセル希望は「最新の情報に更新」で読み直す）
let unwatch = [], lateM = {}, renderTimer = null;
const stopWatch = () => { unwatch.forEach(u => u()); unwatch = []; };
/* ---------- 指導員の予定（教習に出られない枠に✕） ---------- */
// offs/{指導員UID}_{YYYY-MM} ＝ { uid, ym, slots: ["日-時限", …] }。教習生の画面にも✕で出し、予約は入れない
const offKey = ym => `${S.uid}_${ym}`;
async function loadOff(yms) {
  for (const ym of yms) {
    if (S.off[ym]) continue;
    const d = await getDoc(doc(db, "offs", offKey(ym)));
    S.off[ym] = new Set(d.exists() ? d.data().slots || [] : []);
  }
}
const isOff = (ds, p) => { const s = S.off[ds.slice(0, 7)]; return !!(s && s.has(slotKey(parseDate(ds).getDate(), p))); };
function saveOff(ym) {
  clearTimeout(S.offTimers[ym]);
  S.offTimers[ym] = setTimeout(async () => {
    try { await setDoc(doc(db, "offs", offKey(ym)), { uid: S.uid, ym, slots: [...S.off[ym]], updatedAt: serverTimestamp() }); }
    catch (e) { toast(friendlyError(e)); }
  }, 600);
}
// 予定の登録は週ごと（毎週 月〜水曜日のうちに、来週の出られない時間に✕を付けてから自動で割り振る。依頼者指定）。最初は来週
const offDays = () => Array.from({ length: 7 }, (_, i) => dateStr(addDays(S.offWeek, i)));
async function renderOff() {
  if (!S.me) return;
  const ds = offDays(), tds = dateStr(today());
  await loadOff([...new Set(ds.map(d => d.slice(0, 7)))]);
  const n = ds.reduce((c, d) => c + [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].filter(p => isOff(d, p)).length, 0);
  const infoH = `<div class="banner info"><b>毎週、月曜日〜水曜日のうちに、来週の予定を入れて、自動で割り振り・確定（公開）まで済ませてください。</b><br>休みの日や、ほかの予定があって<b>教習に出られない時間に✕</b>を付けます。押すとすぐに✕が付き、もう一度押すと外れます。日付の下の「全部」で、その日の全部の時限に✕を付けられます。<br><span style="font-size:12px">✕を付けた時間には予約が入りません（手で入れる時も、自動で割り振る時も）。教習生の画面には灰色の「不在」で出ます。</span></div>`;
  let h = `<div class="weeknav"><button class="btn" data-act="offWk" data-v="-7" aria-label="前の週">◀</button><b>${md(ds[0])}〜${md(ds[6])}</b><button class="btn" data-act="offWk" data-v="7" aria-label="次の週">▶</button></div>
  <div class="gridwrap"><table class="cal calt"><thead><tr><th class="pl"></th>`;
  ds.forEach(d => { const w = parseDate(d).getDay(); h += `<th scope="col" class="day ${w === 6 ? "sat" : w === 0 ? "sun" : ""}${d === tds ? " tday t1" : ""}">${parseDate(d).getDate()}<small>${d === tds ? "今日" : WD[w]}</small></th>`; });
  h += `</tr><tr class="dayall"><th class="pl"><small>全部</small></th>`;
  ds.forEach(d => { const past = d < tds, all = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].every(p => isOff(d, p)); h += `<td class="${d === tds ? "tday" : ""}"><input type="checkbox" class="daychk" ${past ? "disabled" : `data-act="offDay" data-d="${d}"`} ${all ? "checked" : ""} aria-label="${md(d)}の全部の時限に✕"></td>`; });
  h += `</tr></thead><tbody>`;
  for (let p = 1; p <= 10; p++) {
    h += `<tr><th scope="row" class="pl">${p}限<small>${P[p][0]}</small></th>`;
    ds.forEach(d => { const x = isOff(d, p), past = d < tds; h += `<td class="${d === tds ? `tday${p === 10 ? " tN" : ""}` : ""}"><button class="cell ${x ? "ng" : ""}" ${past ? "disabled" : `data-act="offCell" data-d="${d}" data-p="${p}"`} aria-pressed="${x}" aria-label="${md(d)} ${p}限${x ? " 教習に出られない" : ""}">${x ? "✕" : ""}</button></td>`; });
    h += `</tr>`;
  }
  h += `</tbody></table></div>
  <div class="legend"><span><i class="sw" style="background:var(--lv3-soft);border-color:var(--lv3)"></i>教習に出られない（✕）</span><span><i class="sw"></i>教習に出られる</span></div>`;
  const endH = `<p style="font-size:13px;margin:10px 0 6px">この週の✕：<b>${n}</b>時限</p>
  <button class="btn primary full" data-act="offToAssign">この週の予約の管理へ（自動で割り振る）</button>`;
  // PC表示：予約の管理と同じく、左にマス目、右に説明・✕の数・ボタン（依頼者指定）
  document.getElementById("off").innerHTML = `<div class="topbar"><div><h1>予定の登録</h1><small>${esc(S.me.name)} 指導員</small></div></div>
  <section class="panel"><div class="body">${isPC()
    ? `<div class="asg"><div class="asg-main">${h}</div><aside class="asg-side">${infoH}${endH}</aside></div>`
    : infoH + h + endH}</div></section>`;
}
function watchAvail(yms) {
  stopWatch();
  S.avail = {}; S.late = {}; S.sunOk = {}; lateM = {};
  return Promise.all(S.students.flatMap(s => yms.map(ym => new Promise(resolve => {
    let first = true;
    unwatch.push(onSnapshot(doc(db, "students", s.token, "months", ym), m => {
      S.avail[s.token] = S.avail[s.token] || {};
      S.avail[s.token][ym] = new Set(m.exists() ? m.data().slots || [] : []);
      (S.sunOk[s.token] = S.sunOk[s.token] || {})[ym] = !!(m.exists() && m.data().sunOk);
      lateM[s.token] = { ...lateM[s.token], [ym]: !!(m.exists() && m.data().late) };
      S.late[s.token] = Object.values(lateM[s.token]).some(Boolean);
      if (first) { first = false; resolve(); }
      else laterRender();
    }, e => { if (first) { first = false; resolve(); } toast(friendlyError(e)); }));
  }))));
}
const laterRender = () => { if (S.loading) return; clearTimeout(renderTimer); renderTimer = setTimeout(() => { render(); checkStaffNews(); }, 300); };
// 教習生からのキャンセル希望も、届いたらすぐ表示する
let unwatchCR = null;
const stopCancelWatch = () => { if (unwatchCR) unwatchCR(); unwatchCR = null; };
function watchCancelReqs() {
  stopCancelWatch();
  const cq = query(collectionGroup(db, "bookings"), where("instructorUid", "==", S.uid), where("cancelRequested", "==", true));
  unwatchCR = onSnapshot(cq, r => {
    S.cancelReqs = r.docs.map(d => ({ id: d.id, token: d.ref.parent.parent.id, ...d.data() })).filter(b => b.status === "confirmed");
    const ids = new Set(S.cancelReqs.map(b => b.id));
    S.bookings.forEach(b => { b.cancelRequested = ids.has(b.id); });
    laterRender();
  }, e => { noteIndex(e); toast(friendlyError(e)); laterRender(); });
}
// 未確定の予約のうち、あとから教習生が◯を外した枠（締切前なら外せるため）
// 教習生が、その予約を「確認しました」したか（実施・欠席のチェック前、キャンセル希望が出ていない時だけ出す）
const acked = b => b.status === "confirmed" && !!b.ackAt && !b.result && !b.cancelRequested;
const goneDraft = b => b.status === "draft" && !isFree(b.token, b.date, b.period);

/* ---------- 何時限目か（進み具合） ---------- */
const pendingOf = s => S.pending.filter(b => b.token === s.token && (b.stage ?? s.stage) === s.stage);
const planOf = (s, extra = []) => lessonPlan(s, [...pendingOf(s), ...extra]);
// 第1段階の最低時限（12）まで入っていて、みきわめをまだしていない人は、次の予約から第2段階の1時限目（2-1）として数える（依頼者指定 2026-11-20）。
// みきわめ不合格の時だけ、第1段階のまま13・14…と続ける。みきわめ合格で検定日が決まっていれば、その後も第2段階として入れる。
// 検定日（決まっていれば・予定も）が分かっている時は、第2段階はその翌日の5時限目から（kenteiBlock）
const kenteiDay1 = s => { const m = s.mikiwame1; return m && m.passed ? m.kenteiDate || null : s.kenteiPlan1 || null; };
const asStage2 = s => ({ ...s, stage: 2, priorDone: 0, doneCount: 0, kikenDone: false, hwDone: false, mikiwame2: null, kenteiPlan2: null, _v: true, _kentei: kenteiDay1(s) });
function eff(s) {
  if (!s || s._v || s.stage !== 1) return s;
  const m = s.mikiwame1;
  if (m && (!m.passed || !m.kenteiDate)) return s;   // 不合格＝第1段階のまま／合格で検定日が未確定＝検定待ち
  if (!m && lessonPlan(s, pendingOf(s)).total < lessonMin(1, s)) return s;
  return asStage2(s);
}
// 予約が数えられる段階の教習生（第1段階の人の、先に入れた第2段階の予約は第2段階として数える）
const stOf = b => { const s = ST(b.token); if (!s) return null; const st = b.stage ?? s.stage; return st === s.stage ? s : st === 2 ? asStage2(s) : { ...s, stage: st, _v: true }; };
function kenteiBlock(s, ds, p) {
  if (!s._v || s.stage !== 2) return "";
  // 第1段階の最後の教習（みきわめ）と同じ日・それより前には入れない（間に修了検定があるため）
  const last1 = S.pending.filter(b => b.token === s.token && (b.stage ?? 1) === 1).reduce((m, b) => b.date > m ? b.date : m, "");
  if (last1 && ds <= last1) return `第2段階の教習は、第1段階の最後の教習（${md(last1)}）より後の日に入れてください`;
  if (!s._kentei) return "";
  const next = dateStr(addDays(parseDate(s._kentei), 1));
  if (ds <= s._kentei) return `第2段階の教習は、検定日（${md(s._kentei)}）の後に入れてください`;
  if (ds === next && p < 5) return `検定日の翌日（${md(next)}）は、5時限目から入れられます`;
  return "";
}
// 手で入れる時の検定日の警告（2026-11-26 依頼者指定）：その教習生の今の段階の検定日（みきわめ合格済みなら mikiwame{段階}.kenteiDate、
// なければ kenteiPlan{段階}（予定）。みきわめ記録の有無は問わない）の当日以降に入れようとしたら確認を出す。確認すれば入れられる（止めない）。
// s は入れる段階の教習生（eff(s)・stOf(b)）。仮想第2段階（_v）の第2段階の教習は第1段階の検定日より後に入れるのが正常なので出さない（kenteiBlock のとおり）。
// 自動割り振り（autoAssign・gkPlace。quiet）からは呼ばない。自動では slotOrder で検定日当日以降を候補から外すだけ。evaluate／evaluatePair には入れない
const kenteiDayOf = s => { if (!s || s._v) return null; const m = s[`mikiwame${s.stage}`]; return (m && m.passed && m.kenteiDate) || s[`kenteiPlan${s.stage}`] || null; };
const kenteiWarn = (s, ds) => { const k = kenteiDayOf(s); return k && ds >= k ? `${nm(s)}は ${md(k)} が検定日です。\nその日以降（${md(ds)}）に教習を入れようとしています。\n\n入れますか？` : ""; };
const kenteiConfirm = (s, ds) => { const w = kenteiWarn(s, ds); return !w || confirm(w); };
// 予約を足した時に、危険予測の順番（ちょうど○時限目）が崩れないか。すでに崩れている時は、直すための操作を止めない
function seqCheck(s, extra) {
  if (!planOf(s).ok) return "";
  const after = planOf(s, extra);
  return after.ok ? "" : after.reason;
}
const itemOf = b => { const s = stOf(b); return s ? planOf(s).items.find(it => it.bookings.some(x => x.id === b.id)) : null; };
const noText = (s, it) => it ? `${s._v ? `第${s.stage}段階 ` : ""}${noRange(it)}時限目${it.no + it.units - 1 > lessonMin(s.stage, s) ? "（延長）" : ""}` : "";

/* ---------- 判定 ---------- */
// その時限の自分の予約（ほかの指導員に依頼した予約は除く。依頼した時限には、別の教習生を入れられる）
const bookAt = (ds, p) => S.bookings.find(b => b.date === ds && b.period === p && !b.subUid);
// ほかの指導員から頼まれた教習（その時限は自分の予約が入っているのと同じ扱い）
const subAt = (ds, p) => (S.subs || []).find(b => b.date === ds && b.period === p);
const bookingsAt = (ds, p) => S.bookings.filter(b => b.date === ds && b.period === p);
// 複数教習：第2段階11時限目（config の lessons[2].multiNo）は通常の教習だが、同じ時限に3人まで一緒に入れてもよい（multi.capacity。依頼者指定）
const MULTI = () => ({ label: "複数教習", capacity: 3, ...(CFG.multi || {}) });
const isMultiNo = (s, no) => { const M = lessonsOf(s.stage, "multiNo"); return !!M && no === M; };
// ds の p限に入れた時、その教習生の何時限目になるか
const lessonNoAt = (s, ds, p) => { const it = planOf(s, [{ id: "__new", token: s.token, date: ds, period: p, stage: s.stage }]).items.find(x => x.bookings.some(b => b.id === "__new")); return it ? it.no : 0; };
// その時限の予約が、全員その人の11時限目の通常の教習なら、その教習生の一覧（一緒に入れられる）。そうでなければ null
function multiGroup(ds, p) {
  const list = S.bookings.filter(b => b.date === ds && b.period === p && !b.subUid);
  if (!list.length) return [];
  return list.every(b => { const s = stOf(b), it = !b.lessonType && s && itemOf(b); return it && isMultiNo(s, it.no); }) ? list.map(b => b.token) : null;
}
// 何人かで一緒に受けられる教習：高速教習（3時限）は3人まで、危険予測は3人まで（config の capacity。依頼者指定）
const SHARED = ["hw3", "kiken"];
const CAP = type => type === "hw3" ? (CFG.hw3 || {}).capacity || 3 : type === "kiken" ? (CFG.kiken || {}).capacity || 3 : type === "multi" ? (CFG.multi || {}).capacity || 3 : 1;
// a限から始まる、一緒に受けられる教習（高速教習3時限・危険予測2時限）の組に入っている教習生
// （その時限がその種類の同じ組の予約だけの時）。ほかの予約が混じっていれば null
function groupAt(ds, a, type) {
  const ps = span(a, type), list = S.bookings.filter(b => b.date === ds && ps.includes(b.period) && !b.subUid);
  if (!list.length) return [];
  if (list.some(b => b.lessonType !== type)) return null;
  const toks = [...new Set(list.map(b => b.token))];
  const ok = toks.every(t => { const mine = list.filter(b => b.token === t).map(b => b.period).sort((x, y) => x - y); return sameSet(mine, ps); });
  return ok ? toks : null;
}
// キャンセル希望を、危険予測・高速教習の組ごとに1件にまとめる
const cancelReqGroups = () => S.cancelReqs.filter((b, i, a) => !b.pairId || a.findIndex(x => x.pairId === b.pairId && x.token === b.token) === i);
// 実施にしようとしている教習が、危険予測（12時限目）・高速教習（13時限目から）の順番に合っているか。合っていなければ理由を返す
function orderNg(s, it) {
  const K = lessonsOf(s.stage, "kikenNo"), H = lessonsOf(s.stage, "hwNo"), on = n => n && it.no <= n && n < it.no + it.units;
  if (it.lessonType === "kiken" && !s.kikenDone && it.no !== K) return `${KK().label}は${K}時限目の教習ですが、今は${it.no}時限目になっています（欠席などで順番がずれています）`;
  if (isHwType(it.lessonType) && !s.hwDone && it.no !== H) return `高速教習は${H}時限目からの教習ですが、今は${it.no}時限目になっています（欠席などで順番がずれています）`;
  if (!it.lessonType && !s.kikenDone && on(K)) return `${K}時限目は${KK().label}ですが、通常の教習になっています`;
  if (!it.lessonType && !s.hwDone && on(H)) return `${H}時限目は高速教習ですが、通常の教習になっています`;
  return "";
}
// 検定の結果待ち：みきわめ合格・検定日が今日まで・結果をまだ入れていない人
const KN = s => s.stage === 1 ? "修了検定" : "卒業検定";
const kenteiDue = () => S.students.filter(s => { const mk = s[`mikiwame${s.stage}`]; return mk && mk.passed && mk.kenteiDate && mk.kenteiDate <= dateStr(today()) && !mk.kenteiResult; });
// 終わった教習（実施・欠席のチェック待ち）。危険予測・高速教習は組の最後の時限まで終わってから出す（途中でチェックして組が割れないように）
const uncheckedItems = () => lessonItems(S.pending.filter(b => b.status === "confirmed")).filter(it => it.bookings.every(b => bookingEnd(b) <= new Date()));
const weekCount = tok => S.bookings.filter(b => b.token === tok).length;
const dayCount = (tok, ds) => S.bookings.filter(b => b.token === tok && b.date === ds).length;
// 今日より前の日は、空き・予約とも一切さわれない（遡って予約を入れない。依頼者指定）
const isPast = ds => ds < dateStr(today());
// バスで通っている教習生の日曜日の◯で、バス以外で来られるかをまだ確かめていないもの（自動割り振りでは入れず、手で入れる時は確認する。依頼者指定）
const sunBus = (s, ds) => s.commute === "bus" && parseDate(ds).getDay() === 0 && !((S.sunOk || {})[s.token] || {})[ds.slice(0, 7)];
const busConfirm = s => confirm(`${nm(s)}はバスで通っています。\n${CFG.busSundayAsk || ""}\n\n本人に確かめた上で入れますか？`);
const isFree = (tok, ds, p) => { const d = parseDate(ds); return !!(S.avail[tok] && S.avail[tok][ds.slice(0, 7)] && S.avail[tok][ds.slice(0, 7)].has(slotKey(d.getDate(), p))); };
const dayPeriods = (tok, ds) => S.bookings.filter(b => b.token === tok && b.date === ds).map(b => b.period);
const sameSet = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const inDarkSeason = ds => {
  const k = ds.slice(5), { from, to } = CFG.darkSeason || {};
  if (!from) return false;
  return from <= to ? (k >= from && k <= to) : (k >= from || k <= to);
};
// 割り当てできるかの判定（通常の教習1時限）
//   ok:true  … そのまま入れられる
//   ok:false … 入れられない（reason に理由）
// 連続3時限は高速教習（3時限）だけ。高速教習・危険予測・単独高速は evaluatePair で判定する
const linkedP = (x, y) => y === x + 1 && !(CFG.breakAfter || []).includes(x);   // 休みをはさまずに続いているか
// 教習期限・仮免期限（第2段階）を過ぎた日と、第1段階で教習開始日より前の日は入れない（依頼者指定）
// 第2段階は、検定の前に予約を入れておくことがあるため、仮免交付日より前でも入れられる
function dateBlock(s, ds) {
  if (s.deadline && ds > s.deadline) return `教習期限（${md(s.deadline)}）を過ぎています`;
  if (s.stage === 2 && s.karimenExpiry && ds > s.karimenExpiry) return `仮免期限（${md(s.karimenExpiry)}）を過ぎています`;
  if (s.stage === 1 && s.startDate && ds < s.startDate) return `教習開始日（${md(s.startDate)}）より前です`;
  return "";
}
// viaSub：ほかの指導員に依頼して入れる時（自動割り振り）。自分の✕・予約は見ない（相手が空いているかは呼ぶ側で見る）
function evaluate(s, ds, p, viaSub) {
  s = eff(s);
  if (isPast(ds)) return { ok: false, reason: "過ぎた日には予約を入れられません" };
  { const r = dateBlock(s, ds) || kenteiBlock(s, ds, p); if (r) return { ok: false, reason: r }; }
  if (!viaSub && isOff(ds, p)) return { ok: false, reason: "指導員の予定（✕）が入っている枠です" };
  if (!viaSub && subAt(ds, p)) return { ok: false, reason: "ほかの指導員から頼まれた教習が入っている時間です" };
  if (!isFree(s.token, ds, p)) return { ok: false, reason: "空いていない枠です" };
  let join = 0;
  if (!viaSub && bookAt(ds, p)) {
    // 11時限目どうしなら、3人まで一緒に入れる（複数教習）
    const g = multiGroup(ds, p);
    if (!g || !isMultiNo(s, lessonNoAt(s, ds, p))) return { ok: false, reason: "この枠はすでに予約が入っています" };
    if (g.includes(s.token)) return { ok: false, reason: "この時限にはすでに入っています" };
    if (g.length >= MULTI().capacity) return { ok: false, reason: `この時限の${MULTI().label}は満員です（${MULTI().capacity}人まで）` };
    join = g.length;
  }
  if (viaSub && S.bookings.some(b => b.token === s.token && b.date === ds && b.period === p)) return { ok: false, reason: "この時限はすでに予約が入っています" };
  if (dayCount(s.token, ds) >= dayMax(s)) return { ok: false, reason: `この日は上限の${dayMax(s)}時限まで入っています` };
  if ((CFG.noTripleStages || []).includes(s.stage)) {
    const ps = [...dayPeriods(s.token, ds), p].sort((a, b) => a - b);
    for (let i = 0; i + 2 < ps.length; i++) {
      const tri = ps.slice(i, i + 3);
      if (tripleOk(s, ds, tri, [{ period: p, type: "" }])) continue;
      if (linkedP(tri[0], tri[1]) && linkedP(tri[1], tri[2]))
        return { ok: false, reason: `${S.bookings.some(b => b.token === s.token && b.date === ds && b.pairId && tri.includes(b.period)) ? "ほかの予約と合わせて" : ""}連続3時限（${tri.join("・")}限）になるため入れられません` };
    }
  }
  const sq = seqCheck(s, [{ token: s.token, date: ds, period: p }]);
  if (sq) return { ok: false, reason: sq };
  const sb = sunBus(s, ds) || undefined;
  return join ? { ok: true, join, sunBus: sb } : { ok: true, sunBus: sb };
}
// 連続3時限の例外（config の tripleCombos）：例 第2段階の5限に11時限目（通常）、6・7限に危険予測（12時限目）。
// tri＝並んだ3つの時限、add＝これから入れる予約 [{ period, type }]
function tripleOk(s, ds, tri, add = []) {
  return (CFG.tripleCombos || []).some(c => {
    if ((c.stage && c.stage !== s.stage) || !sameSet(tri, [c.normal, c.kiken, c.kiken + 1])) return false;
    const at = q => add.find(x => x.period === q) || S.bookings.find(b => b.token === s.token && b.date === ds && b.period === q && !b.subUid);
    const ty = x => x && (x.lessonType || x.type || "");
    const n = at(c.normal), k1 = at(c.kiken), k2 = at(c.kiken + 1);
    if (!n || ty(n) || ty(k1) !== "kiken" || ty(k2) !== "kiken") return false;
    return (n.id ? (itemOf(n) || {}).no : lessonNoAt(s, ds, c.normal)) === c.no;
  });
}
const canBook = (s, ds, p) => evaluate(s, ds, p).ok !== false;

/* ---------- 続けて入れる教習（危険予測・単独高速・高速教習） ---------- */
// type："kiken"＝危険予測（2時限で1時限と数える）、"hwSolo"＝単独高速（高速教習2時限）、"hw3"＝高速教習（3時限）
const KK = () => CFG.kiken || { label: "危険予測", noPairAfter: [] };
const hasSpecial = s => (CFG.specialStages || [2]).includes(s.stage);                 // 高速教習・危険予測・単独高速がある段階か
const PT = type => type === "hwSolo" ? (CFG.hwSolo || { label: "単独高速", noPairAfter: [3] }) : type === "hw3" ? (CFG.hw3 || { label: "高速教習" }) : KK();
const SHORT = { kiken: "危険", hwSolo: "単独", hw3: "高速" };   // マス目の小さい表示用
const LEN = type => type === "hw3" ? 3 : 2;
const span = (a, type) => Array.from({ length: LEN(type) }, (_, i) => a + i);
const spanText = (a, type) => span(a, type).join("・");
// 種類を選ぶボタンの文字
const TYPE_BTN = { kiken: () => `${KK().label}（2時限）`, hwSolo: () => "高速 2時限", hw3: () => "高速 3時限" };
// a限から続けて入れられる組か（休憩をまたぐ組や、決まった組み合わせ以外は不可）
const pairOk = (a, type = "kiken") => type === "hw3"
  ? (CFG.highwaySets || []).some(set => sameSet(set, span(a, type)))
  : a >= 1 && a + 1 <= 10 && !PT(type).noPairAfter.includes(a);
const pairsWith = (p, type = "kiken") => [p - 2, p - 1, p].filter(a => a >= 1 && a <= p && p < a + LEN(type) && pairOk(a, type));   // p限を含む組の開始時限
// その教習生が、いま危険予測・高速教習の番か（番の時だけ、その種類を選べる）
const specialTypes = s => {
  s = eff(s);
  if (!hasSpecial(s)) return [];
  const n = nextSpecial(s, pendingOf(s));
  return n === "kiken" ? ["kiken"] : n === "hw" ? ["hwSolo", "hw3"] : [];
};
// 危険予測→単独高速の決まった組（例：危険予測4・5限→単独高速6・7限）になっているか
function isCombo(list) {
  if (list.length !== 4) return false;
  const at = (type, a) => list.some(x => x.type === type && x.period === a) && list.some(x => x.type === type && x.period === a + 1);
  return (CFG.pairCombos || []).some(c => at("kiken", c.kiken) && at("hwSolo", c.hwSolo));
}
//   ok:true（dark:true は日没が早い期間の警告付き）／ok:false（reason に理由）
function evaluatePair(s, ds, a, type = "kiken") {
  s = eff(s);
  const L = PT(type).label, ps = span(a, type);
  if (isPast(ds)) return { ok: false, reason: "過ぎた日には予約を入れられません" };
  { const r = dateBlock(s, ds) || kenteiBlock(s, ds, a); if (r) return { ok: false, reason: r }; }
  if (!hasSpecial(s)) return { ok: false, reason: `第${s.stage}段階には${L}はありません` };
  if (!pairOk(a, type)) return { ok: false, reason: type === "hw3"
    ? `${spanText(a, type)}限の${L}は入れられません（${(CFG.highwaySets || []).map(x => x.join("・")).join(" / ")} 限のみ）`
    : `${spanText(a, type)}限は休憩をはさむため、${L}は入れられません` };
  // 高速教習（3時限）は、同じ時限の組に3人まで一緒に入れる
  const grp = SHARED.includes(type) ? groupAt(ds, a, type) : null;
  const joining = !!(grp && grp.length);
  if (joining && grp.includes(s.token)) return { ok: false, reason: `この${L}にはすでに入っています` };
  if (joining && grp.length >= CAP(type)) return { ok: false, reason: `この${L}は満員です（${CAP(type)}人まで）` };
  for (const q of ps) {
    if (isOff(ds, q)) return { ok: false, reason: `${q}限は指導員の予定（✕）が入っています` };
    if (subAt(ds, q)) return { ok: false, reason: `${q}限はほかの指導員から頼まれた教習が入っています` };
    if (!isFree(s.token, ds, q)) return { ok: false, reason: `${q}限が空いていません` };
    if (!joining && bookAt(ds, q)) return { ok: false, reason: `${q}限はすでに予約が入っています${SHARED.includes(type) ? `（${L}は、同じ時限の組にだけ一緒に入れます）` : ""}` };
  }
  if (type === "kiken" && (s.kikenDone || pendingOf(s).some(b => b.lessonType === "kiken")))
    return { ok: false, reason: s.kikenDone ? `${L}は受講済みです` : `${L}はすでに予約が入っています` };
  if (type !== "kiken" && (s.hwDone || pendingOf(s).some(b => isHwType(b.lessonType))))
    return { ok: false, reason: s.hwDone ? "高速教習は受講済みです" : "高速教習はすでに予約が入っています" };
  const mine = S.bookings.filter(b => b.token === s.token && b.date === ds);
  const list = [...mine.map(b => ({ period: b.period, type: b.lessonType || "", g: b.pairId || b.id })), ...ps.map(q => ({ period: q, type, g: "new" }))];
  const combo = isCombo(list);
  if (!combo) {
    // 危険予測と高速教習は、決まった組（危険予測4・5限→単独高速6・7限）のほかは同じ日に入れない
    const other = mine.find(b => type === "kiken" ? isHwType(b.lessonType) || b.highway : b.lessonType === "kiken");
    if (other) return { ok: false, reason: `同じ日に${type === "kiken" ? "高速教習" : KK().label}が入っています（同じ日に入れられるのは ${KK().label}4・5限→${PT("hwSolo").label}6・7限 の組だけです）` };
    if (list.length > dayMax(s)) return { ok: false, reason: `1日の上限（${dayMax(s)}時限）を超えます` };
    if ((CFG.noTripleStages || []).includes(s.stage)) {
      const sorted = list.slice().sort((x, y) => x.period - y.period);
      for (let i = 0; i + 2 < sorted.length; i++) {
        const w = sorted.slice(i, i + 3);
        if (!(linkedP(w[0].period, w[1].period) && linkedP(w[1].period, w[2].period))) continue;
        if (type === "hw3" && w.every(x => x.g === "new")) continue;   // 高速教習（3時限）そのものは連続3時限でよい
        if (tripleOk(s, ds, w.map(x => x.period), ps.map(q => ({ period: q, type })))) continue;
        return { ok: false, reason: `ほかの予約と合わせて連続${type === "hw3" ? "4" : "3"}時限（${w.map(x => x.period).join("・")}限）になります` };
      }
    }
  }
  const sq = seqCheck(s, ps.map(q => ({ token: s.token, date: ds, period: q, lessonType: type, pairId: "new" })));
  if (sq) return { ok: false, reason: sq };
  const dk = CFG.darkSeason || {}, dark0 = inDarkSeason(ds);
  if (type === "hwSolo" && dark0 && (dk.hwSoloNo || []).some(set => sameSet(set, ps)))
    return { ok: false, reason: `日没が早い期間は${spanText(a, type)}限の${L}は入れられません` };
  const dark = dark0 && (type === "hwSolo" ? (dk.hwSoloSets || []) : type === "hw3" ? (dk.sets || []) : []).some(set => sameSet(set, ps));
  return { ok: true, dark, combo, join: joining ? grp.length : 0, sunBus: sunBus(s, ds) || undefined };
}
const typeName = b => b.lessonType ? PT(b.lessonType).label : b.highway ? "高速教習" : "";
const blabel = b => label(b.date, b.period) + (typeName(b) ? `（${typeName(b)}）` : "");
const freeCount = s => { let n = 0; days().forEach(ds => { for (let p = 1; p <= 10; p++) if (isFree(s.token, ds, p)) n++; }); return n; };
const candidates = (ds, p) => S.students.filter(s => isFree(s.token, ds, p)).sort((a, b) => weekCount(a.token) - weekCount(b.token) || String(a.deadline || "9").localeCompare(String(b.deadline || "9")));
const daysLeft = s => s.deadline ? Math.round((parseDate(s.deadline) - today()) / 86400000) : null;
const unacked = s => s.lastNotifiedAt && (!s.ackAt || s.lastNotifiedAt.toMillis() > s.ackAt.toMillis());
const info = s => {
  const dl = daysLeft(s), pl = planOf(s), min = lessonMin(s.stage, s);
  return `第${s.stage}段階・実施${doneOf(s)}/${min}時限${pl.items.length ? `・予定${pl.total - doneOf(s)}` : ""}${min && pl.total > min ? "・延長あり" : ""}・今週${weekCount(s.token)}時限${dl !== null ? `・期限まであと${dl}日` : ""}`;
};

/* ---------- 今週の割り振り（教習生ごとの時限数） ---------- */
// 進み具合に差がつかないよう、この週に何時限入っているかを並べる（少ない順）。平均より1時限以上少ない人は注意、0は赤
function balanceHtml() {
  if (!S.students.length) return "";
  const rows = S.students.map(s => ({ s, n: weekCount(s.token), d: S.bookings.filter(b => b.token === s.token && b.status === "draft").length, free: freeCount(s) }))
    .sort((a, b) => a.n - b.n || String(a.s.deadline || "9").localeCompare(String(b.s.deadline || "9")));
  const avg = rows.reduce((t, r) => t + r.n, 0) / rows.length, min = rows[0].n, max = rows[rows.length - 1].n;
  const low = rows.filter(r => r.n <= avg - 1).length, top = Math.max(1, max);
  const lv = r => r.n === 0 ? "zero" : r.n <= avg - 1 ? "low" : "ok";
  let h = `<details class="bal" ${S.balOpen ? "open" : ""}><summary><b>今週の割り振り</b>　平均 ${avg.toFixed(1)}時限・最少 ${min}・最多 ${max}${max - min >= 2 ? `<span class="tag late">差が${max - min}時限あります</span>` : ""}${low ? `<span class="tag wait">少ない人 ${low}人</span>` : ""}</summary>
    <div class="balnote">この週に入っている時限数です（未確定を含みます）。少ない人から順に並んでいます。押すと、その人を選んで割り当てられます。</div><div class="ballist">`;
  rows.forEach(r => {
    h += `<button class="balrow ${lv(r)}" data-act="balPick" data-s="${r.s.token}"><span class="nm">${esc(nm(r.s))}</span><span class="bar"><i style="width:${Math.round(r.n / top * 100)}%"></i></span><span class="n"><b>${r.n}</b>時限${r.d ? `<small>（未確定${r.d}）</small>` : ""}</span><span class="fr">${r.free ? `◯${r.free}枠` : "◯なし"}</span></button>`;
  });
  return h + `</div></details>`;
}

// 予定表の右側（スマホはマス目の下）に、教習生ごとのこの週の回数を一覧で出す（「山田さん（0012）　3回」と横棒。依頼者指定）。
// 少ない人から順。1回も入っていない人は赤く点滅させる（自動割り振りで入れられなかった人が一目で分かるように。依頼者指定 2026-11-09）。
// みきわめに合格して検定を待っている人は入れないので「検定待ち」（点滅しない）。押すとその人を選んで割り当てられる
function countListHtml() {
  if (!S.students.length) return "";
  const gkw = new Set(gkNow().map(x => x.token));   // 学科の確認待ちで枠を取ってある人（確認すれば入る）
  const rows = S.students.map(s => ({ s, n: weekCount(s.token), wait: !!(s[`mikiwame${s.stage}`] || {}).passed, gk: gkw.has(s.token), free: freeCount(s) }))
    .sort((a, b) => (a.wait - b.wait) || a.n - b.n || String(a.s.studentNo || "").localeCompare(String(b.s.studentNo || "")));
  const zero = rows.filter(r => !r.n && !r.wait && !r.gk).length, top = Math.max(1, ...rows.map(r => r.n));
  return `<div class="cnt"><div class="cnt-h">今週の回数<small>（${rows.length}人・未確定を含む）</small></div>
    ${zero ? `<div class="cnt-alert">1回も入っていない人：<b>${zero}人</b></div>` : `<div class="cnt-ok">全員1回以上入っています</div>`}${rows.map(r => {
    const z = !r.n && !r.wait && !r.gk;
    return `<button class="cnt-r${z ? " zero blink" : ""}${r.wait ? " wait" : ""}${S.pick === r.s.token ? " on" : ""}" data-act="balPick" data-s="${r.s.token}"><span class="nm">${esc(nm(r.s))}${z ? `<small>${r.free ? "入れる枠なし" : "◯（空き時間）なし"}</small>` : ""}</span><span class="cb"><i style="width:${Math.round(r.n / top * 100)}%"></i></span><b>${r.wait ? "検定待ち" : `${r.n}回`}</b>${r.gk ? `<small class="cnt-gk">学科の確認待ち</small>` : ""}</button>`;
  }).join("")}</div>`;
}

/* ---------- パズルのように手で組み立てる（ドラッグ。2026-11-20 依頼者指定） ---------- */
// 予定表の真下に、担当の教習生（番号・名前・この週の回数）を並べる。長押しすると、その人を入れられる枠が緑の枠で光り、
// そのまま指を動かして光っている枠で離すと入る。入れた予約（1人だけの枠）も長押しで別の枠へ動かせる
function trayHtml() {
  if (!S.students.length) return "";
  // 予定表の右横に縦に並べる（できるだけ多くの人が入るよう1人1行・小さめ。2026-11-20 依頼者指定）
  const list = S.students.slice().sort((a, b) => String(a.studentNo || "").localeCompare(String(b.studentNo || "")));
  // 人数が多い時（15人以上）は2列にして小さく詰める（40人でも予定表の横にほぼ入るように。2026-11-21 依頼者指定）。番号順に左の列の上から下へ
  const dense = list.length > 14, rows = Math.ceil(list.length / 2);
  // 行の高さは max-content（中身の高さ）に固定する。auto だと列の高さ（予定表と同じ）に収めようとして行が中身より縮み、
  // 番号・名前・回数が重なって読めなくなった（2026-12-15 依頼者報告）。入りきらない分は .tray-l の中でスクロール
  return `<div class="tray${dense ? " dense" : ""}" aria-label="担当の教習生（タップで入れる枠・長押しで詳細）"><div class="tray-h">教習生 ${list.length}人<small>タップ：枠／長押し：詳細</small></div>
    <div class="tray-l"${dense ? ` style="grid-template-rows:repeat(${rows},max-content)"` : ""}>${list.map(s => { const n = weekCount(s.token); return `<button class="chip${n ? "" : " zero"}${S.pick === s.token ? " on" : ""}" data-drag="${s.token}" data-act="balPick" data-s="${s.token}" aria-label="${esc(nm(s))} この週${n}回（長押しでドラッグ）"><span class="no">${esc(String(s.studentNo || "").slice(-4))}</span><span class="nm">${esc(s.name)}</span><span class="n">${n}</span></button>`; }).join("")}</div></div>`;
}
// 予約（危険予測・高速教習は組ごと）をいったん外して、別の枠に置けるか
function moveEval(ids, d, a) {
  const g = S.bookings.filter(b => ids.includes(b.id)); if (!g.length) return { ok: false };
  const s = stOf(g[0]), type = g[0].lessonType || "", set = new Set(ids), kb = S.bookings, kp = S.pending;
  S.bookings = kb.filter(b => !set.has(b.id)); S.pending = kp.filter(b => !set.has(b.id));
  try { return type ? evaluatePair(s, d, a, type) : evaluate(s, d, a); } finally { S.bookings = kb; S.pending = kp; }
}
function dragTargets(src) {
  const ok = new Map();
  document.querySelectorAll("td[data-cell]").forEach(td => {
    const [d, ps] = td.dataset.cell.split("|"), p = +ps;
    if (isPast(d)) return;
    if (src.tok) {
      const s = ST(src.tok); if (!s) return;
      const types = specialTypes(s);
      if (types.includes("kiken")) { const ev = evaluatePair(s, d, p, "kiken"); if (ev.ok) ok.set(td, { ty: "kiken" }); }
      else if (types.length) { const ty = ["hw3", "hwSolo"].find(t => evaluatePair(s, d, p, t).ok); if (ty) ok.set(td, { ty }); }
      else if (evaluate(s, d, p).ok !== false) ok.set(td, { ty: "" });
    } else if (!(d === src.date && p === src.start)) {
      const ev = moveEval(src.ids, d, p); if (ev.ok !== false && !ev.dark) ok.set(td, {});
    }
  });
  return ok;
}
// 教習生を短くタップした時：その人が入れる枠を青く光らせたままにする（タップで入る）
function paintPick() {
  if (!S.pick || !ST(S.pick) || S.view !== "assign") return;
  dragTargets({ tok: S.pick }).forEach((v, td) => { td.classList.add("dropok"); td.dataset.pickok = v.ty || "-"; });
}
document.addEventListener("click", e => {
  const td = S.pick && !DR.swallow && e.target.closest && e.target.closest("td[data-pickok]");
  if (!td) return;
  e.stopPropagation(); e.preventDefault();
  const [d, ps] = td.dataset.cell.split("|"), ty = td.dataset.pickok === "-" ? "" : td.dataset.pickok, tok = S.pick;
  (ty ? assignPair(tok, d, +ps, ty) : assign(tok, d, +ps)).catch(err => toast(friendlyError(err)));
}, true);
// 予定表に入れた予約（1人だけの枠）は、長押しして別の枠へドラッグで動かせる（組は組ごと。2026-11-21 依頼者指定）
const DR = { timer: null, active: false, pend: false, swallow: false, src: null, x: 0, y: 0, ok: new Map(), ghost: null, hover: null, scroll: null };
function dragBegin() {
  const src = DR.src;
  document.querySelectorAll("td.dropok").forEach(td => td.classList.remove("dropok"));   // タップで出していた青い枠はいったん消す
  if (src.id) {
    const b = S.bookings.find(x => x.id === src.id);
    if (!b || b.result || b.subUid || isPast(b.date) || bookingsAt(b.date, b.period).length > 1) return dragEnd();
    const g = b.pairId ? S.bookings.filter(x => x.token === b.token && x.pairId === b.pairId) : [b];
    Object.assign(src, { ids: g.map(x => x.id), date: b.date, start: Math.min(...g.map(x => x.period)), tokOf: b.token });
  }
  DR.ok = dragTargets(src);
  DR.active = true;
  const s = ST(src.tok || src.tokOf);
  DR.ghost = document.createElement("div"); DR.ghost.className = "dragghost";
  DR.ghost.textContent = s ? `${s.studentNo ? s.studentNo + " " : ""}${s.name}` : "";
  document.body.appendChild(DR.ghost); document.body.classList.add("dragging");
  DR.ok.forEach((v, td) => td.classList.add("dropok"));
  src.el.classList.add("dragsrc");
  if (!DR.ok.size) toast("この週に入れられる枠がありません");
  try { navigator.vibrate && navigator.vibrate(15); } catch (e) { }
  dragMove(DR.x, DR.y);
}
function dragMove(x, y) {
  DR.x = x; DR.y = y;
  if (!DR.active) return;
  DR.ghost.style.transform = `translate(${x - 40}px, ${y - 46}px)`;
  const el = document.elementFromPoint(x, y), td = el && el.closest && el.closest("td[data-cell]");
  if (DR.hover && DR.hover !== td) DR.hover.classList.remove("drophover");
  DR.hover = td && DR.ok.has(td) ? td : null;
  if (DR.hover) DR.hover.classList.add("drophover");
  // 端に来たら、予定表（横）と画面（縦）を動かす
  const gw = document.querySelector(".gridwrap"), r = gw && gw.getBoundingClientRect(), E = 36;
  const dx = r && y > r.top && y < r.bottom ? (x < r.left + E ? -12 : x > r.right - E ? 12 : 0) : 0, dy = y < E + 40 ? -12 : y > innerHeight - E - 60 ? 12 : 0;
  clearInterval(DR.scroll);
  if (dx || dy) DR.scroll = setInterval(() => { if (dx && gw) gw.scrollLeft += dx; if (dy) scrollBy(0, dy); dragMove(DR.x, DR.y); }, 30);
}
function dragEnd() {
  clearTimeout(DR.timer); clearInterval(DR.scroll);
  const was = DR.active, src = DR.src, hit = DR.hover && DR.ok.get(DR.hover), cell = DR.hover && DR.hover.dataset.cell;
  DR.ok.forEach((v, td) => td.classList.remove("dropok", "drophover"));
  if (DR.ghost) DR.ghost.remove();
  if (src && src.el) src.el.classList.remove("dragsrc");
  document.body.classList.remove("dragging");
  Object.assign(DR, { active: false, src: null, ghost: null, hover: null, ok: new Map() });
  if (!was) return;
  DR.swallow = true; setTimeout(() => { DR.swallow = false; }, 450);
  const pend = DR.pend; DR.pend = false;
  if (!hit) { if (pend) render(); return; }
  const [d, ps] = cell.split("|"), p = +ps;
  moveBooking(src.ids, d, p).catch(e => toast(friendlyError(e)));
}
// 予約を別の枠へ動かす（組は組ごと）。確定済みなら教習生に「予約が変更されました」を通知し、確認はやり直してもらう
async function moveBooking(ids, d, a) {
  const g = S.bookings.filter(b => ids.includes(b.id)); if (!g.length) return;
  const ev = moveEval(ids, d, a); if (ev.ok === false) return toast(ev.reason);
  if (!kenteiConfirm(stOf(g[0]), d)) return render();   // ドラッグで検定日当日以降へ動かす時も確認（手の操作だけ。組は1回）
  const tok = g[0].token, min = Math.min(...g.map(b => b.period)), before = `${md(g[0].date)} ${g.length > 1 ? spanText(min, g[0].lessonType) : min}限`;
  for (const b of g) {
    const np = a + (b.period - min);
    await updateDoc(doc(db, "students", tok, "bookings", b.id), { date: d, period: np, weekId: wid(), ackAt: null, updatedAt: serverTimestamp() });
    [b, S.pending.find(x => x.id === b.id)].forEach(x => { if (x) Object.assign(x, { date: d, period: np, weekId: wid(), ackAt: null }); });
  }
  const after = `${md(d)} ${g.length > 1 ? spanText(a, g[0].lessonType) : a}限`;
  if (g[0].status === "confirmed") { await notifyStudent(tok, "changed", "予約が変更されました", `${before} → ${after}${typeName(g[0]) ? `（${typeName(g[0])}）` : ""}`); toast(`${nm(ST(tok))}に変更を通知しました`); }
  else toast(`${nm(ST(tok))}を ${after} に動かしました`);
  render();
}
document.addEventListener("pointerdown", e => {
  if (S.view !== "assign" || (e.pointerType === "mouse" && e.button !== 0)) return;
  // 名前（右の列）からはドラッグしない。予定表に入れた予約だけ長押しで動かせる（2026-11-21 依頼者指定）
  const bk = e.target.closest && e.target.closest('button.wc[data-act="booked"]');
  if (!bk) return;
  DR.src = { id: bk.dataset.id, el: bk };
  DR.x = e.clientX; DR.y = e.clientY; DR.sx = e.clientX; DR.sy = e.clientY;
  clearTimeout(DR.timer); DR.timer = setTimeout(dragBegin, e.pointerType === "mouse" ? 250 : 380);
});
document.addEventListener("pointermove", e => {
  if (!DR.src) return;
  if (!DR.active) { if (Math.hypot(e.clientX - DR.sx, e.clientY - DR.sy) > 8) { clearTimeout(DR.timer); DR.src = null; } return; }
  dragMove(e.clientX, e.clientY);
});
document.addEventListener("touchmove", e => { if (DR.active) { e.preventDefault(); const t = e.touches[0]; if (t) dragMove(t.clientX, t.clientY); } }, { passive: false });
document.addEventListener("pointerup", () => { if (DR.src || DR.active) dragEnd(); });
document.addEventListener("pointercancel", () => { if (!DR.active) { clearTimeout(DR.timer); DR.src = null; } });
document.addEventListener("touchend", () => { if (DR.active) dragEnd(); });
document.addEventListener("contextmenu", e => { if (DR.src || DR.active) e.preventDefault(); });
// ドラッグの後のタップ（クリック）は無視する
document.addEventListener("click", e => { if (DR.swallow) { e.stopPropagation(); e.preventDefault(); DR.swallow = false; } }, true);

// 教習生を長押しすると、その教習生の詳細を出す（検定・期限などが分かるように。ドラッグはやめた。2026-11-21 依頼者指定）
const LP = { timer: null, sx: 0, sy: 0, swallow: false };
document.addEventListener("pointerdown", e => {
  if (S.view !== "assign" || (e.pointerType === "mouse" && e.button !== 0)) return;
  const chip = e.target.closest && e.target.closest(".tray [data-drag]");
  if (!chip) return;
  LP.sx = e.clientX; LP.sy = e.clientY; clearTimeout(LP.timer);
  LP.timer = setTimeout(() => { LP.timer = null; LP.swallow = true; setTimeout(() => { LP.swallow = false; }, 700); try { navigator.vibrate && navigator.vibrate(15); } catch (er) { } studentInfo(chip.dataset.drag); }, 500);
});
document.addEventListener("pointermove", e => { if (LP.timer && Math.hypot(e.clientX - LP.sx, e.clientY - LP.sy) > 8) { clearTimeout(LP.timer); LP.timer = null; } });
// 指を離したら取りやめ（pointercancel は長押しの途中で端末が出すことがあるので見ない。スクロールは動いた距離で判定）
["pointerup", "touchend"].forEach(t => document.addEventListener(t, () => { clearTimeout(LP.timer); LP.timer = null; }));
document.addEventListener("touchmove", e => { const t = e.touches[0]; if (LP.timer && t && Math.hypot(t.clientX - LP.sx, t.clientY - LP.sy) > 8) { clearTimeout(LP.timer); LP.timer = null; } }, { passive: true });
document.addEventListener("contextmenu", e => { if (e.target.closest && e.target.closest(".tray [data-drag]")) e.preventDefault(); });
// 長押しの後のタップ（クリック）は無視する（詳細を出した直後に空き時間の表示が切り替わらないように）
// （指を離した時のクリックは、開いた詳細の外側に当たって閉じてしまうので、どこに当たっても1回だけ無視する）
document.addEventListener("click", e => { if (LP.swallow) { e.stopPropagation(); e.preventDefault(); LP.swallow = false; } }, true);
// 教習生の詳細（進み具合・検定日・期限・ペース・今週の回数など）
function studentInfo(tok) {
  const s = ST(tok); if (!s) return;
  const e = eff(s), pl = planOf(s), min = lessonMin(s.stage, s), mk = s[`mikiwame${s.stage}`];
  const nx = S.pending.filter(b => b.token === tok && b.status === "confirmed" && b.date >= dateStr(today())).sort((a, b) => a.date.localeCompare(b.date) || a.period - b.period)[0];
  const kd = mk && mk.passed ? (mk.kenteiDate ? md(mk.kenteiDate) : "未確定") : s[`kenteiPlan${s.stage}`] ? `${md(s[`kenteiPlan${s.stage}`])}（予定）` : "";
  const red = t => `<span style="color:var(--lv3);font-weight:700">${t}</span>`;
  const rows = [
    ["段階", `第${s.stage}段階・実施 ${doneOf(s)}/${min}時限${pl.items.length ? `・予約 ${pl.total - doneOf(s)}時限` : ""}${min && pl.total > min ? "（延長あり）" : ""}${e !== s ? `<br><small>12時限目の後は第2段階として入ります</small>` : ""}`],
    ["次の教習", nx ? `${md(nx.date)} ${nx.period}限` : "未定"],
    ["みきわめ", !mk ? "まだ" : mk.passed ? `合格（${md(mk.date)}）${mk.gakkaDone ? "" : "・学科及び効果測定がまだ"}` : red("不合格")],
    ["検定日", kd || "未定"],
    ...expiriesOf(s).map(x => ["期限", red(esc(expiryText(x)))]),
    ...(kentei2Soon(s) ? [["検定期限", red(`${md(kentei2Soon(s).limit)}（あと${kentei2Soon(s).days}日）`)]] : []),
    ...(s.deadline && !expiriesOf(s).some(x => x.key === "deadline") ? [["教習期限", md(s.deadline)]] : []),
    ...(s.stage === 2 && s.karimenExpiry && !expiriesOf(s).some(x => x.key === "karimenExpiry") ? [["仮免期限", md(s.karimenExpiry)]] : []),
    ...(paceOf(s) ? [["ペース", red(esc(paceText(paceOf(s))))]] : []),
    ...(pl.ok ? [] : [["順番", red(esc(pl.reason))]]),
    ["今週", `${weekCount(tok)}回・この週の空き ${freeCount(s)}枠`],
    ...(s.commute ? [["通学", esc((CFG.commuteTypes || {})[s.commute] || s.commute)]] : []),
    ...(S.late[tok] ? [["空き時間", red("締切後に変更あり")]] : [])
  ];
  sheet(`<h3>${esc(nm(s))}</h3>${s.nameKana ? `<p style="margin:-6px 0 8px;font-size:12px;color:var(--muted)">${esc(s.nameKana)}</p>` : ""}
    <table class="sinfo">${rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join("")}</table>
    <div class="list" style="margin-top:12px"><button class="btn full" data-act="close">閉じる</button></div>`, { up: true });
}

/* ---------- 画面 ---------- */
function render() {
  if (!S.uid) return;
  if (DR.active) { DR.pend = true; return; }   // ドラッグ中は描き直さない（終わってから描く）
  const ds = days(); const wEnd = ds[ds.length - 1];
  let h = `<div class="topbar"><div><h1>予約の管理</h1><small>${esc(S.me ? S.me.name : "")} 指導員・担当 ${S.students.length}人</small></div>
    <span><button class="refbtn" data-act="reload" aria-label="最新の情報に更新"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M19 12a7 7 0 1 1-2.05-4.95" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/><path d="M20.5 3.5v6h-6z" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>更新</button></span></div>`;
  // 週の切り替えは、マス目のすぐ上に出す（依頼者指定）
  const weekNav = `<div class="weeknav"><button class="btn" data-act="wk" data-v="-7" aria-label="前の週">◀</button><b>${md(ds[0])}〜${md(wEnd)}</b><button class="btn" data-act="wk" data-v="7" aria-label="次の週">▶</button></div>`;
  if (S.loading) { root.innerHTML = h + weekNav + `<div class="loading">読み込み中…</div>`; return; }
  const top = h + `<section class="panel"><div class="phead"><div><h2>割り当て</h2><small>マス目をタップして教習生を入れます</small></div>
    ${S.confirmed ? '<span class="tag ok">確定済み</span>' : '<span class="tag draft">未確定</span>'}</div><div class="body">`;
  h = indexBanner();
  const unchecked = uncheckedItems();
  if (unchecked.length) {
    h += `<div class="banner warn"><b>終わった教習のチェックが${unchecked.length}件あります</b><br><span style="font-size:12px">教習生が来たら「実施」、来なかったら「欠席」を押してください（欠席は教習生に通知されます）。</span>`;
    unchecked.forEach(it => {
      const s = ST(it.bookings[0].token), ids = it.bookings.map(b => b.id).join(",");
      const pit = s && planOf(s).items.find(x => x.bookings.some(b => b.id === it.bookings[0].id));
      const tn = (it.lessonType ? `（${PT(it.lessonType).label}）` : it.highway ? "（高速）" : "") + (s && pit && isMikiwame(s, pit) ? "（みきわめ）" : "");
      h += `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:8px"><span>${esc(nm(s))}<br>${md(it.date)} ${it.bookings.map(b => b.period).join("・")}限${tn}</span><span style="display:flex;gap:6px"><button class="btn" data-act="markAbsent" data-ids="${ids}">欠席</button><button class="btn accent" data-act="markDone" data-ids="${ids}">実施</button></span></div>`;
    });
    h += `</div>`;
  }
  const kt = S.students.filter(s => kenteiOn(s));
  const kdue = kenteiDue();
  if (kdue.length) h += `<div class="banner warn"><b>検定の結果を入れてください</b>${kdue.map(s => `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:8px"><span>${esc(nm(s))}<br>${md(s[`mikiwame${s.stage}`].kenteiDate)} ${KN(s)}</span><span style="display:flex;gap:6px"><button class="btn" data-act="kenteiFail" data-s="${s.token}">不合格</button><button class="btn accent" data-act="kenteiPass" data-s="${s.token}">合格</button></span></div>`).join("")}</div>`;
  if (kt.length) h += `<div class="banner ok"><b>本日、検定日の方</b><ul style="margin:6px 0 0;padding-left:1.4em">${kt.map(s => `<li>${esc(nm(s))}（第${[1, 2].find(n => s[`mikiwame${n}`] && s[`mikiwame${n}`].kenteiDate === dateStr(today()))}段階）</li>`).join("")}</ul></div>`;
  const exp = S.students.flatMap(s => expiriesOf(s).map(e => [s, e])).sort((a, b) => a[1].days - b[1].days);
  const k2 = S.students.map(s => [s, kentei2Soon(s)]).filter(([, k]) => k).sort((a, b) => a[1].days - b[1].days);
  if (k2.length) h += `<div class="banner warn"><b>卒業検定の期限が近い教習生がいます</b><br><span style="font-size:13px">${KENTEI2_MSG}</span>${k2.map(([s, k]) => `<br>${esc(nm(s))}：検定期限 ${md(k.limit)}（<span style="${k.days <= 7 ? "color:var(--lv3);font-weight:700" : ""}">${k.days < 0 ? `${-k.days}日過ぎています` : k.days === 0 ? "今日まで" : `あと${k.days}日`}</span>）`).join("")}</div>`;
  if (exp.length) h += `<div class="banner warn"><b>期限が近い教習生がいます（${CFG.expiryWarnDays || 30}日以内）</b>${exp.map(([s, e]) => `<br>${esc(nm(s))}：<span style="${e.days <= 7 ? "color:var(--lv3);font-weight:700" : ""}">${esc(expiryText(e))}</span>`).join("")}</div>`;
  const slow = S.students.map(s => [s, paceOf(s)]).filter(([, pc]) => pc);
  if (slow.length) h += `<div class="banner warn"><b>このペースでは期限に間に合わない教習生がいます</b>${slow.map(([s, pc]) => `<br>${esc(nm(s))}：${esc(paceText(pc))}`).join("")}<br><span style="font-size:12px">これまでの1日あたりの時限数から見込みを出しています。空き時間を増やしてもらうなど、早めに相談してください。</span></div>`;
  const ngs = S.students.map(s => [s, planOf(s)]).filter(([, pl]) => !pl.ok);
  if (ngs.length) h += `<div class="banner warn"><b>教習の順番がずれています</b>${ngs.map(([s, pl]) => `<br>${esc(nm(s))}：${esc(pl.reason)}`).join("")}<br><span style="font-size:12px">欠席などで順番がずれた時に出ます。予約を入れ直してください。</span></div>`;
  // 同じ時限に2人以上入っているのに、11時限目でない人がいる（欠席などで時限目がずれた時）
  const badM = [...new Set(S.bookings.filter(b => !b.lessonType && !b.subUid && !b.result && bookingsAt(b.date, b.period).filter(x => !x.subUid).length > 1).map(b => `${b.date}|${b.period}`))].filter(k => { const [d, q] = k.split("|"); return multiGroup(d, +q) === null; });
  if (badM.length) h += `<div class="banner warn"><b>同じ時限に2人以上入っていますが、${lessonsOf(2, "multiNo")}時限目でない教習生がいます</b>${badM.map(k => { const [d, q] = k.split("|"); return `<br>${label(d, +q)}：${bookingsAt(d, +q).filter(x => !x.subUid).map(x => esc(nm(ST(x.token)))).join("・")}`; }).join("")}<br><span style="font-size:12px">一緒に入れるのは${lessonsOf(2, "multiNo")}時限目どうし（${MULTI().label}）だけです。欠席などで時限目がずれた時に出ます。入れ直してください。</span></div>`;
  const gones = S.bookings.filter(goneDraft);
  if (gones.length) h += `<div class="banner warn"><b>教習生が◯を外した未確定の予約が${gones.length}件あります</b>（赤い枠）。取り消すか、教習生に確認してください。</div>`;
  if (S.cancelReqs.length) {
    const reqs = cancelReqGroups();
    h += `<div class="banner warn"><b>キャンセル希望が${reqs.length}件あります</b>`;
    reqs.forEach(b => {
      const s = ST(b.token), ps = S.cancelReqs.filter(x => b.pairId ? x.pairId === b.pairId && x.token === b.token : x.id === b.id).map(x => x.period).sort((m, n) => m - n);
      h += `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:8px"><span>${esc(nm(s))}<br>${b.pairId ? `${md(b.date)} ${ps.join("・")}限${ps.length < LEN(b.lessonType) ? "を含む" : ""}${typeName(b)}（${LEN(b.lessonType)}時限まとめて）` : label(b.date, b.period)}</span><span style="display:flex;gap:6px"><button class="btn" data-act="reject" data-id="${b.id}">却下</button><button class="btn accent" data-act="approve" data-id="${b.id}">承認</button></span></div>`;
    });
    h += `</div>`;
  }
  const alertsH = h; h = "";
  const none = S.students.filter(s => weekCount(s.token) === 0).length;
  const total = ds.length * 10;
  const usedSlots = new Set(S.bookings.map(b => `${b.date}-${b.period}`)).size;
  h += `<div class="sum"><div><b>${usedSlots}</b>予約した枠</div><div class="${none ? "alert" : ""}"><b>${none}</b>まだ予約のない人</div><div><b>${total - usedSlots}</b>空いている枠</div></div>`;
  h += balanceHtml();
  const sideTop = h; h = "";
  // 割り当て方の切り替え（枠から選ぶ／教習生から選ぶ）は廃止。下の教習生を長押しでドラッグ（または短くタップ）すると、
  // 人数の色分けはそのままで、その人が入れる枠が青く光る（2026-11-20 依頼者指定）
  const pick = S.pick && ST(S.pick);
  if (pick) h += `<div class="picking"><span><b>${esc(nm(pick))}</b>：<b class="okc">青い枠</b>をタップすると入ります</span><button class="btn" data-act="unpick">やめる</button></div>`;

  let maxN = 1; ds.forEach(d => { for (let p = 1; p <= 10; p++) if (!isOff(d, p)) maxN = Math.max(maxN, S.students.filter(s => isFree(s.token, d, p)).length); });
  const T1 = Math.floor(maxN / 3), T2 = Math.floor(maxN * 2 / 3);
  const pk = S.mode === "student" && S.pick ? ST(S.pick) : null;
  // 危険予測・高速教習は、その教習生がその時限目に来た時だけ選べる（番の時はその種類だけ）
  const pkTypes = pk ? specialTypes(pk) : [];
  S.ptype = pkTypes.includes(S.ptype) ? S.ptype : pkTypes[0] || null;
  if (S.mode === "student") {
    h += pk ? `<div class="picking"><span><b>${esc(nm(pk))}</b>を割り当て中<br><span style="font-size:12px;color:var(--muted)">光っている枠をタップすると予約されます（第${pk.stage}段階・1日${dayMax(pk)}時限まで${(CFG.noTripleStages || []).includes(pk.stage) ? "・連続3時限は高速教習（3時限）のみ" : ""}）</span></span><button class="btn" data-act="unpick">やめる</button></div>
      ${pkTypes.length ? `<div class="banner ${S.ptype === "kiken" ? "ok" : "warn"}" style="margin-bottom:6px">次は<b>${lessonPlan(pk, pendingOf(pk)).total + 1}時限目</b>で、<b>${pkTypes[0] === "kiken" ? KK().label : "高速教習"}</b>の番です。${pkTypes.length > 1 ? "2時限（単独高速）か3時限かを選んでください。" : "2時限連続で入ります。"}</div>
        ${pkTypes.length > 1 ? `<div class="seg" role="group" aria-label="教習の種類">${pkTypes.map(v => `<button aria-pressed="${S.ptype === v}" data-act="ptype" data-v="${v}">${TYPE_BTN[v]()}</button>`).join("")}</div>` : ""}
        <div style="font-size:12px;color:var(--muted);margin-bottom:6px">光っているマスは開始の時限です。タップすると、その時限から${LEN(S.ptype)}時限がまとめて入ります。</div>` : ""}`
      : `<div class="banner info">下の一覧から教習生を選ぶと、その人が空いている枠だけが光ります。</div>`;
  } else {
    h += `<div class="heatleg"><span><i style="background:var(--lv1-soft);border-color:var(--lv1)"></i>少ない（${T1}人以下）</span><span><i style="background:var(--lv2-soft);border-color:var(--lv2)"></i>中間（${T1 + 1}〜${T2}人）</span><span><i style="background:var(--lv3-soft);border-color:var(--lv3)"></i>多い（${T2 + 1}人以上）</span></div>
    <div style="font-size:12px;color:var(--muted);margin-bottom:6px">数字と棒の長さは、その枠に入れる人数（この週の最多${maxN}人を基準に色分け）</div>`;
  }
  if ((CFG.autoAssign || {}).weeklyMax && !S.confirmed) h += `<button class="btn primary full" style="margin-bottom:8px" data-act="autoAssign">この週を自動で割り振る（未確定で入ります）</button>`;
  if (!S.confirmed && gkNow().length) h += `<button class="btn accent full" style="margin-bottom:8px" data-act="gkList">学科の確認が必要な教習生（${gkNow().length}人）</button>`;
  h += weekNav + `<div class="gridrow"><div class="gridwrap"><table class="wk"><thead><tr><th class="pl"></th>`;
  const tds = dateStr(today()), tc = d => d === tds ? "tday" : "";
  ds.forEach(d => { const w = parseDate(d).getDay(); h += `<th class="${d === tds ? "tday t1" : ""}" style="${w === 6 ? "color:var(--blue)" : w === 0 ? "color:#C0392B" : ""}">${parseDate(d).getDate()}<br>(${WD[w]})${d === tds ? "<small>今日</small>" : ""}</th>`; });
  h += `</tr></thead><tbody>`;
  for (let p = 1; p <= 10; p++) {
    h += `<tr><th class="pl">${p}限<small>${P[p][0]}</small></th>`;
    ds.forEach(d => {
      const lb = label(d, p), bs = bookingsAt(d, p), b = bs.length === 1 ? bs[0] : bookAt(d, p), sb = subAt(d, p);
      const td = `<td class="${tc(d)}${d === tds && p === 10 ? " tN" : ""}" data-cell="${d}|${p}">`;
      if (!bs.length && sb) { h += `${td}<button class="wc bk subx" data-act="subInfo" data-id="${sb.id}" aria-label="${lb} ${esc(sb.subFromName || "")}指導員から頼まれた教習">${esc(String(sb.subStudent || "?").replace(/さん.*$/, "").slice(0, 4))}<small class="subtag">${esc(String(sb.subFromName || "").slice(0, 2))}依頼</small></button></td>`; return; }
      if (!bs.length && isOff(d, p)) { h += `${td}<button class="wc offx" disabled aria-label="${lb} 指導員の予定あり">✕<small>予定</small></button></td>`; return; }
      if (isPast(d)) {
        // 過ぎた日：予約の変更・取り消しはできない。押せるのは実施・欠席のチェックだけ（依頼者指定）
        const one = bs.length > 1 ? null : b;
        const act = bs.length > 1 ? `data-act="pastMulti" data-d="${d}" data-p="${p}"` : one ? `data-act="pastCheck" data-id="${one.id}"` : "disabled";
        h += `${td}<button class="wc past ${bs.length ? "bk" : ""} ${one && acked(one) ? "ackd" : ""} ${one && one.status === "draft" ? "draft" : ""} ${one && one.result || ""}" ${act} aria-label="${lb}（過ぎた日）">${bs.length > 1 ? `${bs.length}人<small>${multiShort(bs)}</small>` : one ? `${esc(ST(one.token) ? shortName(ST(one.token)) : "?")}<small>${one.result === "done" ? "実施" : one.result === "absent" ? "欠席" : one.lessonType ? SHORT[one.lessonType] || PT(one.lessonType).label : ""}</small>` : ""}</button></td>`;
        return;
      }
      // 高速教習（3時限）に一緒に入れる人を選んでいる時は、その組の始まりの枠を光らせる
      const joinEv = b && pk && SHARED.includes(S.ptype) && b.lessonType === S.ptype ? evaluatePair(pk, d, p, S.ptype) : null;
      // 11時限目の人を選んでいる時は、11時限目どうしで入っている枠（複数教習）も光らせる
      const mJoin = pk && !(S.ptype && hasSpecial(pk)) && b && !bs.some(x => x.lessonType || x.subUid) ? evaluate(pk, d, p) : null;
      if (mJoin && mJoin.ok && mJoin.join) {
        h += `${td}<button class="wc cand kk" data-act="assign" data-s="${pk.token}" data-d="${d}" data-p="${p}" aria-label="${lb} ${MULTI().label}で一緒に入れる">◯<small>一緒に${mJoin.join + 1}/${MULTI().capacity}人</small></button></td>`;
      } else if (joinEv && joinEv.ok) {
        h += `${td}<button class="wc cand ${S.ptype === "kiken" ? "kk" : "hw"}" data-act="assignPair" data-s="${pk.token}" data-d="${d}" data-p="${p}" data-t="${S.ptype}" aria-label="${lb}から${PT(S.ptype).label}に一緒に入れる">${spanText(p, S.ptype)}<small>一緒に${joinEv.join + 1}/${CAP(S.ptype)}人</small></button></td>`;
      } else if (bs.length > 1) {
        const allAck = bs.every(acked);
        h += `${td}<button class="wc bk ${allAck ? "ackd" : ""} ${bs.every(x => x.status === "draft") ? "draft" : ""}" data-act="bookedMulti" data-d="${d}" data-p="${p}" aria-label="${lb} ${PT(bs[0].lessonType).label} ${bs.length}人">${bs.length}人<small>${multiShort(bs)}</small></button></td>`;
      } else if (b) {
        const s = ST(b.token);
        const gone = goneDraft(b);
        h += `${td}<button class="wc bk ${acked(b) ? "ackd" : ""} ${b.status === "draft" ? "draft" : ""} ${gone ? "gone" : ""} ${b.result || ""}" data-act="booked" data-id="${b.id}" aria-label="${lb} ${esc(nm(s))}${gone ? " 教習生が空き時間を取り消しました" : ""}${acked(b) ? " 教習生が確認済み" : ""}">${esc(s ? shortName(s) : "?")}<small>${b.subUid && !b.result ? `→${esc(String(b.subName || "").slice(0, 3))}` : b.result === "done" ? "実施" : b.result === "absent" ? "欠席" : gone ? "空き取消" : b.cancelRequested ? "キャンセル希望" : b.lessonType ? SHORT[b.lessonType] || PT(b.lessonType).label : b.highway ? "高速" : b.status === "draft" ? "未確定" : acked(b) ? "確認済" : "通知済み"}</small></button></td>`;
      } else if (pk && S.ptype && hasSpecial(pk)) {
        const ev = evaluatePair(pk, d, p, S.ptype), ok = ev.ok, L = PT(S.ptype).label;
        h += `${td}<button class="wc ${ok ? `cand ${S.ptype === "kiken" ? "kk" : "hw"}` : "off"}" ${ok ? `data-act="assignPair" data-s="${pk.token}" data-d="${d}" data-p="${p}" data-t="${S.ptype}"` : "disabled"} aria-label="${lb}${ok ? `から${L}で割り当て可${ev.dark ? "（日没が早い期間のため要確認）" : ""}` : ""}">${ok ? `${spanText(p, S.ptype)}<small>${L}${ev.dark ? "・要確認" : ""}</small>` : ""}</button></td>`;
      } else if (pk) {
        const ok = evaluate(pk, d, p).ok !== false;
        h += `${td}<button class="wc ${ok ? "cand" : "off"}" ${ok ? `data-act="assign" data-s="${pk.token}" data-d="${d}" data-p="${p}"` : "disabled"} aria-label="${lb}${ok ? " 割り当て可" : ""}">${ok ? "◯" : ""}</button></td>`;
      } else {
        const n = S.students.filter(s => isFree(s.token, d, p)).length;
        const c = n === 0 ? "" : n <= T1 ? "lv1" : n <= T2 ? "lv2" : "lv3";
        h += `${td}<button class="wc ${c}" ${n && S.mode === "slot" ? `data-act="open" data-d="${d}" data-p="${p}"` : "disabled"} aria-label="${lb} 空き${n}人">${n ? `${n}人<span class="bar"><i style="width:${Math.round(n / maxN * 100)}%"></i></span>` : "—"}</button></td>`;
      }
    });
    h += `</tr>`;
  }
  h += `</tbody></table></div>${trayHtml()}</div>`;
  const gridH = h; h = "";

  if (S.mode === "student") {
    const list = S.students.slice().sort((a, b) => weekCount(a.token) - weekCount(b.token) || String(a.deadline || "9").localeCompare(String(b.deadline || "9")));
    h += `<h3>担当の教習生（予約の少ない順）</h3><div class="slist">`;
    list.forEach(s => {
      const n = weekCount(s.token);
      h += `<button class="srow" aria-pressed="${S.pick === s.token}" data-act="pick" data-s="${s.token}"><span><span class="t">${esc(nm(s))}</span>${S.late[s.token] ? ' <span class="tag late">締切後に変更あり</span>' : ""}<br><span class="s">${info(s)}・この週の空き${freeCount(s)}枠</span></span><span class="cnt ${n ? "some" : "zero"}">${n ? `今週${n}時限` : "予約なし"}</span></button>`;
    });
    h += `</div>`;
  }

  const listH = h; h = "";
  const drafts = S.bookings.filter(b => b.status === "draft").length;
  if (!S.confirmed) {
    h += `<button class="btn accent full" style="margin-top:14px" data-act="confirm" ${drafts ? "" : "disabled"}>この週の予約を確定して通知（${drafts}件）</button>
    <p style="font-size:12px;color:var(--muted);margin:6px 0 0">確定するまで、何度入れ直しても教習生には通知されません。</p>`;
  } else {
    const notified = S.students.filter(s => weekCount(s.token) > 0);
    const un = notified.filter(unacked);
    h += `<div class="banner info" style="margin-top:12px">確定後の追加・取り消しは、その都度、教習生に自動で通知されます。</div>
    <h3>確認状況：確認済み ${notified.length - un.length}人／未確認 ${un.length}人</h3><div class="list">`;
    un.forEach(s => { h += `<div class="item"><div class="t">${esc(nm(s))}</div><span style="display:flex;gap:6px;align-items:center"><span class="tag wait">未確認</span><button class="btn" data-act="renotify" data-s="${s.token}">再通知</button></span></div>`; });
    if (un.length) h += `<button class="btn full" data-act="renotifyAll">未確認の${un.length}人にまとめて再通知</button>`;
    h += `</div>`;
  }
  const confH = h;
  // PC表示：左にマス目、右に集計・お知らせ・教習生の一覧・確定ボタン。スマホは上から順に並べる
  root.innerHTML = top + (isPC()
    ? `<div class="asg"><div class="asg-main"><div class="asg-grid"><div class="asg-g">${gridH}</div></div></div><aside class="asg-side">${countListHtml()}${sideTop}${alertsH}${listH}${confH}</aside></div>`
    : alertsH + sideTop + gridH + countListHtml() + listH + confH) + `</div></section>`;
  paintPick();
}

function slotSheet(ds, p, type = "normal", start) {
  const seg = `<div class="seg seg4" role="group" aria-label="教習の種類">${[["normal", "通常"], ["kiken", KK().label], ["hwSolo", "高速2時限"], ["hw3", "高速3時限"]].map(([v, t]) => `<button aria-pressed="${type === v}" data-act="sheetType" data-v="${v}" data-d="${ds}" data-p="${p}">${t}</button>`).join("")}</div>`;
  if (type !== "normal") return pairSheet(ds, p, start, seg, type);
  // すでに11時限目の人が入っている時限は、一緒に入れられる11時限目の人だけ（複数教習）
  const g = bookAt(ds, p) ? multiGroup(ds, p) || [] : [];
  const c = candidates(ds, p).filter(s => !g.length || evaluate(s, ds, p).join);
  let h = `<h3>${label(ds, p)}（${P[p][0]}〜）<br><span style="font-size:13px;font-weight:400;color:var(--muted)">入れる教習生 ${c.length}人・予約の少ない順</span></h3>${seg}${g.length ? `<div class="banner info">この時限には${g.map(t => esc(nm(ST(t)))).join("・")}が${lessonsOf(2, "multiNo")}時限目で入っています。${lessonsOf(2, "multiNo")}時限目の人は${MULTI().label}として${MULTI().capacity}人まで一緒に入れます。</div>` : ""}<div class="list">`;
  c.forEach(s => {
    const ev = evaluate(s, ds, p), sp = specialTypes(s);
    // 危険予測・高速教習の番の人は、その種類の画面へ進むボタンにする
    const spName = sp[0] === "kiken" ? KK().label : "高速教習";
    const note = sp.length ? `<div class="s" style="color:var(--blue)">次は${spName}の番です${sp.length > 1 ? "（2時限か3時限を選べます）" : ""}</div>`
      : ev.ok === false ? `<div class="s" style="color:var(--orange)">${esc(ev.reason)}</div>` : "";
    const btn = sp.length ? `<button class="btn accent" data-act="sheetType" data-v="${sp[0]}" data-d="${ds}" data-p="${p}">${spName}で入れる</button>`
      : `<button class="btn accent" data-act="assign" data-s="${s.token}" data-d="${ds}" data-p="${p}" ${ev.ok === false ? "disabled" : ""}>割り当てる</button>`;
    h += `<div class="item"><div><div class="t">${esc(nm(s))}${S.late[s.token] ? ' <span class="tag late">締切後に変更</span>' : ""}</div><div class="s">${info(s)}</div>${note}</div>${btn}</div>`;
  });
  if (!c.length) h += `<div class="hist"><div>この枠が空いている教習生はいません。</div></div>`;
  sheet(h + `</div><button class="btn full" style="margin-top:10px" data-act="close">閉じる</button>`);
}

function pairSheet(ds, p, start, seg, type) {
  const pairs = pairsWith(p, type), L = PT(type).label, n = LEN(type);
  let h = `<h3>${md(ds)} ${L}（${n}時限連続）</h3>${seg}`;
  if (!pairs.length) {
    h += `<div class="banner warn">${type === "hw3" ? `${p}限を含む${L}（3時限）は入れられません（${(CFG.highwaySets || []).map(x => x.join("・")).join(" / ")} 限のみ）。` : `${p}限は前後どちらも休憩をはさむため、${L}（2時限連続）は入れられません。`}</div>`;
    return sheet(h + `<button class="btn full" data-act="close">閉じる</button>`);
  }
  const a = pairs.includes(start) ? start : pairs[0], ps = span(a, type);
  h += `<div class="chips" role="group" aria-label="時限" style="margin-bottom:8px">${pairs.map(x => `<button class="chip o" aria-pressed="${x === a}" data-act="pairStart" data-d="${ds}" data-p="${p}" data-v="${x}" data-t="${type}">${spanText(x, type)}限</button>`).join("")}</div>`;
  // その種類の番（危険予測は12時限目、高速教習は13時限目）が来ている教習生だけ
  const want = type === "kiken" ? "kiken" : "hwSolo";
  const grp0 = SHARED.includes(type) ? groupAt(ds, a, type) || [] : [];
  if (grp0.length) h += `<div class="banner info">この時限の${L}には、すでに${grp0.map(t => esc(nm(ST(t)))).join("・")}が入っています（${CAP(type)}人まで一緒に入れます）。</div>`;
  const c = S.students.filter(s => !grp0.includes(s.token) && specialTypes(s).includes(want) && ps.every(q => isFree(s.token, ds, q)))
    .sort((x, y) => weekCount(x.token) - weekCount(y.token) || String(x.deadline || "9").localeCompare(String(y.deadline || "9")));
  h += `<div style="font-size:13px;color:var(--muted);margin-bottom:8px">${type === "kiken" ? `${KK().label}（${lessonsOf(2, "kikenNo")}時限目）` : `高速教習（${lessonsOf(2, "hwNo")}時限目から）`}の番で、${spanText(a, type)}限がすべて空いている教習生 ${c.length}人</div><div class="list">`;
  c.forEach(s => {
    const ev = evaluatePair(s, ds, a, type);
    const note = !ev.ok ? `<div class="s" style="color:var(--orange)">${esc(ev.reason)}</div>`
      : ev.dark ? `<div class="s" style="color:var(--orange)">日没が早い期間のため要確認</div>`
      : ev.combo ? `<div class="s" style="color:var(--muted)">${KK().label}→${PT("hwSolo").label}の組み合わせ（この日は4時限）</div>` : "";
    h += `<div class="item"><div><div class="t">${esc(nm(s))}</div><div class="s">${info(s)}</div>${note}</div><button class="btn accent" data-act="assignPair" data-s="${s.token}" data-d="${ds}" data-p="${a}" data-t="${type}" ${ev.ok ? "" : "disabled"}>${L}で入れる</button></div>`;
  });
  if (!c.length) h += `<div class="hist"><div>入れられる教習生はいません。</div></div>`;
  sheet(h + `</div><button class="btn full" style="margin-top:10px" data-act="close">閉じる</button>`);
}
// 高速教習（3時限）・危険予測の予約に、ほかの教習生を一緒に入れるボタン（満員でない時）
function joinBtn(b) {
  if (b && !b.lessonType && !b.subUid && !b.result && !isPast(b.date)) {
    // 11時限目の通常の教習には、ほかの11時限目の人を3人まで一緒に入れられる（複数教習）
    const g = multiGroup(b.date, b.period);
    return g && g.length && g.length < MULTI().capacity ? `<button class="btn primary full" data-act="open" data-d="${b.date}" data-p="${b.period}">この時限に一緒に入れる（${MULTI().label}・あと${MULTI().capacity - g.length}人）</button>` : "";
  }
  if (!b || !SHARED.includes(b.lessonType) || b.result || isPast(b.date)) return "";
  const a = Math.min(...S.bookings.filter(x => x.pairId === b.pairId && x.token === b.token).map(x => x.period));
  const grp = groupAt(b.date, a, b.lessonType);
  if (!grp || grp.length >= CAP(b.lessonType)) return "";
  return `<button class="btn primary full" data-act="groupJoin" data-d="${b.date}" data-p="${a}" data-t="${b.lessonType}">この${PT(b.lessonType).label}に一緒に入れる（あと${CAP(b.lessonType) - grp.length}人）</button>`;
}
// 何人かで入っている枠の短い表示（「高速」「危険」）
const multiShort = bs => bs.some(b => b.subUid) ? "依頼含む" : !bs[0].lessonType ? "複数" : bs[0].lessonType === "kiken" ? SHORT.kiken || "危険" : "高速";
const lessonsOf = (stage, k) => ((CFG.lessons || {})[stage] || {})[k] || "";

// 学科の受講確認（config の gakkaCheck）：入れようとしている教習が、決まった時限目（第2段階の10・13時限目など）に当たる時に確認を出す
function gakkaAsk(s, ds, periods, lessonType = "") {
  s = eff(s);
  const rules = (CFG.gakkaCheck || []).filter(r => r.stage === s.stage);
  if (!rules.length) return [];
  const pairId = periods.length > 1 ? "__new" : undefined;
  const extra = periods.map(q => ({ id: `__new${q}`, token: s.token, date: ds, period: q, lessonType, pairId, stage: s.stage }));
  const its = planOf(s, extra).items.filter(x => x.bookings.some(b => String(b.id).startsWith("__new")));
  return rules.filter(r => its.some(x => x.no <= r.no && r.no < x.no + x.units));
}
function gakkaSheet(s, rules, go) {
  S.gakkaGo = go;
  // 「はい」にチェックを付けないとOKを押せない（依頼者指定）
  sheet(`<h3>学科の受講確認</h3><p>${esc(nm(s))}（第${s.stage}段階 ${rules.map(r => `${r.no}時限目`).join("・")}）</p>
  ${rules.map(r => `<p style="font-size:16px"><b>${esc(r.ask || `学科の${r.gakka}教程は終了していますか？`)}</b></p>`).join("")}
  <label class="ackchk">はい <input type="checkbox" id="gk_chk"></label>
  <div class="list" style="margin-top:10px"><button class="btn primary full" id="gk_ok" data-act="gakkaOk" disabled>OK</button></div>`);
}

/* ---------- 書き込み ---------- */
function outboxData(tok, type, title, body) {
  return { to: "student", type, studentToken: tok, instructorUid: S.uid, title, body, createdAt: serverTimestamp(), sent: false };
}
async function notifyStudent(tok, type, title, body) {
  await addDoc(collection(db, "outbox"), outboxData(tok, type, title, body));
  sendNow();
  await updateDoc(doc(db, "students", tok), { lastNotifiedAt: serverTimestamp() });
  const s = ST(tok); if (s) s.lastNotifiedAt = Timestamp.now();
}
function darkPairSheet(s, ds, a, type) {
  const dk = CFG.darkSeason || {}, L = PT(type).label;
  const fmt = k => `${+k.slice(0, 2)}月${+k.slice(3)}日`;
  sheet(`<h3>${L}として入れますか？</h3>
  <p>${esc(nm(s))}（第${s.stage}段階）<br>${md(ds)} の <b>${spanText(a, type)}限</b></p>
  <div class="banner warn"><b>注意：${fmt(dk.from)}〜${fmt(dk.to)}は日没が早いため、${spanText(a, type)}限の${L}は原則入れられません。</b><br>それでも入れる場合は「警告を確認して入れる」を押してください。</div>
  <div class="list"><button class="btn accent full" data-act="assignPairForce" data-s="${s.token}" data-d="${ds}" data-p="${a}" data-t="${type}">警告を確認して入れる（強制）</button>
  <button class="btn full" data-act="close">やめる</button></div>`);
}
async function assignPair(tok, ds, a, type = "kiken", force, gk, quiet) {
  const s = ST(tok);
  const ev = evaluatePair(s, ds, a, type);
  if (!ev.ok) return toast(ev.reason);
  if (ev.sunBus && !force && !quiet && !gk && !busConfirm(s)) return;
  if (ev.dark && !force) return darkPairSheet(s, ds, a, type);
  if (!quiet && !gk && !kenteiConfirm(eff(s), ds)) return;   // 手で入れる時だけ。組は開始日で1回（日没の確認シートの後は「強制」の時に1回）
  if (!gk) { const r = gakkaAsk(s, ds, span(a, type), type); if (r.length) return gakkaSheet(s, r, () => assignPair(tok, ds, a, type, force, true)); }
  const L = PT(type).label;
  const status = S.confirmed ? "confirmed" : "draft";
  const pairId = `${tok.slice(0, 6)}_${ds}_${a}`, stg = eff(s).stage;   // 第1段階で12時限目まで入っている人は第2段階として入れる
  for (const q of span(a, type)) {
    const data = { instructorUid: S.uid, date: ds, period: q, weekId: wid(), status, cancelRequested: false, lessonType: type, pairId, result: null, stage: stg, createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
    if (type !== "kiken") { data.highway = true; if (ev.dark) data.forced = true; }
    const ref = await addDoc(collection(db, "students", tok, "bookings"), data);
    S.bookings.push({ id: ref.id, token: tok, ...data }); S.pending.push(S.bookings.at(-1));
  }
  if (S.confirmed) { await notifyStudent(tok, "added", "予約が追加されました", `${md(ds)} ${spanText(a, type)}限（${L}）`); toast(`${nm(s)}に通知しました`); }
  else if (!quiet) toast(`${md(ds)} ${spanText(a, type)}限に${nm(s)}の${L}を入れました`);
  if (!quiet) render();
}

async function assign(tok, ds, p, gk, quiet) {
  const s = ST(tok);
  const ev = evaluate(s, ds, p);
  if (ev.ok === false) return toast(ev.reason);
  if (ev.sunBus && !quiet && !busConfirm(s)) return;
  if (!quiet && !gk && !kenteiConfirm(eff(s), ds)) return;   // 手で入れる時だけ（学科の確認シートから戻った時は gk なので出さない）
  if (!gk) { const r = gakkaAsk(s, ds, [p]); if (r.length) return gakkaSheet(s, r, () => assign(tok, ds, p, true)); }
  const status = S.confirmed ? "confirmed" : "draft";
  const data = { instructorUid: S.uid, date: ds, period: p, weekId: wid(), status, cancelRequested: false, result: null, stage: eff(s).stage, createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
  const ref = await addDoc(collection(db, "students", tok, "bookings"), data);
  S.bookings.push({ id: ref.id, token: tok, ...data }); S.pending.push(S.bookings.at(-1));
  if (S.confirmed) { await notifyStudent(tok, "added", "予約が追加されました", label(ds, p)); toast(`${nm(s)}に通知しました`); }
  else if (!quiet) toast(`${label(ds, p)} に${nm(s)}を入れました`);
  if (!quiet) render();
}
// この週の空いている枠に、ルールどおり自動で割り振る（未確定で入る。指導員が見て直してから確定する。依頼者と決めた考え方）
//  ・この週の予約が少ない人から1人ずつ交代で（並んだら教習期限が近い人）。1人1週 autoAssign.weeklyMax 時限まで。日時の早い枠から
//  ・その段階の最低時限まで入れたら、みきわめの結果が出るまで入れない。不合格なら、未実施の予約が2時限になるまで入れる（延びる人がいるため。依頼者指定）。教習の順番がずれている人は入れない
//  ・同じ日に2〜3時限入れる時は飛び飛びにしない（その日のほかの予約から2時限より離れた時限には入れない。4・6・7はよい、1・9・10や3・6・9はだめ）
//  ・高校生（教習生番号 3001〜3999）は優先：順番を lead 時限分だけ先にし、1週の上限も extraMax だけ多い（依頼者指定。不公平にならない程度）
//  ・危険予測・高速教習は番の人だけ（高速教習は3時限→単独高速の順。一緒に入れる組があれば一緒に）
//  ・日没が早い期間の警告が出る枠と、学科の確認が要る教習（第2段階10・13時限目）は入れない（指導員が手で入れる）
//  ・どんなに空きが少なくても、全員が週1回は乗れるようにする（最低ライン。入れる枠が少ない人から先に）。
//    ほかの指導員への依頼として自動で入れる仕組みは廃止（2026-11-09 依頼者指定）。入らなかった人は「今週の回数」で赤く点滅させる
// 自動で入れる枠の順番。ふつうは日時の早い順。その段階の検定日（予定を含む）が設定されている人は、みきわめ記録の有無を問わず
// 検定日当日以降には入れない（手動では入れられる。依頼者指定）。検定日の前日の1〜7限を一番に、あとは検定日に近い日から。
// 検定日：みきわめ合格済みなら mikiwame.kenteiDate、それ以外は kenteiPlan{段階}（予定）。
// 仮想第2段階（_v。第1段階の最低時限まで入っていてみきわめ前など）の検定日は第1段階の修了検定日で、第2段階の教習はその後に入れるため絞らない（kenteiBlock が担保）
function slotOrder(s, mk) {
  const all = days().flatMap(d => [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(q => [d, q]));
  s = eff(s);
  if (s._v) return all;
  const plan = (mk && mk.passed ? mk.kenteiDate : s[`kenteiPlan${s.stage}`]) || null;
  if (!plan) return all;
  const eve = dateStr(addDays(parseDate(plan), -1)), day = q => q <= 7 ? 0 : 1;
  return all.filter(([d]) => d < plan).sort((a, b) => ((a[0] === eve ? 0 : 1) + day(a[1])) - ((b[0] === eve ? 0 : 1) + day(b[1])) || b[0].localeCompare(a[0]) || day(a[1]) - day(b[1]) || a[1] - b[1]);
}
// 高校生か（教習生番号が config の highSchool の範囲。依頼者指定：3001〜3999）
const isHighSchool = s => { const h = (CFG.autoAssign || {}).highSchool, n = +s.studentNo; return !!h && n >= h.from && n <= h.to; };
// 自動割り振りで、学科の確認が要るため入れなかった教習生（S.gkList）を、一覧から1人ずつ確認して入れる（依頼者指定）。
// 「はい」なら自動割り振りで見つけておいた枠にそのまま入れる。「いいえ」なら入れない
const gkNow = () => (S.gkList || []).filter(x => x.week === wid() && ST(x.token));
function gkListSheet() {
  const L = gkNow();
  if (!L.length) { closeSheet(); render(); return toast("学科の確認が必要な教習生は、もういません"); }
  sheet(`<h3>学科の確認が必要な教習生（${L.length}人）</h3><p style="font-size:13px;color:var(--muted);margin-top:0">学科の受講を確かめてから入れます。「順番に確認する」で1人ずつ確認できます。</p>
    <div class="list">${L.map((x, i) => `<div class="item"><div><div class="t">${esc(nm(ST(x.token)))}</div><div class="s">${x.text}・${label(x.d, x.q)}${x.ty ? `（${PT(x.ty).label}）` : ""}${x.h ? `・${esc(x.h.name)} 指導員に依頼` : ""}</div></div><button class="btn" data-act="gkAsk" data-i="${i}">確認</button></div>`).join("")}</div>
    <div class="list" style="margin-top:10px"><button class="btn primary full" data-act="gkAsk" data-i="0" data-seq="1">順番に確認する</button><button class="btn full" data-act="close">閉じる</button></div>`);
}
function gkAskSheet(i, seq) {
  const L = gkNow(), x = L[i]; if (!x) return gkListSheet();
  const s = ST(x.token), rules = gakkaAsk(s, x.d, x.ty ? span(x.q, x.ty) : [x.q], x.ty);
  sheet(`<h3>学科の受講確認${seq ? `（${i + 1}/${L.length}）` : ""}</h3><p>${esc(nm(s))}（第${s.stage}段階 ${x.text}）<br>入れる枠：${label(x.d, x.q)}${x.ty ? `（${PT(x.ty).label}）` : ""}${x.h ? `・${esc(x.h.name)} 指導員に依頼` : ""}</p>
    ${rules.map(r => `<p style="font-size:16px"><b>${esc(r.ask || `学科の${r.gakka}教程は終了していますか？`)}</b></p>`).join("")}
    <label class="ackchk">はい <input type="checkbox" id="gk_chk"></label>
    <div class="list" style="margin-top:10px"><button class="btn primary full" id="gk_ok" data-act="gkYes" data-i="${i}" data-seq="${seq ? 1 : ""}" disabled>OK（この枠に入れる）</button>
    <button class="btn full" data-act="gkNo" data-i="${i}" data-seq="${seq ? 1 : ""}">終わっていない（入れない）</button><button class="btn full" data-act="gkList">一覧に戻る</button></div>`);
}
// 見つけておいた枠がその後ほかの人で埋まっていたら、その人の入れる別の枠（担当の枠）を探して入れる
async function gkPlace(x) {
  const s = ST(x.token), ok = (d, q) => { const ev = x.ty ? evaluatePair(s, d, q, x.ty) : evaluate(s, d, q); return ev.ok !== false && !ev.dark && !ev.sunBus; };
  let d = x.d, q = x.q;
  if (!ok(d, q)) {
    const alt = slotOrder(s, s[`mikiwame${s.stage}`]).find(([dd, qq]) => ok(dd, qq));
    if (!alt) return toast(`${nm(s)}：入れられる枠がもうありません（手で入れてください）`);
    [d, q] = alt;
  }
  if (x.ty) await assignPair(x.token, d, q, x.ty, false, true, true);
  else await assign(x.token, d, q, true, true);
  toast(`${label(d, q)} に${nm(s)}を入れました`);
}
// 自動割り振りの仕上げ：同じ日に「1限 a・2限 b・3限 a」のように人が入り組んだら、入れ替えて「a・a・b」に詰める（依頼者指定 2026-11-14）。
// 今回入れたふつうの教習（未確定）どうしだけ。入れ替えた後も、2人とも空き時間（◯）がありルールどおり（evaluate）の時だけ
async function tidy(before) {
  const mine = b => !before.has(b.id) && b.status === "draft" && !b.lessonType && !b.subUid && S.bookings.filter(x => x.date === b.date && x.period === b.period).length === 1;
  const swapOk = (x, px, y, py) => {
    const keep = [S.bookings, S.pending], out = a => a.filter(b => b !== x && b !== y);
    S.bookings = out(S.bookings); S.pending = out(S.pending);
    try {
      const sx = ST(x.token), sy = ST(y.token);
      if (!isFree(x.token, x.date, px) || !isFree(y.token, y.date, py) || evaluate(sx, x.date, px).ok === false) return false;
      const tx = { ...x, period: px }; S.bookings.push(tx); S.pending.push(tx);
      return evaluate(sy, y.date, py).ok !== false;
    } finally { [S.bookings, S.pending] = keep; }
  };
  for (let n = 0; n < 50; n++) {
    let did = false;
    for (const d of days()) {
      const row = S.bookings.filter(b => b.date === d && mine(b)).sort((a, b) => a.period - b.period);
      for (let i = 0; i + 2 < row.length && !did; i++) {
        const [a, m, c] = row.slice(i, i + 3);
        if (a.token !== c.token || m.token === a.token || !linkedP(a.period, m.period) || !linkedP(m.period, c.period)) continue;
        // 真ん中の人と、前か後ろの人を入れ替える
        for (const [x, y] of [[a, m], [c, m]]) {
          const px = y.period, py = x.period;
          if (!swapOk(x, px, y, py)) continue;
          await Promise.all([x, y].map(b => updateDoc(doc(db, "students", b.token, "bookings", b.id), { period: b === x ? px : py, updatedAt: serverTimestamp() })));
          x.period = px; y.period = py; did = true; break;
        }
      }
      if (did) break;
    }
    if (!did) break;
  }
}
async function autoAssign() {
  if (S.confirmed) return toast("確定済みの週は自動で割り振れません");
  const AA = CFG.autoAssign || {}, max = AA.weeklyMax || 6, extra = AA.extra ?? 2, hs = AA.highSchool || {}, minW = AA.minPerWeek ?? 1, gk = new Map(), ng = new Set();
  let made = 0;
  const held = new Set();   // 学科の確認待ちの人のために取っておく枠（確認した時にそのまま入れられるように）
  const heldShared = new Map();   // 取っておいた枠のうち、一緒に受けられる教習（高速教習3時限など）の組：「日|始まりの時限|種類」→ 人数
  const before = new Set(S.bookings.map(b => b.id));
  sheet(`<h3>自動で割り振っています…</h3><p style="font-size:13px;color:var(--muted)">少しお待ちください。</p>`);
  // 今週の予約が少ない人から（高校生は lead 時限分だけ先に。並んだら高校生→教習期限が近い人）
  const key = s => weekCount(s.token) - (isHighSchool(s) ? hs.lead || 0 : 0);
  const order = () => S.students.slice().sort((a, b) => key(a) - key(b) || isHighSchool(b) - isHighSchool(a) || String(a.deadline || "9").localeCompare(String(b.deadline || "9")));
  // まだ入れてよい人か（入れてよければ、入れる教習の種類の候補を返す）
  const want = s => {
    s = eff(s);   // 第1段階で12時限目まで入っていて、みきわめ前の人は第2段階として数える
    if (weekCount(s.token) >= max + (isHighSchool(s) ? hs.extraMax || 0 : 0) || gk.has(s.token)) return null;
    const mk = s[`mikiwame${s.stage}`], pl = planOf(s);
    if (mk && mk.passed) return null;
    if (!pl.ok) { ng.add(s.token); return null; }
    if (mk ? pendingOf(s).length >= extra : pl.total >= lessonMin(s.stage, s)) return null;
    const types = specialTypes(s);
    return types.includes("kiken") ? ["kiken"] : types.length ? ["hw3", "hwSolo"] : [""];
  };
  // 同じ日に2時限・3時限入れる時は、時間が飛び飛びにならないように：その日のほかの予約から maxGap（2）時限より離れた時限には入れない
  // （4・6・7 のような一つ飛びまではよい。1・9・10、3・6・9 は入れない。依頼者指定）
  const gapNg = (s, d, ps) => {
    const have = S.bookings.filter(b => b.token === s.token && b.date === d).map(b => b.period);
    return have.length > 0 && Math.min(...ps.flatMap(q => have.map(e => Math.abs(q - e)))) > (AA.maxGap ?? 2);
  };
  // 担当（自分）の枠に1つ入れる。"ok"＝入れた、"skip"＝学科の確認が要るので入れない、""＝入る枠がない
  // 何人かで一緒に受けられる教習の番か（第2段階：11時限目＝複数教習、12時限目＝危険予測、13時限目〜＝高速教習3時限）
  const sharedKind = (s, tries) => (s = eff(s), !tries) ? "" : tries.includes("kiken") ? "kiken" : tries.includes("hw3") ? "hw"
    : tries[0] === "" && isMultiNo(s, lessonPlan(s, pendingOf(s)).total + 1) ? "multi" : "";
  // 一緒に受けられる教習は、できるだけ何人かでまとめる（効率よく進めるため。依頼者指定 2026-11-09）：
  // ①すでに同じ教習が入っている時限に一緒に入れる（人数が多い組から埋める）→ ②同じ番のほかの人も空いている時限（空いている人が多いほど先）→ ③日時の早い順
  const slotsFor = (s, tries) => {
    s = eff(s);
    const kind = sharedKind(s, tries), list = [];
    const peers = kind ? S.students.filter(o => o !== s && sharedKind(o, want(o)) === kind) : [];
    slotOrder(s, s[`mikiwame${s.stage}`]).forEach(([d, q], i) => tries.forEach((ty, k) => {
      const ps = ty ? span(q, ty) : [q];
      const shareable = kind && (ty === "kiken" || ty === "hw3" || (kind === "multi" && !ty));
      list.push({ d, q, ty, ps, i, k, shareable, free: shareable ? peers.filter(o => ps.every(x => isFree(o.token, d, x))).length : 0 });
    }));
    return kind ? list.sort((a, b) => b.shareable - a.shareable || b.free - a.free || a.i - b.i || a.k - b.k) : list;
  };
  const ownOne = async (s, tries) => {
    s = eff(s);
    const ok = [];
    for (const c of slotsFor(s, tries)) {
      const { d, q, ty, ps } = c;
      const hk = `${d}|${q}|${ty}`, hn = c.shareable ? heldShared.get(hk) || 0 : 0;
      if (gapNg(s, d, ps) || (ps.some(x => held.has(`${d}|${x}`)) && !(hn && hn < CAP(ty || "multi")))) continue;
      const ev = ty ? evaluatePair(s, d, q, ty) : evaluate(s, d, q);
      if (ev.ok === false || ev.dark || ev.sunBus) continue;
      ok.push({ ...c, join: (ev.join || 0) + hn });
    }
    if (!sharedKind(s, tries) && ok.length) {
      // ふつうの教習は日時の早い順。ただし飛び飛びにしない（依頼者指定 2026-11-14。1限 a・2限 b・3限 a のような組み方をしない）：
      // ①その日もう入っている時限のすぐ隣（休みをはさまない）があれば一番に
      // ②無ければ一番早い枠の日の中で、ほかの人の続き（その人が入っている時限のすぐ隣で、その人も空いていて、まだ入れてよい）にならない枠
      const near = (tok, d, q) => S.bookings.some(b => b.token === tok && b.date === d && (linkedP(b.period, q) || linkedP(q, b.period)));
      const steals = c => S.students.some(o => o !== s && near(o.token, c.d, c.q) && isFree(o.token, c.d, c.q) && want(o) && evaluate(o, c.d, c.q).ok !== false);
      const pick = ok.find(c => near(s.token, c.d, c.q)) || ok.find(c => c.d === ok[0].d && !steals(c)) || ok[0];
      ok.splice(0, ok.length, pick);
    }
    // 一緒に入れる組があれば、人数の多い組から（3人まで）
    ok.sort((a, b) => (b.join > 0) - (a.join > 0) || b.join - a.join);
    // 1人だけの危険予測・高速教習（単独高速も）は極力作らない（依頼者指定 2026-11-12）：一緒に入れる組も、一緒に入れそうな人もいない時は後回しにして、
    // ほかの人を入れ終わってから、もう一度（その時も相手がいなければ1人で入れる）
    if (!allowSolo && !firstRound && sharedKind(s, tries) && sharedKind(s, tries) !== "multi" && ok.length && !ok[0].join && !ok[0].free) { later.add(s.token); return ""; }
    for (const { d, q, ty, ps, shareable } of ok.slice(0, 1)) {
      const r = gakkaAsk(s, d, ps, ty);
      if (r.length) {
        gk.set(s.token, { text: r.map(x => `${x.no}時限目`).join("・"), d, q, ty }); ps.forEach(x => held.add(`${d}|${x}`));
        if (shareable) heldShared.set(`${d}|${q}|${ty}`, (heldShared.get(`${d}|${q}|${ty}`) || 0) + 1);   // 同じ番のほかの人も、この枠に一緒に取っておける
        return "skip";
      }
      if (ty) await assignPair(s.token, d, q, ty, false, true, true); else await assign(s.token, d, q, true, true);
      return "ok";
    }
    return "";
  };
  const ownSlots = s => days().reduce((c, d) => c + [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].filter(q => canBook(s, d, q)).length, 0);
  // 「全員週1回」の1回目は、1人になっても入れる（空き時間が少ない人の枠をほかの人に取られないように）。後回しにするのは2回目（交代で入れる）だけ
  let allowSolo = false, firstRound = false; const later = new Set();
  try {
   for (const pass of [1, 2]) {
    allowSolo = pass === 2;   // 2回目は、後回しにした人を1人でも入れる
    if (pass === 2 && !later.size) break;
    // 1回目：どんなに空きが少なくても、全員が週 minPerWeek 回は乗れるように（最低ライン。依頼者指定）。
    // 入れる枠が少ない人から先に（ほかの指導員への依頼はしない。依頼者指定）
    firstRound = true;
    for (let k = 0; k < minW; k++) {
      const need = S.students.filter(s => weekCount(s.token) <= k && want(s)).sort((a, b) => ownSlots(a) - ownSlots(b));
      for (const s of need) {
        const tries = want(s); if (!tries) continue;
        if (await ownOne(s, tries) === "ok") made++;
      }
    }
    firstRound = false;
    // 2回目：予約の少ない人から1人ずつ交代で入れる
    for (let round = 0; round < 80; round++) {
      let progress = false;
      for (const s of order()) {
        const tries = want(s); if (!tries) continue;
        if (await ownOne(s, tries) === "ok") { made++; progress = true; }
      }
      if (!progress) break;
    }
   }
   await tidy(before);
  } finally { closeSheet(); S.gkList = [...gk].map(([token, v]) => ({ token, week: wid(), ...v })); render(); }
  const none = S.students.filter(s => !weekCount(s.token) && !(s[`mikiwame${s.stage}`] || {}).passed);
  // 1人だけになった危険予測・高速教習（一緒に入れる人がいなかった）
  const solo = [...new Set(S.bookings.filter(b => b.status === "draft" && ["kiken", "hw3", "hwSolo"].includes(b.lessonType)).map(b => `${b.date}|${Math.min(...S.bookings.filter(x => x.pairId === b.pairId && x.token === b.token).map(x => x.period))}|${b.lessonType}`))]
    .filter(k => { const [d, a, ty] = k.split("|"); return ty === "hwSolo" || (groupAt(d, +a, ty) || []).length === 1; });
  sheet(`<h3>自動で割り振りました</h3><p style="font-size:16px"><b>${made}件</b>を未確定で入れました。マス目を見て、直したいところは直してから「この週の予約を確定して通知」を押してください（確定するまで教習生には通知されません）。</p>
    ${gk.size ? `<div class="banner warn"><b>学科の確認が要るため、まだ入れていません（${gk.size}人）</b>${[...gk].map(([t, v]) => `<br>${esc(nm(ST(t)))}：${v.text}`).join("")}</div><button class="btn accent full" style="margin-bottom:8px" data-act="gkList">学科の確認が必要な教習生（${gk.size}人）を確認する</button>` : ""}
    ${ng.size ? `<div class="banner warn"><b>教習の順番がずれているため入れていません</b>${[...ng].map(t => `<br>${esc(nm(ST(t)))}`).join("")}</div>` : ""}
    ${solo.length ? `<div class="banner info"><b>1人で受ける危険予測・高速教習が${solo.length}件あります</b>（同じ番で一緒に入れる人がいませんでした）${solo.map(k => { const [d, a, ty] = k.split("|"); const b = S.bookings.find(x => x.date === d && x.period === +a && x.lessonType === ty); return `<br>${label(d, +a)}　${PT(ty).label}　${esc(nm(ST(b.token)))}`; }).join("")}</div>` : ""}
    ${none.length ? `<div class="banner warn"><b>この週に1つも入らなかった教習生（${none.length}人）</b><br><span style="font-size:12px">予定表の右の「今週の回数」で赤く点滅しています。</span>${none.map(s => `<br>${esc(nm(s))}（${freeCount(s) ? `空き${freeCount(s)}枠` : "空き時間なし"}）`).join("")}</div>` : ""}
    <div class="list"><button class="btn primary full" data-act="close">OK</button></div>`);
}
// 危険予測・高速教習の組（2時限・3時限）を全部集める。表示中の週に無い予約（別の週のキャンセル希望など）もあるので、DBから読む
async function pairGroup(b) {
  if (!b.pairId) return [b];
  const snap = await getDocs(query(collection(db, "students", b.token, "bookings"), where("pairId", "==", b.pairId)));
  const group = snap.docs.map(d => ({ id: d.id, token: b.token, ...d.data() })).filter(x => x.status !== "cancelled");
  if (!group.some(x => x.id === b.id)) group.push(b);
  return group.sort((x, y) => x.period - y.period);
}
async function removeBooking(b, why) {
  // 危険予測・高速教習は組で1つ。1時限だけ残らないように、必ず組ごと取り消す
  const group = await pairGroup(b);
  for (const x of group) {
    const ref = doc(db, "students", x.token, "bookings", x.id);
    if (x.status === "draft") await deleteDoc(ref);
    else await updateDoc(ref, { status: "cancelled", cancelRequested: false, updatedAt: serverTimestamp() });
  }
  if (group.some(x => x.status !== "draft")) {
    const text = b.pairId ? `${md(b.date)} ${group.map(x => x.period).sort((m, n) => m - n).join("・")}限（${typeName(b)}）` : blabel(b);
    await notifyStudent(b.token, why === "approve" ? "cancelApproved" : "removed",
      why === "approve" ? "キャンセルが承認されました" : "予約が取り消しになりました", text);
  }
  const ids = group.map(x => x.id);
  S.bookings = S.bookings.filter(x => !ids.includes(x.id));
  S.pending = S.pending.filter(x => !ids.includes(x.id));
  S.cancelReqs = S.cancelReqs.filter(x => !ids.includes(x.id));
  if (b.highway && !b.pairId) {
    // 連続3時限でなくなったら、残りの時限の「高速」の記録を外す（単独高速は対象外）
    for (const x of S.bookings.filter(y => y.token === b.token && y.date === b.date && y.highway && !y.pairId)) {
      await updateDoc(doc(db, "students", x.token, "bookings", x.id), { highway: false, updatedAt: serverTimestamp() }); x.highway = false;
    }
  }
}
// 終わった教習のチェック。result：done（実施）／absent（欠席）。実施は doneCount に足す（危険予測は2時限で1、単独高速は2）
async function markResult(ids, result, mk = null) {
  // 危険予測・高速教習は組の全部をまとめてチェックする
  const pairs = new Set(S.pending.filter(b => ids.includes(b.id) && b.pairId).map(b => `${b.token}|${b.pairId}`));
  ids = S.pending.filter(b => ids.includes(b.id) || (b.pairId && pairs.has(`${b.token}|${b.pairId}`))).map(b => b.id);
  const list = S.pending.filter(b => ids.includes(b.id));
  if (!list.length) return;
  const tok = list[0].token, s = ST(tok), it = lessonItems(list)[0], planWas = s && s[`kenteiPlan${s.stage}`];
  // 先に入れておいた第2段階の予約は、修了検定に合格して第2段階になってから実施にする
  if (result === "done" && s && s.stage === 1 && list.some(b => b.stage === 2)) return toast("第2段階の教習です。先に修了検定の結果（合格）を入れてください");
  const batch = writeBatch(db);
  // みきわめ不合格：先に第2段階として入れておいた予約は、第1段階の続き（13・14…時限目）に戻す（依頼者指定 2026-11-20）
  const back = result === "done" && mk && !mk.passed && s && s.stage === 1 ? S.pending.filter(b => b.token === tok && b.stage === 2 && !ids.includes(b.id)) : [];

  list.forEach(b => batch.update(doc(db, "students", tok, "bookings", b.id), { result, resultAt: serverTimestamp(), updatedAt: serverTimestamp() }));
  const text = `${md(it.date)} ${list.map(b => b.period).sort((m, n) => m - n).join("・")}限${typeName(list[0]) ? `（${typeName(list[0])}）` : ""}`;
  if (result === "done") {
    const upd = { doneCount: increment(it.units) };
    if (it.lessonType === "kiken") upd.kikenDone = true;
    if (isHwType(it.lessonType)) upd.hwDone = true;
    // 決まっていた検定日（予定）は、合格ならみきわめの検定日へ移り、不合格なら取り消す（依頼者指定）
    if (mk) { upd[`mikiwame${s.stage}`] = { ...mk, date: it.date, bookingIds: ids, at: Timestamp.now() }; upd[`kenteiPlan${s.stage}`] = null; }
    // 技能開始日：最初に「実施」にした教習の日を自動で入れる（依頼者指定）
    if (s && (!s.skillStart || s.skillStart > it.date)) upd.skillStart = it.date;
    batch.update(doc(db, "students", tok), upd);
  } else {
    batch.set(doc(collection(db, "outbox")), outboxData(tok, "absent", "欠席のお知らせ", `${text} は欠席として記録しました。次の予約は担当指導員からお知らせします。`));
    batch.update(doc(db, "students", tok), { lastNotifiedAt: serverTimestamp() });
  }
  await batch.commit();
  // 書き込みのルールの上限（1回20件の確認）に当たらないよう、4件ずつ分けて書く
  for (let i = 0; i < back.length; i += 4) { const bb = writeBatch(db); back.slice(i, i + 4).forEach(b => bb.update(doc(db, "students", tok, "bookings", b.id), { stage: 1, updatedAt: serverTimestamp() })); await bb.commit(); }
  if (result !== "done") sendNow();
  if (s) {
    if (result === "done") { if (!s.skillStart || s.skillStart > it.date) s.skillStart = it.date; s.doneCount = (s.doneCount || 0) + it.units; if (it.lessonType === "kiken") s.kikenDone = true; if (isHwType(it.lessonType)) s.hwDone = true; if (mk) { s[`mikiwame${s.stage}`] = { ...mk, date: it.date, bookingIds: ids }; s[`kenteiPlan${s.stage}`] = null; } }
    else s.lastNotifiedAt = Timestamp.now();
  }
  S.pending = S.pending.filter(b => !ids.includes(b.id));
  S.bookings.forEach(b => { if (ids.includes(b.id)) b.result = result; });
  const backIds = new Set(back.map(b => b.id));
  [...S.pending, ...S.bookings].forEach(b => { if (backIds.has(b.id)) b.stage = 1; });
  render();
  const planGone = mk && !mk.passed && planWas ? `。決まっていた検定日（${md(planWas)}）は取り消しました` : "";
  // その日の最後の教習のチェックなら、一日のまとめを出す（下の報告書の案内が出る時は、それを閉じた後に出る）
  if (!mk || mk.gakkaDone) daySummary(ids).catch(noteIndex); else S.dayAfter = ids;
  if (!mk || mk.gakkaDone) toast(result === "done" ? `${nm(s)} ${text} を実施にしました${mk ? `（みきわめ${mk.passed ? "合格" : "不合格"}）` : ""}${planGone}` : `${nm(s)}に欠席を通知しました`);
  else sheet(`<h3>${esc(nm(s))}を実施にしました（みきわめ${mk.passed ? "合格" : "不合格"}）</h3>
    <div class="banner warn">「<b>検定日の2日前までに学科及び効果測定を終わらせておかないといけません</b>」ということを教習生に伝えてください。</div>
    <div class="banner warn">学科及び効果測定が終了していない教習生に対する<b>みきわめ報告書</b>を提出してください。</div>
    <div class="list"><button class="btn primary full" data-act="close">OK</button></div>`);
}
/* ---------- 一日のまとめ（依頼者指定） ---------- */
// 今日の最後の教習（例：10時限目）が終わっていて、そのチェックを入れた時に「本日の全ての教習が終了しました。一日お疲れ様でした！」を出し、
// 今日の教習がすべて実施・欠席のチェック済みか確かめる。未チェックの教習生は赤く点滅させ、その場でチェックできる。
// 1人でも未チェックなら OK は押せない（外側を押しても閉じない）。全部済んだら OK で閉じて元の画面に戻る
async function todayItems() {
  const snap = await getDocs(query(collectionGroup(db, "bookings"), where("instructorUid", "==", S.uid), where("date", "==", dateStr(today()))));
  return lessonItems(snap.docs.map(d => ({ id: d.id, token: d.ref.parent.parent.id, ...d.data() })).filter(b => b.status === "confirmed"));
}
async function daySummary(markedIds) {
  const ds = dateStr(today()), its = await todayItems();
  if (!its.length) return;
  if (S.daySum !== ds) {
    // 今チェックしたのが今日の最後の時限の教習で、その時限が終わっている時だけ出す
    const lastP = Math.max(...its.flatMap(it => it.bookings.map(b => b.period)));
    const lastB = its.flatMap(it => it.bookings).filter(b => b.period === lastP);
    if (!markedIds || !lastB.some(b => markedIds.includes(b.id)) || bookingEnd(lastB[0]) > new Date()) return;
    S.daySum = ds;
  }
  const done = its.filter(it => it.bookings[0].result).length, all = done === its.length;
  const rows = its.map(it => {
    const b = it.bookings[0], s = ST(b.token), ids = it.bookings.map(x => x.id).join(",");
    const name = s ? nm(s) : b.subStudent || "（担当外の教習生）";
    const what = `${it.bookings.map(x => x.period).join("・")}限${typeName(b) ? `（${typeName(b)}）` : ""}${b.subUid ? `・${esc(b.subName || "")}さんに依頼` : ""}`;
    const st = b.result === "done" ? '<span class="tag ok">実施</span>' : b.result === "absent" ? '<span class="tag wait">欠席</span>'
      : `<span style="display:flex;gap:6px"><button class="btn" data-act="markAbsent" data-ids="${ids}">欠席</button><button class="btn accent" data-act="markDone" data-ids="${ids}">実施</button></span>`;
    return `<div class="item dsrow${b.result ? "" : " k2blink"}"><div><div class="t">${esc(name)}</div><div class="s">${what}${b.result ? "" : "・<b style=\"color:var(--lv3)\">未チェック</b>"}</div></div>${st}</div>`;
  }).join("");
  sheet(`<div class="notice-head"><h3>本日の全ての教習が終了しました。<br>一日お疲れ様でした！</h3></div>
    <p style="font-size:13px;color:var(--muted);text-align:center;margin:4px 0 10px">今日の教習（${its.length}件）の実施・欠席のチェックを確認してください。</p>
    <div class="list">${rows}</div>
    ${all ? `<div class="banner ok" style="margin-top:10px">すべての教習にチェックが入っています。</div>` : `<div class="banner warn" style="margin-top:10px"><b>まだチェックが入っていない教習生が${its.length - done}人います。</b><br>赤く点滅している教習生の「実施」か「欠席」を押してください。全部入るまでOKは押せません。</div>`}
    <div class="list" style="margin-top:10px"><button class="btn primary full" data-act="daySumOk" ${all ? "" : "disabled"}>OK</button></div>`, { mid: true, lock: true });
}
// みきわめの教習を「実施」にする時のフォーム（合否・検定日・学科及び効果測定）
// 第1段階の検定日の欄：生年月日を持たせて、18歳の誕生日より前の日を入れた時にすぐ警告する（高校生。依頼者指定）
const ageAttr = s => s.stage === 1 && s.birthDate ? ` data-birth="${esc(s.birthDate)}"` : "";
// 第2段階の検定日の欄：みきわめ合格日から3ヶ月の期限を持たせる（超えたら入れられない。依頼者指定）
const limAttr = (s, passDate) => s.stage === 2 && passDate ? ` data-limit="${karimenExpiryOf(passDate, CFG.kentei2LimitMonths || 3)}"` : "";
const ageOk = el => {
  const lim = el && el.dataset.limit && kentei2LimitNg(el.dataset.limit, el.value);
  if (lim) { toast(lim); dateHint(el); el.focus(); return false; }
  const ng = el && el.dataset.birth && kentei1AgeNg(el.dataset.birth, el.value); return !ng || confirm(`${ng}\n\nこのまま検定日を入れますか？`);
};
function mikiwameSheet(s, it, ids) {
  const r = (n, v, t) => `<label class="radio"><input type="radio" name="${n}" value="${v}"> ${t}</label>`;
  sheet(`<h3>みきわめ（第${s.stage}段階 ${it.no}時限目）</h3>
  <p>${esc(nm(s))}<br>${md(it.date)} ${it.bookings.map(b => b.period).join("・")}限</p>
  <div class="field"><label>みきわめの結果</label><div class="radios">${r("mk_pass", "1", "合格")}${r("mk_pass", "0", "不合格")}</div></div>
  ${s[`kenteiPlan${s.stage}`] ? `<p style="font-size:12px;color:var(--muted);margin:-4px 0 10px">決まっている検定日：${md(s[`kenteiPlan${s.stage}`])}（不合格の時は取り消します）</p>` : ""}
  <div id="mk_kentei" hidden><div class="field"><label for="mk_date">検定日</label><input id="mk_date" type="date" value="${esc(s[`kenteiPlan${s.stage}`] || "")}"${ageAttr(s)}${limAttr(s, it.date)}><div class="agewarn"></div></div>
    <label class="radio" style="margin:-4px 0 12px"><input type="checkbox" id="mk_und"> 検定日は未確定</label></div>
  <div class="field"><label>学科及び効果測定</label><div class="radios">${r("mk_gakka", "1", "終わっている")}${r("mk_gakka", "0", "終わっていない")}</div></div>
  <div class="list"><button class="btn accent full" data-act="mkOk" data-ids="${ids.join(",")}">OK</button><button class="btn full" data-act="close">やめる</button></div>`);
}
// チェックの付け間違いを戻す
async function unmarkResult(b) {
  const group = await pairGroup(b);
  const s = ST(b.token), it = lessonItems(group)[0], was = b.result;
  const batch = writeBatch(db);
  group.forEach(x => batch.update(doc(db, "students", x.token, "bookings", x.id), { result: null, resultAt: null, updatedAt: serverTimestamp() }));
  if (was === "done") {
    const upd = { doneCount: increment(-it.units) };
    if (it.lessonType === "kiken") upd.kikenDone = false;
    if (isHwType(it.lessonType)) upd.hwDone = false;
    const mkey = s && Object.keys(s).find(k => /^mikiwame\d$/.test(k) && s[k] && (s[k].bookingIds || []).some(id => group.some(x => x.id === id)));
    if (mkey) upd[mkey] = null;
    batch.update(doc(db, "students", b.token), upd);
  }
  await batch.commit();
  if (s && was === "done") {
    s.doneCount = (s.doneCount || 0) - it.units; if (it.lessonType === "kiken") s.kikenDone = false; if (isHwType(it.lessonType)) s.hwDone = false;
    Object.keys(s).forEach(k => { if (/^mikiwame\d$/.test(k) && s[k] && (s[k].bookingIds || []).some(id => group.some(x => x.id === id))) s[k] = null; });
  }
  group.forEach(x => { x.result = null; const lb = S.bookings.find(y => y.id === x.id); if (lb) lb.result = null; if (!S.pending.some(y => y.id === x.id)) S.pending.push(lb || x); });
  render(); toast("チェックを取り消しました");
}

// 確定は教習生1人ずつ、さらに小分けにして書き込む（Firestore のルールは、1回のまとめ書き込みで確かめられる回数が20回までのため。
// 担当が十数人を超えると、まとめて書くと「権限がありません」になっていた）。全員うまくいったら、最後に週の確定記録を書く
async function confirmWeek() {
  const drafts = S.bookings.filter(b => b.status === "draft");
  const byStudent = {};
  drafts.forEach(b => { (byStudent[b.token] = byStudent[b.token] || []).push(b); });
  const toks = Object.keys(byStudent), done = [], failed = [];
  sheet(`<h3>確定して通知しています…</h3><p style="font-size:13px;color:var(--muted)">${toks.length}人分。少しお待ちください。</p>`);
  const one = async tok => {
    const list = byStudent[tok].sort((a, b) => a.date.localeCompare(b.date) || a.period - b.period);
    const body = list.slice(0, 3).map(blabel).join("、") + (list.length > 3 ? ` ほか${list.length - 3}件` : "");
    try {
      // 予約は4件ずつ（1件につきルールの確認が3回かかるため、1回の書き込みで20回を超えないように）。通知は最後に
      for (let i = 0; i < list.length; i += 4) {
        const batch = writeBatch(db);
        list.slice(i, i + 4).forEach(b => batch.update(doc(db, "students", tok, "bookings", b.id), { status: "confirmed", updatedAt: serverTimestamp() }));
        await batch.commit();
        list.slice(i, i + 4).forEach(b => b.status = "confirmed");
      }
      const nb = writeBatch(db);
      nb.set(doc(collection(db, "outbox")), outboxData(tok, "weekly", `${md(days()[0])}からの週の予約が決まりました`, body));
      nb.update(doc(db, "students", tok), { lastNotifiedAt: serverTimestamp() });
      await nb.commit();
      list.forEach(b => b.status = "confirmed");
      S.pending.forEach(b => { if (list.some(d => d.id === b.id)) b.status = "confirmed"; });
      const s = ST(tok); if (s) s.lastNotifiedAt = Timestamp.now();
      done.push(tok);
    } catch (e) { failed.push([tok, e]); }
  };
  for (let i = 0; i < toks.length; i += 5) await Promise.all(toks.slice(i, i + 5).map(one));   // 5人ずつ
  if (!failed.length) {
    try { await setDoc(doc(db, "weeks", `${S.uid}_${wid()}`), { instructorUid: S.uid, weekId: wid(), confirmedAt: serverTimestamp() }); S.confirmed = true; }
    catch (e) { failed.push(["", e]); }
  }
  if (done.length) sendNow();
  closeSheet(); render();
  if (!failed.length) return toast(`${done.length}人に通知しました`);
  sheet(`<h3>確定できなかった教習生がいます</h3>
    <p>${done.length}人には通知しました。次の${failed.filter(([t]) => t).length || ""}人は確定できませんでした。</p>
    <div class="banner warn">${failed.map(([t, e]) => `${t ? esc(nm(ST(t)) || t) : "週の確定記録"}：${esc(friendlyError(e))}`).join("<br>")}</div>
    <p style="font-size:13px;color:var(--muted)">もう一度「この週の予約を確定して通知」を押すと、残りの人だけ確定します（通知済みの人に二重には届きません）。続く時は事務所に連絡してください。</p>
    <div class="list"><button class="btn primary full" data-act="close">OK</button></div>`);
}

/* ---------- 画面の切り替え（予約の割り当て／教習生の管理） ---------- */
// 教習生の管理は js/admin.js（data-mode="staff"）が #mng に描く
// 画面の切り替え：assign（予約の管理）／manage（教習生の管理）／settings（設定）
function showView(v, quiet) {
  S.view = v;
  document.getElementById("appWrap").hidden = v !== "assign";
  document.getElementById("mngWrap").hidden = v !== "manage";
  document.getElementById("setWrap").hidden = v !== "settings";
  document.getElementById("ntcWrap").hidden = v !== "notice";
  document.getElementById("offWrap").hidden = v !== "off";
  if (v === "off") renderOff();
  if (v === "notice") renderNoticeTab();
  applyView();
  if (v === "manage") document.dispatchEvent(new Event("mng:open"));
  if (v === "settings") renderSettings();
  if (quiet) return;
  renderNav();
  try { history.replaceState(null, "", v === "assign" ? location.pathname + location.search : "#" + v); } catch (e) { }
  window.scrollTo(0, 0);
}

/* ---------- 画面の切り替えタブ（PCは左端、スマホは画面の下。ログイン中はいつも出す） ---------- */
const ICON = {
  manage: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><circle cx="17.5" cy="9" r="2.5"/><path d="M16 14.6c2.9-.2 5 1.4 5.5 4.4"/></svg>',
  assign: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4.5" width="18" height="16" rx="2.5"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4M7.5 13.5h3M13.5 13.5h3M7.5 17h3"/></svg>',
  off: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4.5" width="18" height="16" rx="2.5"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4M9 13l6 5M15 13l-6 5"/></svg>',
  notice: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 21a2.2 2.2 0 0 0 4 0"/></svg>',
  settings: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/></svg>'
};
const NAV = [["manage", "教習生の管理"], ["off", "予定の登録"], ["assign", "予約の管理"], ["notice", "お知らせ"], ["settings", "設定"]];
function renderNav() {
  const nav = document.getElementById("tabnav"), on = !!(S.uid && S.me);
  document.body.classList.toggle("shell", on); nav.hidden = !on;
  if (!on) { nav.innerHTML = ""; return; }
  nav.innerHTML = `<div class="tn-head"><b>${esc(CFG.schoolName)}</b><small>${esc(S.me.name)} 指導員</small></div>
    <div class="tn-tabs" role="tablist">${NAV.map(([v, t]) => `<button role="tab" aria-selected="${S.view === v}" data-act="view" data-v="${v}">${ICON[v]}<span>${t}</span></button>`).join("")}</div>
    <div class="tn-foot"><a class="linkbtn" href="guide-instructor.html">使い方</a><button class="linkbtn" data-act="logout">ログアウト</button></div>`;
}

/* ---------- お知らせ（これまでに入った新着情報。新しい順） ---------- */
function renderNoticeTab() {
  if (!S.me) return;
  document.getElementById("ntc").innerHTML = `<div class="topbar"><div><h1>お知らせ</h1><small>${esc(S.me.name)} 指導員</small></div></div>
  <section class="panel"><div class="body">${noticeHistoryHtml(`staff_${S.uid}`)}</div></section>`;
}

/* ---------- 設定 ---------- */
const pc = (k, v, cur, t) => `<button class="chip" aria-pressed="${cur === v}" data-act="pref" data-k="${k}" data-v="${v}">${t}</button>`;
function renderSettings() {
  if (!S.me) return;
  const sw = getPref("startweek", "next"), sm = getPref("startmode", "slot"), bo = getPref("balopen", "0");
  document.getElementById("set").innerHTML = `<div class="topbar"><div><h1>設定</h1><small>${esc(S.me.name)} 指導員</small></div></div>
  <section class="panel"><div class="body setpage">
  ${lookSettingsHtml()}
  <div class="setgrp"><h3>予約の管理</h3>
    <div class="setlabel">開いた時に表示する週</div><div class="chips wrapchips">${pc("startweek", "next", sw, "来週")}${pc("startweek", "this", sw, "今週")}</div>
    <div class="setlabel">「今週の割り振り」の一覧</div><div class="chips wrapchips">${pc("balopen", "1", bo, "最初から開いておく")}${pc("balopen", "0", bo, "閉じておく")}</div>
    <p class="setnote">「開いた時」の設定は、次に画面を開いた時から使われます。</p></div>
  <div class="setgrp"><h3>通知・アプリ</h3>${pushStatusHtml()}<div class="list"><button class="btn full" data-act="push">この端末で通知を受け取る</button>${installButton() ? `<div>${installButton()}</div>` : ""}</div>
    <p class="setnote">キャンセル希望や期限が近い教習生のお知らせが届きます。</p></div>
  <div class="setgrp"><h3>アカウント</h3><div class="item"><div><div class="t">${esc(S.me.name)}</div><div class="s">${esc(S.me.email || "")}</div></div><button class="btn" data-act="logout">ログアウト</button></div></div>
  <div class="setgrp"><h3>困った時は</h3><div class="list"><a class="btn full center" style="text-decoration:none" href="guide-instructor.html">使い方を見る</a></div>
    <p class="setnote">${esc(CFG.schoolName)}　電話 <span class="tel">${esc(CFG.schoolTel)}</span></p></div>
  </div></section>`;
}
document.addEventListener("pref:change", e => {
  if (e.detail.k === "balopen") S.balOpen = e.detail.v === "1";
  if (S.view === "settings") renderSettings();
  if (S.uid && S.me) render();
});
onViewChange(() => { if (S.uid && S.me) { render(); if (S.view === "settings") renderSettings(); if (S.view === "off") renderOff(); } });

/* ---------- 操作 ---------- */
document.addEventListener("click", async e => {
  // 一日のまとめ（全部チェックするまで閉じられない）の途中で、ほかのシート（みきわめのフォームなど）を閉じた時は、まとめに戻る
  if (onOverlayClose(e)) { if (S.daySum === dateStr(today()) || S.dayAfter) { const ids = S.dayAfter; S.dayAfter = null; daySummary(ids).catch(noteIndex); } return; }
  const t = e.target.closest("[data-act]"); if (!t) return;
  const a = t.dataset.act;
  try {
    if (a === "login") {
      const em = document.getElementById("em").value.trim(), pw = document.getElementById("pw").value;
      if (!em || !pw) return;
      t.disabled = true;
      try { await signInWithEmailAndPassword(auth, em, pw); } catch (err) { renderLogin("メールアドレスかパスワードが違います。"); }
    }
    else if (a === "logout") { stopWatch(); stopCancelWatch(); await signOut(auth); }
    else if (a === "view") { showView(t.dataset.v); if (t.dataset.v === "assign" && S.uid) await loadWeek(); }
    else if (a === "reload") { await loadWeek(); }
    else if (a === "retry") location.reload();
    else if (a === "wk") { S.week = addDays(S.week, +t.dataset.v); S.pick = null; await loadWeek(); }
    else if (a === "balPick") { if (t.dataset.close) closeSheet(); S.pick = S.pick === t.dataset.s && t.closest(".tray") ? null : t.dataset.s; S.ptype = null; render(); if (S.pick && !t.closest(".tray")) document.querySelector(".gridwrap")?.scrollIntoView({ behavior: "smooth", block: "center" }); }
    else if (a === "unpick") { S.pick = null; render(); }
    else if (a === "mode") { S.mode = t.dataset.v; if (S.mode === "slot") S.pick = null; render(); }
    else if (a === "pick") { S.pick = S.pick === t.dataset.s ? null : t.dataset.s; render(); window.scrollTo({ top: 0, behavior: "smooth" }); }
    else if (a === "unpick") { S.pick = null; S.ptype = null; render(); }
    else if (a === "open") { slotSheet(t.dataset.d, +t.dataset.p); }
    else if (a === "assign") { t.disabled = true; closeSheet(); await assign(t.dataset.s, t.dataset.d, +t.dataset.p); }
    else if (a === "assignPair") { t.disabled = true; closeSheet(); await assignPair(t.dataset.s, t.dataset.d, +t.dataset.p, t.dataset.t || "kiken"); }
    else if (a === "assignPairForce") { t.disabled = true; closeSheet(); await assignPair(t.dataset.s, t.dataset.d, +t.dataset.p, t.dataset.t, true); }
    else if (a === "sheetType") { slotSheet(t.dataset.d, +t.dataset.p, t.dataset.v); }
    else if (a === "pairStart") { slotSheet(t.dataset.d, +t.dataset.p, t.dataset.t || "kiken", +t.dataset.v); }
    else if (a === "ptype") { S.ptype = t.dataset.v || null; render(); }
    else if (a === "gakkaOk") { if (!document.getElementById("gk_chk")?.checked) return; const go = S.gakkaGo; S.gakkaGo = null; t.disabled = true; closeSheet(); if (go) await go(); }
    else if (a === "booked") {
      const b = S.bookings.find(x => x.id === t.dataset.id); const s = ST(b.token);
      const it = itemOf(b);
      const head = `<h3>${label(b.date, b.period)}</h3><p><b>${esc(nm(s))}</b>（第${s ? s.stage : "-"}段階）${it && s ? `・${noText(s, it)}` : ""}${typeName(b) ? `<br>${typeName(b)}${b.pairId ? `（${LEN(b.lessonType)}時限まとめて扱います）` : ""}` : ""}${b.status === "confirmed" ? `<br><span class="tag ${b.ackAt ? "ok" : "wait"}">${b.ackAt ? `教習生が確認済み${b.ackAt.toDate ? `（${md(dateStr(b.ackAt.toDate()))} ${String(b.ackAt.toDate().getHours()).padStart(2, "0")}:${String(b.ackAt.toDate().getMinutes()).padStart(2, "0")}）` : ""}` : "教習生はまだ確認していません"}</span>` : ""}`;
      if (b.result) {
        sheet(`${head}<br><span class="tag ${b.result === "done" ? "ok" : "wait"}">${b.result === "done" ? "実施済み" : "欠席"}</span></p>
        <div class="list"><button class="btn full" data-act="unmark" data-id="${b.id}">チェックを取り消す（付け間違いの時）</button><button class="btn full" data-act="close">閉じる</button></div>`);
      } else {
        sheet(`${head}<br><span style="font-size:13px;color:var(--muted)">${b.status === "draft" ? "まだ確定していません。" : "教習生に通知済みです。取り消すと自動で通知されます。"}</span></p>
        ${b.subUid ? `<div class="banner info" style="margin-top:0"><b>${esc(b.subName)} 指導員に依頼しています。</b><br><span style="font-size:12px">この時限には、別の教習生を入れることもできます。</span></div>` : ""}
        <div class="list">${isPast(b.date) ? "" : b.subUid ? `<button class="btn full" data-act="undelegate" data-id="${b.id}">依頼をやめる（自分で教える）</button><button class="btn full" data-act="open" data-d="${b.date}" data-p="${b.period}">この時限に別の教習生を入れる</button>` : `<button class="btn primary full" data-act="delegate" data-id="${b.id}">他の人に依頼する</button>`}${joinBtn(b)}<button class="btn full" data-act="swap" data-id="${b.id}">別の教習生に変える</button><button class="btn accent full" data-act="unbook" data-id="${b.id}">この予約を取り消す</button><button class="btn full" data-act="close">閉じる</button></div>`);
      }
    }
    else if (a === "delegate") {
      // この予約（危険予測・高速教習は組ごと）を、その時間に空いているほかの指導員に頼む
      const b = S.bookings.find(x => x.id === t.dataset.id), s = ST(b.token), group = await pairGroup(b), ps = group.map(x => x.period);
      sheet(`<h3>他の人に依頼する</h3><p>探しています…</p>`);
      const rows = [];
      try {
      const ins = (await getDocs(collection(db, "instructors"))).docs.map(d => ({ uid: d.id, ...d.data() })).filter(i => i.uid !== S.uid);
      for (const i of ins) {
        const od = await getDoc(doc(db, "offs", `${i.uid}_${b.date.slice(0, 7)}`)), off = new Set(od.exists() ? od.data().slots || [] : []);
        const day = parseDate(b.date).getDate();
        const own = (await getDocs(query(collectionGroup(db, "bookings"), where("instructorUid", "==", i.uid), where("date", "==", b.date)))).docs.map(d => d.data()).filter(x => x.status !== "cancelled" && !x.subUid);
        const sub = (await getDocs(query(collectionGroup(db, "bookings"), where("subUid", "==", i.uid), where("date", "==", b.date)))).docs.map(d => d.data()).filter(x => x.status !== "cancelled");
        const why = ps.some(q => off.has(slotKey(day, q))) ? "予定（✕）あり" : ps.some(q => own.some(x => x.period === q) || sub.some(x => x.period === q)) ? "ほかの予約あり" : "";
        rows.push(`<div class="item"><div><div class="t">${esc(i.name)} 指導員</div><div class="s" style="${why ? "color:var(--orange)" : ""}">${why || "空いています"}</div></div><button class="btn accent" data-act="delegateTo" data-id="${b.id}" data-u="${i.uid}" data-n="${esc(i.name)}" ${why ? "disabled" : ""}>依頼する</button></div>`);
      }
      } catch (e) { closeSheet(); noteIndex(e); render(); return toast(friendlyError(e)); }
      sheet(`<h3>他の人に依頼する</h3><p>${esc(nm(s))}<br>${md(b.date)} ${ps.join("・")}限${typeName(b) ? `（${typeName(b)}）` : ""}</p>
        <p style="font-size:12px;color:var(--muted);margin-top:0">依頼した時限は、相手の指導員のマス目に「（あなたの名字）依頼」の印付きで出ます。担当（進み具合・実施のチェックなど）は今まで通りです。</p>
        <div class="list">${rows.join("") || '<div class="hist"><div>ほかの指導員が登録されていません。</div></div>'}</div><button class="btn full" style="margin-top:10px" data-act="close">閉じる</button>`);
    }
    else if (a === "delegateTo" || a === "undelegate") {
      const b = S.bookings.find(x => x.id === t.dataset.id), group = await pairGroup(b), on = a === "delegateTo";
      const upd = on ? { subUid: t.dataset.u, subName: t.dataset.n, subFrom: S.uid, subFromName: S.me.name, subStudent: nm(ST(b.token)) } : { subUid: null, subName: null, subFrom: null, subFromName: null, subStudent: null };
      if (!on && group.some(x => bookAt(x.date, x.period))) return toast("この時限には、すでに別の教習生が入っています。先にそちらを動かしてください");
      t.disabled = true;
      for (const x of group) await updateDoc(doc(db, "students", x.token, "bookings", x.id), { ...upd, updatedAt: serverTimestamp() });
      S.bookings.forEach(x => { if (group.some(g => g.id === x.id)) Object.assign(x, upd); });
      closeSheet(); render(); toast(on ? `${t.dataset.n} 指導員に依頼しました` : "依頼をやめました");
    }
    else if (a === "subInfo") {
      const b = S.subs.find(x => x.id === t.dataset.id);
      sheet(`<h3>${label(b.date, b.period)}　依頼された教習</h3><p><b>${esc(b.subStudent || "")}</b><br>この教習生は、<b>${esc(b.subFromName || "")}さんからの依頼</b>です。${typeName(b) ? `<br>${typeName(b)}` : ""}</p>
        <p style="font-size:13px;color:var(--muted)">実施・欠席のチェックは、担当の指導員がします。</p><div class="list"><button class="btn full" data-act="close">閉じる</button></div>`);
    }
    else if (a === "pastCheck") {
      // 過ぎた日の予約：実施・欠席のチェック（と付け間違いの取り消し）だけ
      const b = S.bookings.find(x => x.id === t.dataset.id), s = ST(b.token);
      const ids = S.pending.filter(x => x.token === b.token && (b.pairId ? x.pairId === b.pairId : x.id === b.id)).map(x => x.id);
      const head = `<h3>${label(b.date, b.period)}</h3><p><b>${esc(nm(s))}</b>${typeName(b) ? `<br>${typeName(b)}${b.pairId ? `（${LEN(b.lessonType)}時限まとめて扱います）` : ""}` : ""}<br><span style="font-size:13px;color:var(--muted)">過ぎた日の予約は、実施・欠席のチェックだけできます。</span></p>`;
      if (b.result) sheet(`${head}<p><span class="tag ${b.result === "done" ? "ok" : "wait"}">${b.result === "done" ? "実施済み" : "欠席"}</span></p>
        <div class="list"><button class="btn full" data-act="unmark" data-id="${b.id}">チェックを取り消す（付け間違いの時）</button><button class="btn full" data-act="close">閉じる</button></div>`);
      else if (b.status !== "confirmed" || !ids.length) sheet(`${head}<p>確定されなかった予約のため、チェックはできません。</p><div class="list"><button class="btn full" data-act="close">閉じる</button></div>`);
      else sheet(`${head}<p style="font-size:13px">教習生が来たら「実施」、来なかったら「欠席」を押してください（欠席は教習生に通知されます）。</p>
        <div class="tools"><button class="btn" data-act="markAbsent" data-ids="${ids.join(",")}">欠席</button><button class="btn accent" data-act="markDone" data-ids="${ids.join(",")}">実施</button></div>
        <div class="list" style="margin-top:10px"><button class="btn full" data-act="close">閉じる</button></div>`);
    }
    else if (a === "pastMulti") {
      const bs = bookingsAt(t.dataset.d, +t.dataset.p);
      sheet(`<h3>${label(t.dataset.d, +t.dataset.p)}　${PT(bs[0].lessonType).label}（${bs.length}人）</h3><p style="font-size:13px;color:var(--muted);margin-top:0">名前を押すと、実施・欠席のチェックができます。</p>
        <div class="list">${bs.map(x => { const s = ST(x.token); return `<button class="item" style="width:100%;text-align:left;font:inherit;color:inherit;background:none" data-act="pastCheck" data-id="${x.id}"><div><div class="t">${esc(nm(s) || "?")}</div><div class="s">${x.result === "done" ? "実施" : x.result === "absent" ? "欠席" : "チェック前"}</div></div></button>`; }).join("")}</div>
        <div class="list" style="margin-top:10px"><button class="btn full" data-act="close">閉じる</button></div>`);
    }
    else if (a === "bookedMulti") {
      const ds = t.dataset.d, p = +t.dataset.p, bs = bookingsAt(ds, p);
      sheet(`<h3>${label(ds, p)}　${bs.some(b => b.subUid) ? "この時限の予約" : !bs[0].lessonType ? MULTI().label : PT(bs[0].lessonType).label}（${bs.length}人）</h3><p style="font-size:13px;color:var(--muted);margin-top:0">名前を押すと、その教習生の予約の詳細（取り消し・変更）を開きます。</p>
        <div class="list">${bs.map(x => { const s = ST(x.token); return `<button class="item" style="width:100%;text-align:left;font:inherit;color:inherit;background:none" data-act="booked" data-id="${x.id}"><div><div class="t">${esc(nm(s) || "?")}</div><div class="s">${x.status === "draft" ? "未確定" : acked(x) ? "確認済" : "通知済み"}</div></div></button>`; }).join("")}</div>
        <div class="list" style="margin-top:10px">${joinBtn(bs[0])}<button class="btn full" data-act="close">閉じる</button></div>`);
    }
    else if (a === "groupJoin") { slotSheet(t.dataset.d, +t.dataset.p, t.dataset.t, +t.dataset.p); }
    else if (a === "unbook") { closeSheet(); const b = S.bookings.find(x => x.id === t.dataset.id); await removeBooking(b, "remove"); render(); toast("取り消しました"); }
    else if (a === "swap") { closeSheet(); const b = S.bookings.find(x => x.id === t.dataset.id); await removeBooking(b, "remove"); render(); slotSheet(b.date, b.period, b.lessonType || "normal"); }
    else if (a === "offWk") { S.offWeek = addDays(S.offWeek, +t.dataset.v); await renderOff(); }
    else if (a === "offCell" || a === "offDay") {
      // 確認なしで、押すたびに✕を付ける／外す（依頼者指定）。「全部」は、全部✕ならすべて外し、そうでなければすべて✕
      const ds = t.dataset.d, ym = ds.slice(0, 7), set = S.off[ym], d = parseDate(ds).getDate();
      if (ds < dateStr(today())) return;
      if (a === "offCell") { const k = slotKey(d, +t.dataset.p); set.has(k) ? set.delete(k) : set.add(k); }
      else { const ks = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(p => slotKey(d, p)), all = ks.every(k => set.has(k)); ks.forEach(k => all ? set.delete(k) : set.add(k)); }
      const wrap = document.querySelector("#off .gridwrap"), sl = wrap ? wrap.scrollLeft : 0;
      await renderOff(); saveOff(ym);
      const w2 = document.querySelector("#off .gridwrap"); if (w2) w2.scrollLeft = sl;
    }
    else if (a === "offToAssign") {
      // この週の予約の管理を開いて、未確定なら自動で割り振る
      S.week = S.offWeek; showView("assign"); await loadWeek();
      if (!S.confirmed && confirm("この週の空いている枠に、ルールどおり自動で予約を入れます（未確定で入ります。確定するまで教習生には通知されません）。よろしいですか？")) await autoAssign();
    }
    else if (a === "kenteiPass") {
      const st = ST(t.dataset.s), mk = st[`mikiwame${st.stage}`];
      sheet(st.stage === 1 ? `<h3>修了検定 合格</h3><p>${esc(nm(st))}（検定日 ${md(mk.kenteiDate)}）</p>
        <div class="field"><label for="kp_date">仮免交付日</label><input id="kp_date" type="date" value="${esc(mk.kenteiDate)}"></div>
        <p style="font-size:13px;color:var(--muted)">第2段階に進みます。時限数は0から数え直し、仮免期限日は交付日から自動で入ります。</p>
        <div class="list"><button class="btn accent full" data-act="kpOk" data-s="${st.token}">OK</button><button class="btn full" data-act="close">やめる</button></div>`
        : `<h3>卒業検定 合格</h3><p>${esc(nm(st))}（検定日 ${md(mk.kenteiDate)}）</p>
        <p style="font-size:13px;color:var(--muted)">卒業として記録し、担当の教習生の一覧から外します（「教習生の管理」には「卒業」で残ります）。</p>
        <div class="list"><button class="btn accent full" data-act="kpOk" data-s="${st.token}">OK</button><button class="btn full" data-act="close">やめる</button></div>`);
    }
    else if (a === "kpOk") {
      const st = ST(t.dataset.s), key = `mikiwame${st.stage}`, mk = st[key];
      let upd;
      if (st.stage === 1) {
        const d = document.getElementById("kp_date").value;
        if (!d) return toast("仮免交付日を入れてください");
        upd = { stage: 2, priorDone: 0, doneCount: 0, kikenDone: false, hwDone: false, karimenIssued: d, karimenExpiry: karimenExpiryOf(d), [key]: { ...mk, kenteiResult: "pass" } };
      } else upd = { active: false, graduatedOn: mk.kenteiDate, [key]: { ...mk, kenteiResult: "pass" } };
      t.disabled = true;
      await updateDoc(doc(db, "students", st.token), upd);
      // 検定日以降に入っている（まだチェックしていない）予約：修了検定の合格なら第2段階の1時限目からに付け替える。
      // 卒業検定の合格なら取り消す（卒業なので教習生への通知はしない）（依頼者指定）
      let moved = 0;
      if (mk.kenteiDate) {
        const bs = (await getDocs(collection(db, "students", st.token, "bookings"))).docs.filter(x => { const b = x.data(); return b.date >= mk.kenteiDate && b.status !== "cancelled" && !b.result && b.instructorUid === S.uid; });
        const batch = writeBatch(db);
        bs.forEach(x => st.stage === 1 ? batch.update(x.ref, { stage: 2, updatedAt: serverTimestamp() })
          : x.data().status === "draft" ? batch.delete(x.ref) : batch.update(x.ref, { status: "cancelled", cancelRequested: false, updatedAt: serverTimestamp() }));
        if (bs.length) await batch.commit();
        const ids = new Set(bs.map(x => x.id)); moved = ids.size;
        if (st.stage === 1) [...S.bookings, ...S.pending].forEach(b => { if (ids.has(b.id)) b.stage = 2; });
        else { S.bookings = S.bookings.filter(b => !ids.has(b.id)); S.pending = S.pending.filter(b => !ids.has(b.id)); }
      }
      Object.assign(st, upd);
      if (st.active === false) S.students = S.students.filter(x => x.token !== st.token);
      closeSheet(); render(); toast(st.active === false ? `${nm(st)}の卒業を記録しました${moved ? `（検定日以降の予約${moved}件を取り消しました）` : ""}` : `${nm(st)}は第2段階に進みました${moved ? `（検定日以降の予約${moved}件は第2段階の1時限目からになります）` : ""}`);
    }
    else if (a === "kenteiFail") {
      const st = ST(t.dataset.s), mk = st[`mikiwame${st.stage}`];
      sheet(`<h3>${KN(st)} 不合格</h3><p>${esc(nm(st))}（検定日 ${md(mk.kenteiDate)}）</p>
        <div class="field"><label for="kf_date">次の検定日</label><input id="kf_date" type="date"${ageAttr(st)}${limAttr(st, mk.date)}><div class="agewarn"></div></div>
        <label class="radio" style="margin:-4px 0 12px"><input type="checkbox" id="kf_und"> 次の検定日は未確定</label>
        <div class="list"><button class="btn accent full" data-act="kfOk" data-s="${st.token}">OK</button><button class="btn full" data-act="close">やめる</button></div>`);
    }
    else if (a === "kfOk") {
      const st = ST(t.dataset.s), key = `mikiwame${st.stage}`, mk = st[key];
      const d = document.getElementById("kf_date").value, und = document.getElementById("kf_und").checked;
      if (!d && !und) return toast("次の検定日を入れるか、「未確定」にチェックしてください");
      if (d && d <= mk.kenteiDate) return toast("次の検定日は、今回の検定日より後の日にしてください");
      if (!und && !ageOk(document.getElementById("kf_date"))) return;
      const upd = { [key]: { ...mk, kenteiDate: und ? null : d, kenteiUndecided: und, kenteiFails: [...(mk.kenteiFails || []), mk.kenteiDate] } };
      t.disabled = true;
      await updateDoc(doc(db, "students", st.token), upd);
      Object.assign(st, upd); closeSheet(); render(); toast(`${nm(st)}の${KN(st)}を不合格として記録しました`);
    }
    else if (a === "autoAssign") {
      // もう一度押した時：未確定の予約を消して組み直すか、今の予約に足すかを選ぶ（依頼者と確認）
      // 手で途中まで入れてから押した時は「入れた予約はそのままで、残りを自動で」を一番に出す（2026-11-20 依頼者指定）
      if (S.bookings.some(b => b.status === "draft" && !b.result)) sheet(`<h3>この週を自動で割り振る</h3><p>この週には、もう未確定の予約が入っています。</p>
        <div class="list"><button class="btn primary full" data-act="autoAdd">入っている予約はそのままで、残りを自動で入れる</button>
        <p style="font-size:12px;color:var(--muted);margin:0 0 6px">手で入れた予約は動かさず、その続きから、足りない分だけ入れます。</p>
        <button class="btn full" data-act="autoRedo">未確定の予約を全部消して、最初から組み直す</button>
        <p style="font-size:12px;color:var(--lv3);margin:0 0 6px">こちらは手で入れた未確定の予約も消えます（確定済みの予約はそのままです）。</p>
        <button class="btn full" data-act="close">やめる</button></div>`);
      else if (confirm("この週の空いている枠に、ルールどおり自動で予約を入れます（未確定で入ります。確定するまで教習生には通知されません）。よろしいですか？")) await autoAssign();
    }
    else if (a === "autoAdd") { closeSheet(); await autoAssign(); }
    else if (a === "autoRedo") {
      t.disabled = true;
      const drafts = S.bookings.filter(b => b.status === "draft" && !b.result);
      for (const b of drafts) await deleteDoc(doc(db, "students", b.token, "bookings", b.id));
      const ids = new Set(drafts.map(b => b.id));
      S.bookings = S.bookings.filter(b => !ids.has(b.id)); S.pending = S.pending.filter(b => !ids.has(b.id)); S.gkList = [];
      closeSheet(); await autoAssign();
    }
    else if (a === "gkList") gkListSheet();
    else if (a === "gkAsk") gkAskSheet(+t.dataset.i, !!t.dataset.seq);
    else if (a === "gkYes" || a === "gkNo") {
      if (a === "gkYes" && !document.getElementById("gk_chk")?.checked) return;
      const L = gkNow(), i = +t.dataset.i, x = L[i], seq = !!t.dataset.seq; if (!x) return gkListSheet();
      t.disabled = true;
      if (a === "gkYes") await gkPlace(x);
      S.gkList = S.gkList.filter(y => y !== x); render();
      if (seq && gkNow().length) gkAskSheet(Math.min(i, gkNow().length - 1), true); else gkListSheet();
    }
    else if (a === "confirm") { t.disabled = true; await confirmWeek(); }
    else if (a === "markDone" || a === "markAbsent") {
      const ids = t.dataset.ids.split(",");
      if (a === "markAbsent" && !confirm("欠席として記録し、教習生に通知します。よろしいですか？")) return;
      if (a === "markDone") {
        const s = ST(S.pending.find(b => b.id === ids[0])?.token), it = s && planOf(s).items.find(x => x.bookings.some(b => b.id === ids[0]));
        // 欠席などで危険予測・高速教習の順番がずれたままなら、実施にする前に警告する（依頼者指定）
        const ng = s && it && orderNg(s, it);
        if (ng && !confirm(`${nm(s)}の教習の順番がずれています。\n${ng}\n\nこのまま実施にしますか？`)) return;
        if (it && isMikiwame(s, it)) return mikiwameSheet(s, it, ids);
      }
      t.disabled = true; closeSheet(); await markResult(ids, a === "markDone" ? "done" : "absent");
    }
    else if (a === "mkOk") {
      const val = n => (document.querySelector(`input[name="${n}"]:checked`) || {}).value;
      const pass = val("mk_pass"), gakka = val("mk_gakka");
      const date = document.getElementById("mk_date").value, und = document.getElementById("mk_und").checked;
      if (!pass) return toast("みきわめの結果を選んでください");
      if (pass === "1" && !date && !und) return toast("検定日を入れるか、「未確定」にチェックしてください");
      if (!gakka) return toast("学科及び効果測定が終わっているか選んでください");
      if (pass === "1" && !und && !ageOk(document.getElementById("mk_date"))) return;
      const mk = { passed: pass === "1", kenteiDate: pass === "1" && !und ? date : null, kenteiUndecided: pass === "1" && und, gakkaDone: gakka === "1" };
      t.disabled = true; closeSheet(); await markResult(t.dataset.ids.split(","), "done", mk);
    }
    else if (a === "daySumOk") { S.daySum = null; closeSheet(); render(); }
    else if (a === "unmark") { closeSheet(); await unmarkResult(S.bookings.find(x => x.id === t.dataset.id)); }
    else if (a === "approve") {
      const b = S.cancelReqs.find(x => x.id === t.dataset.id); t.disabled = true;
      await removeBooking(b, "approve"); render(); toast("キャンセルを承認しました");
    }
    else if (a === "reject") {
      const b = S.cancelReqs.find(x => x.id === t.dataset.id); t.disabled = true;
      const group = await pairGroup(b), ids = group.map(x => x.id);
      for (const x of group) await updateDoc(doc(db, "students", x.token, "bookings", x.id), { cancelRequested: false, updatedAt: serverTimestamp() });
      await notifyStudent(b.token, "cancelRejected", "キャンセル希望についてのお知らせ", `${md(b.date)} ${group.map(x => x.period).join("・")}限 は予約のままです。詳しくは学園までお問い合わせください。`);
      S.cancelReqs = S.cancelReqs.filter(x => !ids.includes(x.id));
      S.bookings.forEach(x => { if (ids.includes(x.id)) x.cancelRequested = false; });
      render(); toast("却下を通知しました");
    }
    else if (a === "renotify") { await notifyStudent(t.dataset.s, "reminder", "予約の確認をお願いします", "アプリを開いて「確認しました」を押してください。"); render(); toast("再通知しました"); }
    else if (a === "renotifyAll") {
      const un = S.students.filter(s => weekCount(s.token) > 0 && unacked(s)); t.disabled = true;
      for (const s of un) await notifyStudent(s.token, "reminder", "予約の確認をお願いします", "アプリを開いて「確認しました」を押してください。");
      render(); toast(`${un.length}人に再通知しました`);
    }
    else if (a === "push") {
      const r = await enablePush(async tok => {
        const cur = S.me.fcmTokens || [];
        if (cur.includes(tok)) return;
        const next = [...cur, tok].slice(-CFG.maxFcmTokens);
        await updateDoc(doc(db, "instructors", S.uid), { fcmTokens: next }); S.me.fcmTokens = next;
      });
      toast(r.ok ? "キャンセル希望などの通知を受け取れるようになりました" : pushReasonText(r.reason));
      if (S.view === "settings") renderSettings();
    }
  } catch (err) { toast(friendlyError(err)); render(); }
});
// 「今週の割り振り」を開いたかどうかを覚えておく（描き直しても閉じないように）
document.addEventListener("toggle", e => { if (e.target.classList && e.target.classList.contains("bal")) S.balOpen = e.target.open; }, true);
// 検定日を入れた瞬間に、欄の下へ赤字で出す（第1段階は18歳の誕生日、第2段階はみきわめ合格日から3ヶ月）
function dateHint(el) {
  const w = el.parentElement.querySelector(".agewarn");
  const ng = (el.dataset.limit && kentei2LimitNg(el.dataset.limit, el.value)) || (el.dataset.birth && kentei1AgeNg(el.dataset.birth, el.value)) || "";
  if (w) w.innerHTML = ng ? `<p style="color:var(--lv3);font-size:13px;font-weight:700;margin:6px 0 0">⚠ ${esc(ng)}</p>` : "";
  if (ng) toast(ng);
}
// みきわめのフォーム：合格の時だけ検定日を出す。「未確定」なら日付は入れない
document.addEventListener("change", e => {
  if (e.target.name === "mk_pass") document.getElementById("mk_kentei").hidden = e.target.value !== "1";
  if (e.target.dataset && (e.target.dataset.birth || e.target.dataset.limit)) dateHint(e.target);
  if (e.target.id === "gk_chk") document.getElementById("gk_ok").disabled = !e.target.checked;
  if (e.target.id === "kf_und") { const d = document.getElementById("kf_date"); d.disabled = e.target.checked; if (e.target.checked) d.value = ""; }
  if (e.target.id === "mk_und") { const d = document.getElementById("mk_date"); d.disabled = e.target.checked; if (e.target.checked) d.value = ""; }
});
document.addEventListener("keydown", e => { if (e.key === "Enter" && e.target.id === "pw") document.querySelector('[data-act="login"]').click(); });
// 手元の確認用（デモの時だけ）：ルール判定を外から呼べるようにする
if (DEMO) self.__t = { gkListSheet, S, evaluate, evaluatePair, specialTypes, assign, assignPair, removeBooking, days, render, loadWeek, confirmWeek, markResult, planOf, pendingOf, weekCount, autoAssign, itemOf, eff, moveEval, stOf, studentInfo, moveBookingT: moveBooking };
