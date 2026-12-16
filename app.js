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
  NO_VOICE_KEY: "この AI の鍵がまだ設定されていません（サーバー側の設定）。",
  VOICE_KEY: "この AI の鍵が正しくないようです（サーバー側の設定）。",
  VOICE_FAILED: "声の AI につなげませんでした。少し待ってからもう一度。",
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

// ---- 声で比べる（PC のマイク。電話はかけない。2026-12-14） ----
// OpenAI Realtime は WebRTC、Gemini Live は WebSocket で、サーバーから受け取った数分で切れる一時キーを使う。
// Claude は文字の AI なので、ブラウザの聞き取り・読み上げで仮に声にする（本番の声は Twilio が担当）。
// 「返事までの秒数」は、あなたの声が止まってから AI の声が出始めるまでの目安。
// 「料金」は公式の単価（2026-12-14）から出した目安（1ドル＝155円。聞き取りの小さな料金は入れていない）。
const VC_PRICE = { // 100万トークンあたりのドル
  "openai": { ain: 32, acache: 0.4, aout: 64, tin: 4, tcache: 0.4, tout: 24 },
  "openai-mini": { ain: 10, acache: 0.3, aout: 20, tin: 0.6, tcache: 0.06, tout: 2.4 },
  "gemini": { ain: 3, aout: 12, tin: 0.75, tout: 4.5 },
  "claude": { tin: 0.1, tout: 0.5 },
};
const VC_YEN = 155;
const VC_MAX_MS = 5 * 60 * 1000;
const VC_LOUD = 0.02; // これより大きいマイクの音を「話している」とみなす
let vc = null;

function vcLine(who, text) {
  if (!vc || !text || !text.trim()) return;
  vc.lines.push({ who, text: text.trim() });
  const box = $("vcTalk");
  box.append(el("div", { className: "bubble " + who, textContent: text.trim() }));
  box.scrollTop = box.scrollHeight;
}
function vcStats() {
  if (!vc) return;
  const w = vc.waits;
  const avg = w.length ? w.reduce((a, b) => a + b, 0) / w.length : 0;
  const sec = Math.round((Date.now() - vc.started) / 1000);
  $("vcStats").textContent = vc.label + "　通話 " + Math.floor(sec / 60) + "分" + (sec % 60) + "秒" +
    (w.length ? "　返事まで：最後 " + (w[w.length - 1] / 1000).toFixed(1) + "秒・平均 " + (avg / 1000).toFixed(1) + "秒" : "") +
    "　AI の料金の目安：約" + (vc.usd * VC_YEN).toFixed(1) + "円";
}
// AI の声が出始めたとき。直前にあなたが話していれば、その終わりからの秒数を記録する。
function vcAiStarted() {
  if (!vc) return;
  const now = performance.now();
  if (vc.userSpoke && vc.lastLoud > vc.lastAi) vc.waits.push(now - vc.lastLoud);
  vc.userSpoke = false;
  vc.lastAi = now;
  vcStats();
}
// 音の大きさを見る（マイク＝あなた、出力＝AI）。
function vcLevel(stream, ctx) {
  const an = ctx.createAnalyser();
  an.fftSize = 1024;
  ctx.createMediaStreamSource(stream).connect(an);
  const buf = new Float32Array(an.fftSize);
  return () => {
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;
    return Math.sqrt(sum / buf.length);
  };
}
function vcWatch(micLevel, aiLevel) {
  let aiLoud = false;
  vc.timer = setInterval(() => {
    if (!vc) return;
    const now = performance.now();
    if (micLevel() > VC_LOUD) { vc.lastLoud = now; vc.userSpoke = true; }
    if (aiLevel) {
      const loud = aiLevel() > VC_LOUD;
      if (loud && !aiLoud && now - vc.lastAi > 800) vcAiStarted();
      if (loud) vc.lastAi = now;
      aiLoud = loud;
    }
    if (Date.now() - vc.started > VC_MAX_MS) { vcStop("5分たったので切りました。"); return; }
    vcStats();
  }, 50);
}
function vcStop(note = "") {
  const c = vc;
  vc = null;
  if (c) {
    clearInterval(c.timer);
    for (const f of c.cleanup) { try { f(); } catch { /* */ } }
    for (const t of c.mic ? c.mic.getTracks() : []) t.stop();
    if (c.ctx) c.ctx.close().catch(() => {});
    const avg = c.waits.length ? c.waits.reduce((a, b) => a + b, 0) / c.waits.length / 1000 : null;
    $("vcStats").textContent = c.label + "　返事まで平均 " + (avg === null ? "－" : avg.toFixed(1) + "秒") +
      "（" + c.waits.length + "回）　AI の料金の目安：約" + (c.usd * VC_YEN).toFixed(1) + "円";
    vcLogAdd(c);
  }
  $("vcStart").disabled = false; $("vcStop").disabled = true; $("vcVendor").disabled = false; $("vcVoice").disabled = false;
  message(note, false, "vcMsg");
}
function vcFail(e, fallback) {
  vcStop("");
  message(errText(e, fallback), true, "vcMsg");
}

async function vcOpenAI(s) {
  const pc = new RTCPeerConnection();
  vc.cleanup.push(() => pc.close());
  const audio = new Audio();
  audio.autoplay = true;
  vc.cleanup.push(() => { audio.srcObject = null; });
  pc.ontrack = (e) => {
    audio.srcObject = e.streams[0];
    if (vc) vcWatch(vc.micLevel, vcLevel(e.streams[0], vc.ctx));
  };
  pc.addTrack(vc.mic.getTracks()[0]);
  const dc = pc.createDataChannel("oai-events");
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  const res = await fetch("https://api.openai.com/v1/realtime/calls", {
    method: "POST",
    body: offer.sdp,
    headers: { Authorization: "Bearer " + s.token, "Content-Type": "application/sdp" },
  });
  if (!res.ok) throw Object.assign(new Error("VOICE_FAILED"), { code: "VOICE_FAILED" });
  await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
  const p = VC_PRICE[s.vendor];
  dc.addEventListener("open", () => {
    dc.send(JSON.stringify({ type: "conversation.item.create",
      item: { type: "message", role: "user", content: [{ type: "input_text", text: s.opening }] } }));
    dc.send(JSON.stringify({ type: "response.create" }));
  });
  dc.addEventListener("message", (e) => {
    if (!vc) return;
    let ev;
    try { ev = JSON.parse(e.data); } catch { return; }
    if (ev.type === "conversation.item.input_audio_transcription.completed") vcLine("them", ev.transcript);
    else if (ev.type === "response.output_audio_transcript.done") vcLine("ai", ev.transcript);
    else if (ev.type === "response.done" && ev.response && ev.response.usage) {
      const u = ev.response.usage;
      const i = u.input_token_details || {}, o = u.output_token_details || {};
      const c = i.cached_tokens_details || {};
      const ca = c.audio_tokens || 0, ct = c.text_tokens || 0;
      vc.usd += (((i.audio_tokens || 0) - ca) * p.ain + ca * p.acache + ((i.text_tokens || 0) - ct) * p.tin +
        ct * p.tcache + (o.audio_tokens || 0) * p.aout + (o.text_tokens || 0) * p.tout) / 1e6;
      vcStats();
    } else if (ev.type === "error") {
      message("OpenAI から：" + ((ev.error && ev.error.message) || "エラー"), true, "vcMsg");
    }
  });
}

function vcB64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
async function vcGemini(s) {
  const p = VC_PRICE.gemini;
  // マイク（16kHz の PCM16 にして送る）。AudioWorklet で約 40ms ずつ。先に用意してからつなぐ。
  const inCtx = new AudioContext({ sampleRate: 16000 });
  vc.cleanup.push(() => inCtx.close());
  const src = inCtx.createMediaStreamSource(vc.mic);
  let ready = false;
  let ws = null;
  const sendPcm = (buf) => {
    if (!ready || !ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ realtimeInput: { audio: { data: vcB64(new Uint8Array(buf)), mimeType: "audio/pcm;rate=16000" } } }));
  };
  const mute = inCtx.createGain();
  mute.gain.value = 0;
  mute.connect(inCtx.destination);
  if (inCtx.audioWorklet) {
    await inCtx.audioWorklet.addModule("vc-mic-worklet.js");
    if (!vc) return;
    const node = new AudioWorkletNode(inCtx, "vc-mic");
    node.port.onmessage = (e) => sendPcm(e.data);
    src.connect(node); node.connect(mute);
  } else {
    const proc = inCtx.createScriptProcessor(1024, 1, 1);
    proc.onaudioprocess = (e) => {
      const f = e.inputBuffer.getChannelData(0);
      const pcm = new Int16Array(f.length);
      for (let i = 0; i < f.length; i++) pcm[i] = Math.max(-1, Math.min(1, f[i])) * 0x7fff;
      sendPcm(pcm.buffer);
    };
    src.connect(proc); proc.connect(mute);
  }
  ws = new WebSocket("wss://generativelanguage.googleapis.com/ws/" +
    "google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=" +
    encodeURIComponent(s.token));
  vc.cleanup.push(() => ws.close(1000));
  // 再生（24kHz の PCM16 を順番に鳴らす）
  const out = new AudioContext({ sampleRate: 24000 });
  vc.cleanup.push(() => out.close());
  let next = 0;
  let playing = [];
  const stopPlayback = () => { for (const n of playing) { try { n.stop(); } catch { /* */ } } playing = []; next = 0; };
  let them = "", ai = "", aiStarted = false;
  vcWatch(vc.micLevel, null);
  ws.addEventListener("open", () => ws.send(JSON.stringify({ setup: s.setup })));
  ws.addEventListener("close", (e) => {
    if (vc && vc.vendor === "gemini") vcStop(e.code === 1000 ? "" : "Gemini との接続が切れました（" + e.code + (e.reason ? "：" + e.reason : "") + "）");
  });
  ws.addEventListener("message", async (e) => {
    if (!vc) return;
    let m;
    try { m = JSON.parse(typeof e.data === "string" ? e.data : await e.data.text()); } catch { return; }
    if (m.setupComplete) {
      ws.send(JSON.stringify({ clientContent: { turns: [{ role: "user", parts: [{ text: s.opening }] }], turnComplete: true } }));
      ready = true;
    }
    const sc = m.serverContent;
    if (sc) {
      if (sc.interrupted) stopPlayback();
      if (sc.inputTranscription && sc.inputTranscription.text) them += sc.inputTranscription.text;
      if (sc.outputTranscription && sc.outputTranscription.text) {
        if (them) { vcLine("them", them); them = ""; }
        ai += sc.outputTranscription.text;
      }
      for (const part of (sc.modelTurn && sc.modelTurn.parts) || []) {
        if (!part.inlineData || !part.inlineData.data) continue;
        if (!aiStarted) { aiStarted = true; vcAiStarted(); }
        const bin = atob(part.inlineData.data);
        const pcm = new Int16Array(bin.length >> 1);
        for (let i = 0; i < pcm.length; i++) pcm[i] = (bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8)) << 16 >> 16;
        const buf = out.createBuffer(1, pcm.length, 24000);
        const ch = buf.getChannelData(0);
        for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
        const node = out.createBufferSource();
        node.buffer = buf;
        node.connect(out.destination);
        // 音が途切れたあと（話し始め）は 0.25 秒ためてから鳴らし、届くのが少し遅れても途切れないように
        if (next < out.currentTime + 0.02) next = out.currentTime + 0.25;
        node.start(next);
        next += buf.duration;
        playing.push(node);
        node.onended = () => { playing = playing.filter((n) => n !== node); };
      }
      if (sc.turnComplete || sc.interrupted) {
        if (them) { vcLine("them", them); them = ""; }
        if (ai) { vcLine("ai", ai); ai = ""; }
        aiStarted = false;
      }
    }
    if (m.usageMetadata) {
      // 1回の返事ごとの量として足す（目安）
      const sum = (list, mod) => (list || []).filter((d) => d.modality === mod).reduce((a, d) => a + (d.tokenCount || 0), 0);
      const u = m.usageMetadata;
      vc.usd += (sum(u.promptTokensDetails, "AUDIO") * p.ain + sum(u.promptTokensDetails, "TEXT") * p.tin +
        sum(u.responseTokensDetails, "AUDIO") * p.aout + sum(u.responseTokensDetails, "TEXT") * p.tout) / 1e6;
      vcStats();
    }
    if (m.goAway) message("Gemini からまもなく切ると連絡がありました。", false, "vcMsg");
  });
}

function vcClaude() {
  const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Rec || !window.speechSynthesis) throw Object.assign(new Error("NO_SPEECH"), { code: "NO_SPEECH" });
  const p = VC_PRICE.claude;
  const history = [];
  const rec = new Rec();
  rec.lang = "ja-JP";
  rec.interimResults = false;
  rec.continuous = false;
  let listening = false;
  const listen = () => { if (vc && !listening) { try { rec.start(); listening = true; } catch { /* */ } } };
  vc.cleanup.push(() => { rec.abort(); speechSynthesis.cancel(); });
  rec.onend = () => { listening = false; if (vc && !vc.thinking && !speechSynthesis.speaking) setTimeout(listen, 200); };
  rec.onresult = (e) => {
    const text = Array.from(e.results).map((r) => r[0].transcript).join("");
    if (!text.trim()) return;
    vcLine("them", text);
    history.push({ who: "them", text: text.trim() });
    ask();
  };
  const ask = async () => {
    vc.thinking = true;
    try {
      const r = await call("/talk", { mode: $("aiMode").value, script: aiScript(), history });
      if (!vc) return;
      // Claude の料金の目安（台本と会話で 入力 約2,500＋出力 約100 トークン/回）
      vc.usd += (2500 * p.tin + 100 * p.tout) / 1e6;
      history.push({ who: "ai", text: r.say });
      vcLine("ai", r.say + (r.action !== "continue" ? "（" + (ACTION_LABEL[r.action] || r.action) + "）" : ""));
      const u = new SpeechSynthesisUtterance(r.say);
      u.lang = "ja-JP";
      u.onstart = () => vcAiStarted();
      u.onend = () => { if (!vc) return; if (r.action !== "continue") vcStop("電話はここで終わりです。"); else listen(); };
      vc.thinking = false;
      speechSynthesis.speak(u);
    } catch (e) {
      vc && (vc.thinking = false);
      vcFail(e, "AI の返事を受け取れませんでした。");
    }
  };
  vcWatch(vc.micLevel, null);
  ask();
}

$("vcStart").addEventListener("click", async () => {
  if (vc) return;
  const vendor = $("vcVendor").value;
  $("vcStart").disabled = true; $("vcVendor").disabled = true; $("vcVoice").disabled = true;
  $("vcTalk").replaceChildren();
  message("つないでいます…", false, "vcMsg");
  try {
    const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const ctx = new AudioContext();
    vc = { vendor, label: $("vcVendor").selectedOptions[0].textContent.replace(/（.*$/, "") + ($("vcVoiceRow").hidden ? "" : "・" + $("vcVoice").value), lines: [], waits: [],
      usd: 0, started: Date.now(), lastLoud: 0, lastAi: 0, userSpoke: false, cleanup: [], mic, ctx, timer: 0 };
    vc.micLevel = vcLevel(mic, ctx);
    $("vcStop").disabled = false;
    if (vendor === "claude") await vcClaude();
    else {
      const s = await call("/voice", { vendor, voice: $("vcVoice").value, mode: $("aiMode").value, script: aiScript() });
      if (!vc) return;
      if (vendor === "gemini") await vcGemini(s); else await vcOpenAI(s);
    }
    message("つながりました。AI が先に話します。相手役として答えてください。", false, "vcMsg");
  } catch (e) {
    if (e && e.name === "NotAllowedError") { vcStop(""); message("マイクを使う許可が必要です。", true, "vcMsg"); return; }
    if (e && e.code === "NO_SPEECH") { vcStop(""); message("このブラウザは声の聞き取りができません（Chrome で試してください）。", true, "vcMsg"); return; }
    vcFail(e, "声の AI につなげませんでした。");
  }
});
$("vcStop").addEventListener("click", () => vcStop("切りました。"));

// 声の選択肢（サーバーの VOICES と同じ。説明は公式の一覧の言葉を日本語にしたもの）
const VC_VOICES = {
  openai: [["marin", "marin（おすすめ）"], ["cedar", "cedar（おすすめ）"], ["alloy", "alloy"], ["ash", "ash"], ["ballad", "ballad"],
    ["coral", "coral"], ["echo", "echo"], ["sage", "sage"], ["shimmer", "shimmer"], ["verse", "verse"]],
  gemini: [["Kore", "Kore（しっかり）"], ["Aoede", "Aoede（軽やか）"], ["Leda", "Leda（若々しい）"], ["Zephyr", "Zephyr（明るい）"],
    ["Puck", "Puck（元気）"], ["Charon", "Charon（落ち着いて説明）"], ["Fenrir", "Fenrir（にぎやか）"], ["Orus", "Orus（しっかり）"],
    ["Callirrhoe", "Callirrhoe（気さく）"], ["Autonoe", "Autonoe（明るい）"], ["Enceladus", "Enceladus（息まじり）"],
    ["Iapetus", "Iapetus（はっきり）"], ["Umbriel", "Umbriel（気さく）"], ["Algieba", "Algieba（なめらか）"],
    ["Despina", "Despina（なめらか）"], ["Erinome", "Erinome（はっきり）"], ["Algenib", "Algenib（ざらっと）"],
    ["Rasalgethi", "Rasalgethi（落ち着いて説明）"], ["Laomedeia", "Laomedeia（元気）"], ["Achernar", "Achernar（やわらか）"],
    ["Alnilam", "Alnilam（しっかり）"], ["Schedar", "Schedar（平らか）"], ["Gacrux", "Gacrux（大人っぽい）"],
    ["Pulcherrima", "Pulcherrima（前向き）"], ["Achird", "Achird（親しみやすい）"], ["Zubenelgenubi", "Zubenelgenubi（くだけた）"],
    ["Vindemiatrix", "Vindemiatrix（やさしい）"], ["Sadachbia", "Sadachbia（いきいき）"], ["Sadaltager", "Sadaltager（物知り）"],
    ["Sulafat", "Sulafat（あたたかい）"]],
};
function vcVoiceOptions() {
  const v = $("vcVendor").value;
  const list = v === "gemini" ? VC_VOICES.gemini : v === "claude" ? [] : VC_VOICES.openai;
  $("vcVoice").replaceChildren(...list.map(([id, label]) => Object.assign(document.createElement("option"), { value: id, textContent: label })));
  $("vcVoiceRow").hidden = !list.length;
}
$("vcVendor").addEventListener("change", vcVoiceOptions);
vcVoiceOptions();

// これまでの試しの一覧（この端末の localStorage だけ。会話の中身は残さない。2026-12-16）
const VC_LOG_NAME = "sales-dialer-voice-log";
function vcLogRead() {
  try { const a = JSON.parse(localStorage.getItem(VC_LOG_NAME) || "[]"); return Array.isArray(a) ? a : []; } catch { return []; }
}
function vcLogAdd(c) {
  const sec = Math.round((Date.now() - c.started) / 1000);
  if (sec < 5) return;
  const w = c.waits.map((x) => x / 1000);
  const log = vcLogRead();
  log.unshift({ at: c.started, label: c.label, sec, n: w.length,
    avg: w.length ? w.reduce((a, b) => a + b, 0) / w.length : null,
    min: w.length ? Math.min(...w) : null, max: w.length ? Math.max(...w) : null, yen: c.usd * VC_YEN });
  try { localStorage.setItem(VC_LOG_NAME, JSON.stringify(log.slice(0, 100))); } catch { /* 保存できない端末 */ }
  vcLogShow();
}
function vcLogShow() {
  const log = vcLogRead();
  const s1 = (x) => x === null || x === undefined ? "－" : x.toFixed(1) + "秒";
  $("vcLogRows").replaceChildren(...log.map((r) => {
    const tr = document.createElement("tr");
    const d = new Date(r.at);
    const cells = [
      (d.getMonth() + 1) + "/" + d.getDate() + " " + d.getHours() + ":" + String(d.getMinutes()).padStart(2, "0"),
      r.label, Math.floor(r.sec / 60) + "分" + (r.sec % 60) + "秒", r.n + "回", s1(r.avg), s1(r.min), s1(r.max),
      "約" + r.yen.toFixed(1) + "円",
    ];
    cells.forEach((t, i) => {
      const td = document.createElement("td");
      td.textContent = t;
      if (i >= 2) td.className = "n";
      tr.append(td);
    });
    return tr;
  }));
  // AI・声ごとのまとめ
  const by = new Map();
  for (const r of log) {
    const g = by.get(r.label) || { n: 0, waitSum: 0, waits: 0, sec: 0, yen: 0 };
    g.n++; g.sec += r.sec; g.yen += r.yen;
    if (r.avg !== null) { g.waitSum += r.avg * r.n; g.waits += r.n; }
    by.set(r.label, g);
  }
  $("vcLogSum").textContent = [...by].map(([k, g]) => k + "：" + g.n + "回・返事まで平均 " +
    (g.waits ? (g.waitSum / g.waits).toFixed(1) + "秒" : "－") + "・1分あたり約" + (g.sec ? (g.yen / g.sec * 60).toFixed(1) : "0") + "円").join("　／　");
}
$("vcLogClear").addEventListener("click", () => {
  if (!confirm("これまでの試しの一覧を消しますか？")) return;
  try { localStorage.removeItem(VC_LOG_NAME); } catch { /* */ }
  vcLogShow();
});
vcLogShow();
