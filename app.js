// 自動発信の操作アプリ。API は sales-dialer-20261203 の /api/…。
// ログインは招待コードで行い、端末ごとのログイン（x-session）をこの端末にだけ保存する。
"use strict";
const API = "https://vtgezvogsxcovaerercv.supabase.co/functions/v1/sales-dialer-20261203/api";
const SESSION_NAME = "salesDialerSession";
const $ = (id) => document.getElementById(id);

const store = {
  get() { try { return localStorage.getItem(SESSION_NAME) || ""; } catch { return ""; } },
  set(v) { try { localStorage.setItem(SESSION_NAME, v); } catch { /* 保存できない端末 */ } },
  clear() { try { localStorage.removeItem(SESSION_NAME); } catch { /* */ } },
};
let session = store.get();
let auto = false;
let state = null;
let dialing = false;
let lastDialAt = 0;
let tab = "call";

const ERRORS = {
  UNAUTHORIZED: "ログインが切れました。招待コードでログインし直してください。",
  BAD_CODE: "招待コードが違うか、期限が切れています（コードは1回だけ・3日間有効）。仲間に出し直してもらってください。",
  NO_PHONE: "先に、あなたの携帯番号を入れてください。",
  OUT_OF_HOURS: "かける時間帯の外です。",
  BUSY: "いまの通話が終わるのを待っています。",
  RESULT_FIRST: "先に、いまの相手の結果を押してください。",
  DAILY_CAP: "今日の上限に達しました。",
  AGENT_ABSENT: "待機室にいません。「待機室に入る」で 050 にかけてください。",
  NO_TEST_TARGET: "試験モードです。許可した番号で、いまかけられる相手がいません。",
  LIST_EMPTY: "名簿に、いまかけられる相手がいません。",
  TWILIO_ERROR: "電話会社とのやりとりでエラーが出ました。",
  DB_ERROR: "名簿の読み書きでエラーが出ました。",
  BAD_PHONE: "電話番号の形が違います（日本の番号だけ。050 は入れられません）。",
  PHONE_TAKEN: "その携帯番号は、ほかのメンバーが使っています。",
  BAD_NAME: "名前を入れてください。",
  SELF: "自分自身を止めたり、削除したりはできません。",
  INACTIVE: "止めているメンバーです。先に「戻す」を押してください。",
  STILL_ACTIVE: "削除できるのは止めたメンバーだけです。先に「止める」を押してください。",
  BAD_SETTINGS: "設定の数字が正しくありません。",
  APP_NOT_CONFIGURED: "サーバー側の設定がまだです。",
  NO_AI: "AI の鍵がまだ設定されていません（サーバー側の設定）。",
  BAD_TALK: "台本の欄が空いているか、長すぎます。",
  AI_LIMIT: "AI の試しを使いすぎています。1時間ほど待ってください。",
  AI_BUSY: "AI が混み合っています。少し待ってからもう一度。",
  AI_KEY: "AI の鍵が正しくありません（サーバー側の設定）。",
  AI_REFUSED: "AI がこの内容には答えられないと返しました。台本を見直してください。",
  AI_FAILED: "AI の返事を受け取れませんでした。もう一度押してください。",
};
// 自動発信を止める理由（待っても解決しないもの）
const STOP_ON = new Set(["UNAUTHORIZED", "NO_PHONE", "OUT_OF_HOURS", "DAILY_CAP", "NO_TEST_TARGET",
  "LIST_EMPTY", "TWILIO_ERROR", "DB_ERROR", "APP_NOT_CONFIGURED"]);

async function call(path, body, raw = false) {
  const res = await fetch(API + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "x-session": session, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (raw && res.ok) return await res.text();
  let data = {};
  try { data = await res.json(); } catch { /* */ }
  if (!res.ok) {
    const e = Object.assign(new Error(data.error || "HTTP_" + res.status), { code: data.error });
    if (e.code === "UNAUTHORIZED") signedOut();
    throw e;
  }
  return data;
}
const errText = (e, fallback) => ERRORS[e.code] || fallback;

function message(text, error = false, id = "msg") {
  const el = $(id);
  el.textContent = text;
  el.classList.toggle("err", error);
}

function chip(text, cls) {
  const s = document.createElement("span");
  s.className = "chip " + (cls || "");
  s.textContent = text;
  return s;
}
const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};

// ---- アプリ（iPhone・Android）の機能。ブラウザで開いたときは代わりの方法で ----
const native = (msg) => {
  const h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.native;
  if (h) { h.postMessage(msg); return true; }
  const a = window.SalesDialerAndroid;
  if (a && a.post) { a.post(JSON.stringify(msg)); return true; }
  return false;
};
// ブラウザで、マウスで操作している（＝PC）とき。アプリの中では false
const IS_PC = !(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.native) &&
  !window.SalesDialerAndroid && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
function copyText(text) {
  if (native({ action: "copy", text })) return Promise.resolve();
  return navigator.clipboard.writeText(text);
}
function shareFile(name, text) {
  if (native({ action: "share", name, text })) return;
  const a = el("a", { href: URL.createObjectURL(new Blob([text], { type: "text/csv" })), download: name });
  a.click();
}

// ---- 画面の切り替え ----
function signedOut() {
  session = ""; store.clear(); auto = false; state = null;
  $("appView").classList.add("hidden");
  $("loginView").classList.remove("hidden");
}
function showApp() {
  $("loginView").classList.add("hidden");
  $("appView").classList.remove("hidden");
}
for (const b of document.querySelectorAll("#tabs button")) {
  b.addEventListener("click", () => {
    tab = b.dataset.tab;
    for (const x of document.querySelectorAll("#tabs button")) x.classList.toggle("on", x === b);
    $("callView").classList.toggle("hidden", tab !== "call");
    $("adminView").classList.toggle("hidden", tab !== "admin");
    $("aiView").classList.toggle("hidden", tab !== "ai");
    if (tab === "admin") loadAdmin();
  });
}

// ---- ログイン ----
$("loginBtn").addEventListener("click", async () => {
  const code = $("code").value.trim();
  if (!code) return;
  $("loginBtn").disabled = true;
  try {
    const r = await fetch(API + "/login", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(), { code: data.error });
    session = data.token; store.set(session);
    $("code").value = ""; message("", false, "loginMsg");
    showApp(); refresh();
  } catch (e) {
    message(errText(e, "ログインできませんでした。電波を確かめてください。"), true, "loginMsg");
  } finally {
    $("loginBtn").disabled = false;
  }
});
$("logout").addEventListener("click", async () => {
  if (!confirm("この端末からログアウトします。もう一度入るには、新しい招待コードが要ります。")) return;
  try { await call("/logout", {}); } catch { /* */ }
  signedOut();
});

// ---- 発信の画面 ----
const STATUS_TEXT = {
  dialing: "発信しています…", queued: "発信しています…", initiated: "発信しています…",
  ringing: "呼び出し中…", "in-progress": "つながりました", answered: "つながりました",
  completed: "通話が終わりました", busy: "話し中でした", "no-answer": "出ませんでした",
  failed: "かかりませんでした", canceled: "取り消しました",
};

let phoneEditing = false;
function render() {
  const chips = $("chips");
  chips.replaceChildren();
  if (!state) { chips.append(chip("つながっていません", "ng")); return; }
  $("tenantName").textContent = state.tenant || "自動発信";
  $("who").textContent = state.me.name;
  $("adminTab").classList.remove("hidden"); // 役割の区別なし：全員に管理タブを出す
  $("phoneCard").classList.toggle("hidden", state.me.hasPhone && !phoneEditing);

  if (state.testOnly) chips.append(chip("試験モード", "warn"));
  chips.append(state.agentPresent === true ? chip("待機室：いる", "ok")
    : state.agentPresent === false ? chip("待機室：いない", "ng") : chip("待機室：不明", "warn"));
  chips.append(state.withinHours ? chip("時間内（" + state.hours + "時）", "ok")
    : chip("時間外（" + state.hours + "時）", "ng"));
  chips.append(chip("今日 " + state.today + " / " + state.cap + " 件"));
  chips.append(chip("名簿の残り " + state.remaining + " 件"));

  const room = $("room");
  room.classList.toggle("hidden",
    !state.me.hasPhone || !state.roomNumber || state.agentPresent === true);
  if (state.roomNumber) {
    if (IS_PC) {
      // PC は電話をかけられないので、スマホからかける番号を出す
      room.removeAttribute("href");
      room.textContent = "待機室へは、スマホから " + state.roomNumber.replace(/^\+81/, "0") + " に電話して入ってください";
    } else {
      room.href = "tel:" + state.roomNumber;
    }
  }
  const c = state.call;
  $("noCall").classList.toggle("hidden", !!c);
  $("callInfo").classList.toggle("hidden", !c);
  const human = c && c.answeredBy === "human";
  $("results").classList.toggle("hidden", !(c && (c.needsResult || human)));
  if (c) {
    const ct = c.contact || {};
    $("company").textContent = ct.company || "（会社名なし）";
    $("person").textContent = ct.person ? ct.person + " 様" : "";
    $("phone").textContent = ct.phone ? ct.phone.replace(/^\+81/, "0") : "";
    $("phone").href = ct.phone ? "tel:" + ct.phone : "#";
    $("memo").textContent = (ct.memo || "") + (ct.attempts > 1 ? "\n" + ct.attempts + " 回目" : "");
    let st = STATUS_TEXT[c.status] || c.status;
    if (c.answeredBy && c.answeredBy !== "human") st = "留守電でした";
    else if (human && !c.needsResult) st = "通話中";
    if (c.needsResult) st = "通話が終わりました。結果を押してください。";
    $("callStatus").textContent = st;
    $("hangup").classList.toggle("hidden", c.needsResult);
  }
  $("auto").textContent = auto ? "自動発信を止める" : "自動発信を始める";
  $("auto").classList.toggle("stop", auto);
}

let refreshing = false;
async function refresh() {
  if (!session || refreshing) return;
  refreshing = true;
  try {
    try {
      state = await call("/state");
      showApp();
    } catch (e) {
      state = null;
      if (!session) return;
      message(errText(e, "サーバーにつながりません。"), true);
    }
    render();
    if (state) await maybeDial();
  } finally {
    refreshing = false;
  }
}

function stopAuto() { auto = false; render(); }

async function maybeDial() {
  if (!auto || dialing || !state) return;
  if (state.call) return; // 通話中・結果待ちのあいだはかけない
  if (Date.now() - lastDialAt < 3000) return; // 次の相手まで少し間をあける
  if (state.agentPresent !== true) {
    // 待機室の電話を切ったら、自動発信も止める
    message(ERRORS.AGENT_ABSENT, true);
    stopAuto();
    return;
  }
  dialing = true;
  try {
    const r = await call("/dial", {});
    lastDialAt = Date.now();
    message((r.company || "次の相手") + " にかけています。");
  } catch (e) {
    lastDialAt = Date.now();
    message(errText(e, "発信できませんでした。"), true);
    if (STOP_ON.has(e.code)) stopAuto();
  } finally {
    dialing = false;
  }
}

$("auto").addEventListener("click", async () => {
  auto = !auto;
  message(auto ? "自動発信を始めました。" : "自動発信を止めました。いまの通話はそのまま続きます。");
  render();
  if (auto) { lastDialAt = 0; await refresh(); }
});

$("hangup").addEventListener("click", async () => {
  if (!state?.call) return;
  try { await call("/hangup", { id: state.call.id }); message("相手との通話を切りました。"); }
  catch (e) { message(errText(e, "切れませんでした。"), true); }
  refresh();
});

for (const b of document.querySelectorAll("#results button")) {
  b.addEventListener("click", async () => {
    if (!state?.call) return;
    const r = b.dataset.r;
    if (r === "dnc" && !confirm("この相手を「かけないで」一覧に入れます。二度とかけません。よろしいですか？")) return;
    for (const x of document.querySelectorAll("#results button")) x.disabled = true;
    try {
      await call("/result", { id: state.call.id, result: r });
      message("結果を記録しました：" + b.textContent);
      lastDialAt = Date.now();
    } catch (e) {
      message(errText(e, "記録できませんでした。"), true);
    } finally {
      for (const x of document.querySelectorAll("#results button")) x.disabled = false;
    }
    refresh();
  });
}


$("editPhone").addEventListener("click", () => { phoneEditing = true; render(); $("myPhone").focus(); });
$("savePhone").addEventListener("click", async () => {
  try {
    await call("/phone", { phone: $("myPhone").value });
    phoneEditing = false; $("myPhone").value = "";
    message("携帯番号を保存しました。", false, "phoneMsg");
    await refresh();
  } catch (e) {
    message(errText(e, "保存できませんでした。"), true, "phoneMsg");
  }
});

// ---- 管理の画面 ----
const LIST_LABEL = { pending: "まだ", calling: "かけている", retry: "もう一度", appo: "アポ",
  rejected: "断られた", dnc: "かけないで", invalid: "番号違い", done: "3回出なかった" };
let adminData = null;

async function loadAdmin() {
  try {
    adminData = await call("/admin");
  } catch (e) {
    message(errText(e, "読み込めませんでした。"), true, "memberMsg");
    return;
  }
  const d = adminData;
  const rows = $("todayRows");
  rows.replaceChildren(...d.members.filter((m) => m.active).map((m) =>
    el("tr", {}, el("td", { textContent: m.name }), el("td", { className: "n", textContent: m.today.calls }),
      el("td", { className: "n", textContent: m.today.talked }), el("td", { className: "n", textContent: m.today.appo }))));

  $("members").replaceChildren(...d.members.map(memberRow));

  const lc = $("listChips");
  lc.replaceChildren();
  const total = Object.values(d.list).reduce((a, b) => a + b, 0);
  lc.append(chip("全部 " + total + " 件"));
  for (const [k, label] of Object.entries(LIST_LABEL)) {
    if (d.list[k]) lc.append(chip(label + " " + d.list[k], k === "appo" ? "ok" : ""));
  }
  lc.append(chip("かけないで一覧 " + d.dnc + " 件"));

  const s = d.settings;
  $("sCap").value = s.dailyCap; $("sStart").value = s.startHour; $("sEnd").value = s.endHour;
  $("sTest").checked = s.testOnly;
}

function memberRow(m) {
  const box = el("div", { className: "member" + (m.active ? "" : " off") });
  const meta = (m.phone || "携帯 未登録") +
    (m.active ? "" : "・止めています");
  box.append(el("div", { className: "name", textContent: m.name }), el("div", { className: "meta", textContent: meta }));
  const row = el("div", { className: "row" });
  const edit = el("button", { textContent: "変える" });
  edit.onclick = () => editMember(m);
  const inv = el("button", { textContent: "招待コード" });
  inv.onclick = () => issueInvite(m);
  inv.disabled = !m.active;
  const act = el("button", { textContent: m.active ? "止める" : "戻す" });
  act.onclick = async () => {
    if (m.active && !confirm(m.name + " さんを止めます。すべての端末からすぐログアウトされ、待機室にも入れなくなります。")) return;
    try { await call("/active", { id: m.id, active: !m.active }); message("", false, "memberMsg"); }
    catch (e) { message(errText(e, "変えられませんでした。"), true, "memberMsg"); }
    loadAdmin();
  };
  row.append(edit, inv, act);
  if (!m.active) {
    // 消せるのは止めた人だけ（間違えて消さないように）
    const del = el("button", { textContent: "削除", className: "r-dnc" });
    del.onclick = async () => {
      if (!confirm(m.name + " さんを削除します。元に戻せません。発信の記録は残りますが、担当者の名前は空になります。")) return;
      try { await call("/remove", { id: m.id }); message(m.name + " さんを削除しました。", false, "memberMsg"); }
      catch (e) { message(errText(e, "削除できませんでした。"), true, "memberMsg"); }
      loadAdmin();
    };
    row.append(del);
  }
  box.append(row);
  return box;
}

async function editMember(m) {
  const name = prompt("名前", m.name);
  if (name === null) return;
  const phone = prompt("携帯番号（空にすると消します）", m.phone);
  if (phone === null) return;
  try {
    await call("/member", { id: m.id, name, phone });
    message("変えました。", false, "memberMsg");
  } catch (e) {
    message(errText(e, "変えられませんでした。"), true, "memberMsg");
  }
  loadAdmin();
}

async function issueInvite(m) {
  if (!confirm(m.name + " さんの招待コードを出します。前に出したコードは使えなくなります（ログイン中の端末はそのまま）。")) return;
  try {
    const r = await call("/invite", { id: m.id });
    showInvite(m.name, r);
  } catch (e) {
    message(errText(e, "出せませんでした。"), true, "memberMsg");
  }
}
function showInvite(name, r) {
  $("inviteFor").textContent = name + " さんの招待コード";
  $("inviteCode").textContent = r.code;
  const until = new Date(r.expiresAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  $("inviteNote").textContent = "本人に伝えて、アプリで入れてもらってください。1回だけ使えます（" + until + " まで）。この画面を閉じると、もう表示できません。";
  $("inviteBox").classList.remove("hidden");
}
$("inviteCopy").addEventListener("click", async () => {
  try { await copyText($("inviteCode").textContent); message("コピーしました。", false, "memberMsg"); }
  catch { message("コピーできませんでした。", true, "memberMsg"); }
});
$("inviteClose").addEventListener("click", () => {
  $("inviteCode").textContent = "";
  $("inviteBox").classList.add("hidden");
});

$("mSave").addEventListener("click", async () => {
  const name = $("mName").value.trim();
  try {
    const r = await call("/member", { name, phone: $("mPhone").value });
    $("mName").value = ""; $("mPhone").value = "";
    $("addMember").open = false;
    const inv = await call("/invite", { id: r.id });
    showInvite(name, inv);
    message("", false, "memberMsg");
  } catch (e) {
    message(errText(e, "追加できませんでした。"), true, "memberMsg");
  }
  loadAdmin();
});

$("sSave").addEventListener("click", async () => {
  const body = { dailyCap: Number($("sCap").value), startHour: Number($("sStart").value),
    endHour: Number($("sEnd").value), testOnly: $("sTest").checked };
  if (adminData && adminData.settings.testOnly && !body.testOnly &&
    !confirm("試験モードを外します。名簿の全員に本当に電話がかかるようになります。よろしいですか？")) return;
  try {
    await call("/settings", body);
    message("保存しました。", false, "settingsMsg");
  } catch (e) {
    message(errText(e, "保存できませんでした。"), true, "settingsMsg");
  }
  loadAdmin(); refresh();
});

$("export").addEventListener("click", async () => {
  try {
    const csv = await call("/export", undefined, true);
    const d = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
    shareFile("名簿と結果_" + d + ".csv", csv);
  } catch (e) {
    message(errText(e, "書き出せませんでした。"), true, "importMsg");
  }
});

// ---- 名簿の取り込み ----
let pending = [];
// 表（行×列の文字）を「会社名・担当者・電話番号・メモ」に直す。
// 見出し行があればそれで列を決め、なければ行ごとに電話番号らしいマスを探して、その前を会社名・担当者とみなす。
const PHONE_LIKE = /^[(（]?(\+81|0)?[\d()（）\-‐－―ー ]{8,}$/;
const looksPhone = (v) => {
  const t = String(v || "").normalize("NFKC").trim();
  return PHONE_LIKE.test(t) && t.replace(/\D/g, "").length >= 9 && t.replace(/\D/g, "").length <= 13;
};
function fixPhone(v) {
  const t = String(v || "").normalize("NFKC").trim();
  // Excel で数字として入っていて、先頭の 0 が消えたもの（例：312345678）
  return /^[1-9]\d{8,9}$/.test(t) ? "0" + t : t;
}
function rowsToContacts(rows) {
  rows = rows.map((r) => r.map((v) => String(v ?? "").replace(/\s+/g, " ").trim()))
    .filter((r) => r.some((v) => v));
  if (!rows.length) return [];
  // 見出し行は、上のほう（表題の行があっても）から探す
  const hi = rows.slice(0, 10).findIndex((r) => r.some((h) => /電話|TEL|tel|番号/.test(h)) && !r.some(looksPhone));
  if (hi >= 0) {
    const head = rows[hi];
    const find = (re) => head.findIndex((h) => re.test(h));
    const idx = {
      company: find(/会社|社名|企業|法人|名称|店名/),
      person: find(/担当|氏名|名前/),
      phone: find(/電話|TEL|tel|番号/),
      memo: find(/メモ|備考/),
    };
    const get = (r, i) => (i >= 0 && r[i] !== undefined ? r[i] : "");
    return rows.slice(hi + 1).map((r) => ({ company: get(r, idx.company), person: get(r, idx.person),
      phone: fixPhone(get(r, idx.phone)), memo: get(r, idx.memo) }));
  }
  return rows.map((r) => {
    let pi = r.findIndex(looksPhone);
    if (pi < 0) pi = r.findIndex((v) => /^[1-9]\d{8,9}$/.test(v)); // 先頭の 0 が消えた番号
    if (pi < 0) return { company: r[0] || "", person: r[1] || "", phone: "", memo: r.slice(2).join(" ") };
    const before = r.slice(0, pi).filter((v) => v);
    const after = r.slice(pi + 1).filter((v) => v);
    return { company: before[0] || "", person: before[1] || "", phone: fixPhone(r[pi]),
      memo: before.slice(2).concat(after).join(" ") };
  });
}
function splitText(text) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n").filter((l) => l.trim());
  if (!lines.length) return [];
  const sep = lines[0].includes("\t") ? "\t" : ",";
  const split = (line) => {
    if (sep === "\t") return line.split("\t");
    // CSV（"…" の中のカンマに対応）
    const out = []; let cur = ""; let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
      else if (ch === '"') q = true; else if (ch === ",") { out.push(cur); cur = ""; } else cur += ch;
    }
    out.push(cur);
    return out;
  };
  return lines.map(split);
}
const parseTable = (text) => rowsToContacts(splitText(text));
// 読み取った表を、貼り付け欄に「タブ区切り」で見せる（中身を目で確かめられるように）
const rowsToTsv = (rows) =>
  rows.map((r) => r.map((v) => String(v ?? "").replace(/[\t\r\n]+/g, " ").trim()).join("\t"))
    .filter((l) => l.replace(/\t/g, "").trim()).join("\n");

// ---- Excel（.xlsx）：zip を開いて、いちばん左のシートを読む。外の部品は使わない ----
function unzip(buf) {
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("zip");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const files = new Map();
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("zip");
    const method = dv.getUint16(p + 10, true);
    const size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
    files.set(name, { method, size, local });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return async (name) => {
    const f = files.get(name);
    if (!f) return null;
    const start = f.local + 30 + dv.getUint16(f.local + 26, true) + dv.getUint16(f.local + 28, true);
    const data = u8.subarray(start, start + f.size);
    if (f.method === 0) return dec.decode(data);
    if (f.method !== 8) throw new Error("zip");
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return await new Response(stream).text();
  };
}
async function readXlsx(buf) {
  const read = unzip(buf);
  const xml = (t) => new DOMParser().parseFromString(t, "application/xml");
  const byTag = (node, tag) => Array.from(node.getElementsByTagNameNS("*", tag));
  const book = xml(await read("xl/workbook.xml") || "");
  const sheet = byTag(book, "sheet")[0];
  if (!sheet) throw new Error("xlsx");
  const rid = sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
  const rels = xml(await read("xl/_rels/workbook.xml.rels") || "");
  const rel = byTag(rels, "Relationship").find((r) => r.getAttribute("Id") === rid);
  let target = rel ? rel.getAttribute("Target") : "worksheets/sheet1.xml";
  target = target.startsWith("/") ? target.slice(1) : "xl/" + target;
  const sst = await read("xl/sharedStrings.xml");
  const strings = sst ? byTag(xml(sst), "si").map((si) => byTag(si, "t").map((t) => t.textContent).join("")) : [];
  const ws = xml(await read(target) || "");
  const rows = [];
  for (const row of byTag(ws, "row")) {
    const out = [];
    let next = 0;
    for (const c of byTag(row, "c")) {
      const ref = c.getAttribute("r") || "";
      const letters = ref.replace(/\d+/g, "");
      let col = next;
      if (letters) { col = 0; for (const ch of letters) col = col * 26 + ch.charCodeAt(0) - 64; col -= 1; }
      next = col + 1;
      const type = c.getAttribute("t");
      const v = byTag(c, "v")[0];
      let val = "";
      if (type === "s") val = strings[Number(v && v.textContent)] ?? "";
      else if (type === "inlineStr") val = byTag(c, "t").map((t) => t.textContent).join("");
      else val = v ? v.textContent : "";
      out[col] = val;
    }
    rows.push(Array.from(out, (x) => x ?? ""));
  }
  return rows;
}

// ---- PDF：pdf.js（アプリの中に入れた部品）で文字と位置を読み、同じ高さの文字を1行にまとめる ----
let pdfjs = null;
async function readPdf(buf) {
  if (!pdfjs) {
    pdfjs = await import("./vendor/pdfjs/pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = new URL("vendor/pdfjs/pdf.worker.min.mjs", location.href).href;
  }
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf), cMapUrl: new URL("vendor/pdfjs/cmaps/", location.href).href, cMapPacked: true,
    isEvalSupported: false, disableFontFace: true, useSystemFonts: false, enableXfa: false,
  });
  const doc = await task.promise;
  const rows = [];
  let cols = null; // 見出しの各マスの左端。見つかったら、下の行はこの位置で列を合わせる（空きマスでずれないように）
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const items = (await page.getTextContent()).items
        .filter((it) => it.str && it.str.trim())
        .map((it) => ({ s: it.str, x: it.transform[4], y: it.transform[5], w: it.width,
          h: Math.abs(it.transform[3]) || it.height || 10 }));
      items.sort((a, b) => b.y - a.y || a.x - b.x);
      const lines = [];
      for (const it of items) {
        const line = lines.find((l) => Math.abs(l.y - it.y) <= Math.max(2, it.h * 0.4));
        if (line) line.items.push(it); else lines.push({ y: it.y, items: [it] });
      }
      lines.sort((a, b) => b.y - a.y);
      for (const l of lines) {
        l.items.sort((a, b) => a.x - b.x);
        const cells = [];
        let end = -Infinity;
        for (const it of l.items) {
          // 字の高さより広く空いていたら別のマス
          if (cells.length && it.x - end < it.h * 0.9) cells[cells.length - 1].s += it.s;
          else cells.push({ s: it.s, x: it.x, h: it.h });
          end = it.x + it.w;
        }
        const texts = cells.map((c) => c.s);
        if (!cols && texts.some((t) => /電話|TEL|tel|番号/.test(t)) && !texts.some(looksPhone)) {
          cols = cells.map((c) => c.x);
          rows.push(texts);
        } else if (cols) {
          const out = cols.map(() => "");
          for (const c of cells) {
            let k = 0;
            for (let i = 0; i < cols.length; i++) if (cols[i] <= c.x + c.h) k = i;
            out[k] = out[k] ? out[k] + " " + c.s : c.s;
          }
          rows.push(out);
        } else {
          rows.push(texts);
        }
      }
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return rows;
}

$("file").addEventListener("change", async () => {
  const f = $("file").files[0];
  if (!f) return;
  const name = f.name.toLowerCase();
  message("読み取っています…", false, "importMsg");
  try {
    const buf = await f.arrayBuffer();
    if (name.endsWith(".xlsx") || name.endsWith(".xlsm")) {
      $("paste").value = rowsToTsv(await readXlsx(buf));
    } else if (name.endsWith(".pdf")) {
      $("paste").value = rowsToTsv(await readPdf(buf));
    } else if (name.endsWith(".xls")) {
      message("古い Excel（.xls）は読めません。Excel で「.xlsx」か CSV で保存し直してください。", true, "importMsg");
      return;
    } else {
      let text = new TextDecoder("utf-8").decode(buf);
      if (text.includes("�")) {
        try { text = new TextDecoder("shift_jis").decode(buf); } catch { /* */ }
      }
      $("paste").value = text;
    }
  } catch {
    message("ファイルを読めませんでした。CSV で保存し直すか、表をコピーして貼り付けてください。", true, "importMsg");
    return;
  } finally {
    $("file").value = "";
  }
  $("preview").click();
});

$("preview").addEventListener("click", () => {
  pending = parseTable($("paste").value);
  const withPhone = pending.filter((r) => r.phone);
  $("send").disabled = withPhone.length === 0;
  if (!pending.length) { message("読み取れる行がありません。", true, "importMsg"); return; }
  const first = withPhone[0];
  message(pending.length + " 行を読み取りました（電話番号あり " + withPhone.length + " 行）。" +
    (first ? "1件目：" + (first.company || "（会社名なし）") + " / " + first.phone : ""), false, "importMsg");
});

$("send").addEventListener("click", async () => {
  const rows = pending.filter((r) => r.phone);
  if (!rows.length) return;
  $("send").disabled = true;
  try {
    let added = 0, duplicate = 0, invalid = 0;
    for (let i = 0; i < rows.length; i += 2000) {
      const r = await call("/import", { rows: rows.slice(i, i + 2000) });
      added += r.added; duplicate += r.duplicate; invalid += r.invalid;
    }
    message("取り込みました：新しく " + added + " 件、すでにある番号 " + duplicate + " 件、番号の形が違う " + invalid + " 件。", false, "importMsg");
    $("paste").value = ""; pending = [];
  } catch (e) {
    message(errText(e, "取り込めませんでした。"), true, "importMsg");
    $("send").disabled = false;
  }
  loadAdmin(); refresh();
});

// ---- はじめ ----
if (session) { showApp(); refresh(); } else signedOut();
setInterval(() => { if (tab === "call" || auto) refresh(); }, 2000);

// ---- AI 試し（電話は使わない。相手役を文字で打つと、AI が営業として返す） ----
const AI_SCRIPT_NAME = "salesDialerAiScript";
const AI_FIELDS = { company: "aiCompany", caller: "aiCaller", product: "aiProduct", goal: "aiGoal",
  transferWhen: "aiTransfer", notes: "aiNotes" };
const AI_SAMPLE = {
  company: "株式会社回",
  caller: "豊浦",
  product: "電話営業を自動にするアプリです。名簿を入れるだけで順番に電話をかけ、相手が出たときだけ営業担当につなぎます。担当者は出た相手と話すだけなので、1日にかけられる数が増えます。",
  goal: "15分のオンライン説明のアポ（日時を決める）",
  transferWhen: "相手が興味を示したとき、詳しい話や値段を聞かれたとき、人と話したいと言われたとき",
  notes: "値段は相手の使い方で変わるので、担当から説明すると答える。他社の悪口は言わない。",
};
const ACTION_LABEL = { continue: "続ける", transfer: "人に代わる", appointment: "アポ決定", end: "終える",
  do_not_call: "今後かけない" };
let aiHistory = [];
let aiBusy = false;

function aiLoadScript() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(AI_SCRIPT_NAME) || "null"); } catch { saved = null; }
  const s = saved && typeof saved === "object" ? { ...AI_SAMPLE, ...saved } : AI_SAMPLE;
  for (const [k, id] of Object.entries(AI_FIELDS)) $(id).value = typeof s[k] === "string" ? s[k] : "";
}
function aiScript() {
  const s = {};
  for (const [k, id] of Object.entries(AI_FIELDS)) s[k] = $(id).value.trim();
  try { localStorage.setItem(AI_SCRIPT_NAME, JSON.stringify(s)); } catch { /* 保存できない端末 */ }
  return s;
}
function aiRender(finished) {
  const box = $("aiTalk");
  box.replaceChildren();
  for (const line of aiHistory) {
    const b = el("div", { className: "bubble " + line.who, textContent: line.text });
    if (line.who === "ai" && line.action) {
      const tag = el("span", { className: "tag" });
      tag.append(el("b", { textContent: ACTION_LABEL[line.action] || line.action }),
        (line.appointment ? "・" + line.appointment : "") + "・" + (line.ms / 1000).toFixed(1) + "秒" +
        (line.note ? "\nメモ：" + line.note : ""));
      b.append(tag);
    }
    box.append(b);
  }
  box.scrollTop = box.scrollHeight;
  $("aiInputBox").classList.toggle("hidden", finished || aiHistory.length === 0);
  $("aiUndo").disabled = aiHistory.length < 2;
}
async function aiAsk() {
  if (aiBusy) return;
  aiBusy = true;
  $("aiSend").disabled = true; $("aiStart").disabled = true;
  message("AI が考えています…", false, "aiMsg");
  try {
    const history = aiHistory.map((l) => ({ who: l.who, text: l.text }));
    const r = await call("/talk", { mode: $("aiMode").value, script: aiScript(), history });
    aiHistory.push({ who: "ai", text: r.say, action: r.action, appointment: r.appointment, note: r.note, ms: r.ms });
    const finished = r.action !== "continue";
    aiRender(finished);
    message(finished ? "電話はここで終わりです（" + (ACTION_LABEL[r.action] || r.action) + "）。もう一度試すときは上のボタンから。" : "", false, "aiMsg");
  } catch (e) {
    aiRender(false);
    message(errText(e, "AI の返事を受け取れませんでした。"), true, "aiMsg");
  } finally {
    aiBusy = false;
    $("aiSend").disabled = false; $("aiStart").disabled = false;
  }
}
$("aiStart").addEventListener("click", () => {
  aiHistory = [];
  aiRender(false);
  aiAsk();
});
$("aiSend").addEventListener("click", () => {
  const text = $("aiSay").value.trim();
  if (!text) return;
  aiHistory.push({ who: "them", text });
  $("aiSay").value = "";
  aiRender(false);
  aiAsk();
});
$("aiUndo").addEventListener("click", () => {
  // 最後の「相手の発話＋AI の返事」を取り消す
  if (aiHistory.length && aiHistory[aiHistory.length - 1].who === "ai") aiHistory.pop();
  if (aiHistory.length > 1 && aiHistory[aiHistory.length - 1].who === "them") aiHistory.pop();
  aiRender(false);
  message("", false, "aiMsg");
});
$("aiReset").addEventListener("click", () => {
  if (!confirm("台本を見本に戻しますか？いまの台本は消えます。")) return;
  try { localStorage.removeItem(AI_SCRIPT_NAME); } catch { /* */ }
  aiLoadScript();
});
aiLoadScript();
