// ===== 학생 화면 =====
import { auth, db, QUESTIONS, GRADE, MAX_GROUP, GROUP_COUNT, MIN_REASON, nonSpaceLen, esc, phasesFor } from "./common.js";
import { signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { ref, onValue, get, set, update, onDisconnect, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const $app = document.getElementById("app");
const $who = document.getElementById("who");

let uid = null;
let sid = undefined;          // 현재 세션 id
let meta = null;         // 세션 정보
let me = null;           // 내 번호(문자열)
let student = null;      // {num,name,group,leader}
let sessUnsubs = [];     // 세션 단위 리스너
let qUnsubs = [];        // 문제 단위 리스너
let watchingQ = null;
let myAns = null, myAfter = null, grpChoice = null;
let lastKey = "";
let presenceRef = null;

const P = path => ref(db, `sessions/${sid}/${path}`);

// ---------- 로그인 ----------
onAuthStateChanged(auth, u => {
  if (!u) {
    signInAnonymously(auth).catch(e => show(`<div class="center"><div class="big">⚠️</div>
      <h1>접속하지 못했어요</h1><p class="sub">${esc(e.message)}</p></div>`));
    return;
  }
  uid = u.uid;
  onValue(ref(db, "control/activeSessionId"), snap => {
    const nsid = snap.val() || null;
    if (nsid === sid) return;
    leaveSession();
    sid = nsid;
    if (!sid) { render(); return; }
    enterSession();
  });
});

function leaveSession() {
  sessUnsubs.forEach(f => f()); sessUnsubs = [];
  qUnsubs.forEach(f => f()); qUnsubs = []; watchingQ = null;
  if (presenceRef) { update(presenceRef, { online: false, ts: serverTimestamp() }).catch(() => {}); presenceRef = null; }
  meta = null; me = null; student = null; myAns = myAfter = grpChoice = null; lastKey = "";
}

function enterSession() {
  sessUnsubs.push(onValue(P("meta"), async snap => {
    meta = snap.val();
    if (meta && !me) await tryRestore();
    syncQ();
    render();
  }));
}

// 새로고침해도 이어서 하기
async function tryRestore() {
  const saved = localStorage.getItem("bg_" + sid);
  if (!saved) return;
  try {
    const r = await get(P(`roster/${saved}`));
    if (r.val() !== uid) return;
    const s = await get(P(`students/${saved}`));
    if (!s.exists()) return;
    setMe(saved, s.val());
  } catch (e) { /* 무시 */ }
}

function setMe(num, data) {
  me = String(num); student = data;
  localStorage.setItem("bg_" + sid, me);
  startPresence();
  // 선생님이 모둠을 옮기면 바로 반영
  sessUnsubs.push(onValue(P(`students/${me}`), s => {
    if (!s.exists()) return;
    const v = s.val();
    const changed = v.group !== student?.group || v.leader !== student?.leader;
    student = v;
    if (changed) { watchingQ = "__"; syncQ(); lastKey = ""; render(); }
  }, () => {}));
}

// ---------- 접속 상태(🟢🟡⚪) ----------
function isVisible() { return document.visibilityState === "visible" && document.hasFocus(); }
function startPresence() {
  presenceRef = P(`presence/${me}`);
  const pr = presenceRef;
  sessUnsubs.push(onValue(ref(db, ".info/connected"), s => {
    if (s.val() !== true) return;
    onDisconnect(pr).update({ online: false, ts: serverTimestamp() })
      .then(() => update(pr, { online: true, visible: isVisible(), ts: serverTimestamp() }))
      .catch(() => {});
  }));
  const vis = () => { if (presenceRef === pr) update(pr, { visible: isVisible(), ts: serverTimestamp() }).catch(() => {}); };
  ["visibilitychange", "focus", "blur", "pageshow"].forEach(ev =>
    (ev === "visibilitychange" ? document : window).addEventListener(ev, vis));
  sessUnsubs.push(() => ["visibilitychange", "focus", "blur", "pageshow"].forEach(ev =>
    (ev === "visibilitychange" ? document : window).removeEventListener(ev, vis)));
}

// ---------- 문제 데이터 구독 ----------
// 선생님이 넘기기: 지금 열린 문제만 / 각자 속도로: 8문제 전체
let A = {}, F = {}, G = {};     // 문제별 내 답 · 토의 후 내 생각 · 우리 모둠 답
let loaded = new Set(), expected = 0;
const isSelf = () => meta?.pace === "self";

function syncQ() {
  let qs = [];
  if (me && meta) {
    if (isSelf()) { if (meta.current?.phase !== "wait") qs = QUESTIONS.map((_, i) => i); }
    else { const q = meta.current?.q; if (q >= 0 && q < QUESTIONS.length) qs = [q]; }
  }
  const key = qs.length ? qs.join(",") + "|" + (student?.group || "") : null;
  if (key === watchingQ) return;
  qUnsubs.forEach(f => f()); qUnsubs = []; watchingQ = key;
  A = {}; F = {}; G = {}; loaded = new Set(); expected = 0;
  const watch = (id, path, store, q) => {
    expected++;
    qUnsubs.push(onValue(P(path), s => { store[q] = s.val(); loaded.add(id); render(); }, () => { loaded.add(id); render(); }));
  };
  qs.forEach(q => {
    watch(`a${q}`, `answers/${q}/${me}`, A, q);
    if (meta.mode === "group") {
      watch(`f${q}`, `after/${q}/${me}`, F, q);
      if (student?.group) watch(`g${q}`, `groupChoice/${q}/${student.group}`, G, q);
    }
  });
}

// 지금 내가 해야 할 단계
function myStep() {
  const cur = meta?.current || { q: -1, phase: "wait" };
  if (!isSelf() || cur.phase === "wait") return cur;
  if (loaded.size < expected) return { q: -1, phase: "loading" };
  for (let q = 0; q < QUESTIONS.length; q++) {
    for (const p of phasesFor(meta)) {
      if (p === "answer" && !A[q]) return { q, phase: "answer" };
      if (p === "group" && !F[q]) return { q, phase: "group" };
    }
  }
  return { q: QUESTIONS.length, phase: "end" };
}

// ---------- 화면 ----------
function show(html) { $app.innerHTML = html; }

function render() {
  const cur = myStep();
  myAns = A[cur.q] ?? null; myAfter = F[cur.q] ?? null; grpChoice = G[cur.q] ?? null;
  const key = JSON.stringify([sid, !!meta, meta?.status, meta?.pace, me, cur.q, cur.phase, !!myAns, !!myAfter, grpChoice?.choice || null]);
  if (key === lastKey) return;
  lastKey = key;

  $who.textContent = student
    ? `${meta?.grade ?? GRADE}-${meta?.cls}반 ${student.num}번 ${student.name}${student.group ? ` · ${student.group}모둠${student.leader ? " 👑" : ""}` : ""}`
    : "";

  if (!sid) return show(`<div class="center"><div class="big">🙋</div><h1>선생님이 시작할 때까지 기다려 주세요</h1>
    <p class="sub">시작되면 이 화면이 자동으로 바뀌어요.</p></div>`);
  if (!meta) return show(`<div class="center"><div class="big">⏳</div><p class="sub">불러오는 중…</p></div>`);
  if (meta.status === "closed") return show(`<div class="center"><div class="big">👋</div><h1>수업이 끝났어요</h1>
    <p class="sub">참여해 줘서 고마워요!</p></div>`);
  if (!me) return renderJoin();

  const q = cur.q;
  if (cur.phase === "wait") return show(`<div class="center"><div class="big">✅</div><h1>입장 완료!</h1>
    <p class="sub">${isSelf() ? "선생님이 시작을 누르면 1번부터 내 속도로 풀 수 있어요." : "선생님이 첫 문제를 열 때까지 기다려 주세요."}</p></div>`);
  if (cur.phase === "loading") return show(`<div class="center"><div class="big">⏳</div><p class="sub">불러오는 중…</p></div>`);
  if (cur.phase === "end") return show(`<div class="center"><div class="big">🎉</div><h1>8문제 모두 끝!</h1>
    <p class="sub">수고했어요. ${isSelf() ? "선생님 안내를 기다려 주세요." : "앞 화면을 봐 주세요."}</p></div>`);
  if (cur.phase === "answer") return myAns ? renderMine(q, "제출 완료! 다른 친구들을 기다려 주세요.") : renderAnswerForm(q);
  if (cur.phase === "group") return renderGroup(q);
  if (cur.phase === "reveal") return renderMine(q, "결과 공개! 앞 화면을 봐 주세요 👀");
}

function qHead(q) {
  const Q = QUESTIONS[q];
  return `<div class="qhead"><span class="qnum">${q + 1} / ${QUESTIONS.length}</span><span class="kw">${esc(Q.key)}</span></div>`;
}
function optHtml(q, side, extra = "") {
  const Q = QUESTIONS[q];
  return `<button class="opt ${side} ${extra}" data-side="${side}"><span class="tag">${side}</span><br>${esc(side === "A" ? Q.a : Q.b)}</button>`;
}
function vsHtml(q, sel) {
  return `<div class="vs">${optHtml(q, "A", sel ? (sel === "A" ? "sel" : "dim") : "")}<div class="mid">VS</div>${optHtml(q, "B", sel ? (sel === "B" ? "sel" : "dim") : "")}</div>`;
}

// ---------- 입장 ----------
function renderJoin() {
  const group = meta.mode === "group";
  const opts = Array.from({ length: GROUP_COUNT }, (_, i) => `<option value="${i + 1}">${i + 1}모둠</option>`).join("");
  show(`<div class="card">
    <h1>${meta.grade ?? GRADE}학년 ${esc(meta.cls)}반 · ${group ? "모둠" : "개별"} 활동</h1>
    <p class="sub">번호와 이름을 정확하게 입력해 주세요.</p>
    <div class="row">
      <div><label class="f">번호</label><input id="num" type="number" min="1" max="40" inputmode="numeric" placeholder="예: 12"></div>
      <div><label class="f">이름</label><input id="name" type="text" maxlength="10" placeholder="예: 김개포"></div>
    </div>
    ${group ? `<label class="f">모둠</label><select id="grp"><option value="">모둠을 골라 주세요</option>${opts}</select>
      <label class="check"><input id="leader" type="checkbox"> 👑 내가 우리 모둠 모둠장이에요 (모둠당 1명)</label>
      <div class="note">모둠은 한 번 고르면 바꿀 수 없어요. 확인하고 들어가세요!</div>` : ""}
    <button class="go" id="join">입장하기</button>
    <div class="err" id="err"></div>
  </div>`);
  document.getElementById("join").onclick = join;
}

async function join() {
  const btn = document.getElementById("join");
  const $err = document.getElementById("err");
  const num = String(parseInt(document.getElementById("num").value, 10));
  const name = document.getElementById("name").value.trim();
  const group = meta.mode === "group";
  const g = group ? document.getElementById("grp").value : null;
  const leader = group ? document.getElementById("leader").checked : false;
  $err.textContent = "";
  if (!(+num >= 1 && +num <= 40)) return ($err.textContent = "번호를 확인해 주세요.");
  if (!name) return ($err.textContent = "이름을 입력해 주세요.");
  if (group && !g) return ($err.textContent = "모둠을 골라 주세요.");
  btn.disabled = true;
  try {
    const r = await get(P(`roster/${num}`));
    if (r.exists() && r.val() !== uid) throw new Error("이미 다른 기기에서 들어온 번호예요. 선생님께 말해 주세요.");
    if (!r.exists()) await set(P(`roster/${num}`), uid);

    const s = await get(P(`students/${num}`));
    if (s.exists()) {                       // 다시 들어온 경우: 원래 정보로 이어서
      setMe(num, s.val()); syncQ(); lastKey = ""; render(); return;
    }
    if (group) {
      const gm = await get(P(`groupMembers/${g}`));
      if (gm.size >= MAX_GROUP) throw new Error(`${g}모둠은 가득 찼어요. (최대 ${MAX_GROUP}명)`);
      if (leader) {
        const gl = await get(P(`groupLeaders/${g}`));
        if (gl.exists()) throw new Error(`${g}모둠에는 이미 모둠장이 있어요. 체크를 풀고 들어오세요.`);
        await set(P(`groupLeaders/${g}`), num);
      }
    }
    const data = { num, name, group: g, leader, joinedAt: serverTimestamp() };
    await set(P(`students/${num}`), data);
    if (group) await set(P(`groupMembers/${g}/${num}`), true);
    setMe(num, data); syncQ(); lastKey = ""; render();
  } catch (e) {
    btn.disabled = false;
    $err.textContent = e.message?.includes("PERMISSION") ? "입장할 수 없어요. 선생님께 말해 주세요." : e.message;
  }
}

// ---------- 선택 + 이유 폼 (개인/모둠 공용) ----------
function bindChoiceForm(q, { reasonLabel, placeholder, btnLabel, onSubmit }) {
  let sel = null;
  const draftKey = `draft_${sid}_${q}_${btnLabel}`;
  show(`<div class="card">${qHead(q)}<div id="vs">${vsHtml(q, null)}</div>
    <label class="f">${reasonLabel}</label>
    <textarea id="reason" rows="3" maxlength="300" placeholder="${placeholder}"></textarea>
    <div class="counter" id="cnt"></div>
    <button class="go" id="send" disabled>${btnLabel}</button><div class="err" id="err"></div></div>`);
  const $r = document.getElementById("reason"), $c = document.getElementById("cnt"), $b = document.getElementById("send");
  $r.value = sessionStorage.getItem(draftKey) || "";
  const refresh = () => {
    const n = nonSpaceLen($r.value);
    $c.textContent = `공백 제외 ${n} / ${MIN_REASON}자 이상`;
    $c.className = "counter" + (n >= MIN_REASON ? " ok" : "");
    $b.disabled = !(sel && n >= MIN_REASON);
  };
  const bindOpts = () => document.querySelectorAll("#vs .opt").forEach(b => b.onclick = () => {
    sel = b.dataset.side; document.getElementById("vs").innerHTML = vsHtml(q, sel); bindOpts(); refresh();
  });
  bindOpts();
  $r.oninput = () => { sessionStorage.setItem(draftKey, $r.value); refresh(); };
  refresh();
  $b.onclick = async () => {
    $b.disabled = true;
    try { await onSubmit(sel, $r.value.trim()); sessionStorage.removeItem(draftKey); }
    catch (e) { $b.disabled = false; document.getElementById("err").textContent = "제출하지 못했어요. 다시 눌러 주세요."; }
  };
}

function renderAnswerForm(q) {
  bindChoiceForm(q, {
    reasonLabel: "이걸 고른 이유는?",
    placeholder: "왜 이쪽을 골랐는지 솔직하게 써 주세요.",
    btnLabel: "제출하기",
    onSubmit: (choice, reason) => set(P(`answers/${q}/${me}`), { choice, reason, ts: serverTimestamp() })
  });
}

function renderMine(q, msg) {
  const parts = [];
  if (myAns) parts.push(`내 선택 <span class="pill ${myAns.choice}">${myAns.choice}</span>`);
  if (grpChoice) parts.push(`우리 모둠 <span class="pill ${grpChoice.choice}">${grpChoice.choice}</span>`);
  if (myAfter) parts.push(`토의 후 내 생각 <span class="pill ${myAfter.choice}">${myAfter.choice}</span>`);
  show(`<div class="card">${qHead(q)}${vsHtml(q, null)}
    <div class="done">${msg}${parts.length ? `<div style="margin-top:12px;display:flex;gap:14px;justify-content:center;flex-wrap:wrap;align-items:center">${parts.join("")}</div>` : ""}</div></div>`);
}

// ---------- 모둠 단계 ----------
function renderGroup(q) {
  if (!grpChoice) {
    if (student.leader) {
      return bindChoiceForm(q, {
        reasonLabel: "👑 우리 모둠의 이유는?",
        placeholder: "모둠에서 이야기 나눈 이유를 정리해서 써 주세요.",
        btnLabel: "모둠 최종 답 제출",
        onSubmit: (choice, reason) => update(ref(db, `sessions/${sid}`), {
          [`groupChoice/${q}/${student.group}`]: { choice, by: me, ts: serverTimestamp() },
          [`groupReason/${q}/${student.group}`]: reason
        })
      });
    }
    return show(`<div class="card">${qHead(q)}${vsHtml(q, null)}
      <div class="note" style="text-align:center;margin-top:18px">🗣️ 모둠 토의 시간이에요!<br>모둠장이 최종 답을 제출하면 여기에 나타나요.</div></div>`);
  }
  if (!myAfter) {
    show(`<div class="card">${qHead(q)}
      <div class="done" style="margin:0 0 16px">우리 모둠의 답은 <span class="pill ${grpChoice.choice}">${grpChoice.choice}</span></div>
      <h2>토의를 마친 지금, 내 생각은?</h2><p class="sub">모둠 답과 달라도 괜찮아요. 지금 내 생각을 골라 주세요.</p>
      <div id="vs" style="margin-top:12px">${vsHtml(q, null)}</div><div class="err" id="err"></div></div>`);
    document.querySelectorAll("#vs .opt").forEach(b => b.onclick = async () => {
      try { await set(P(`after/${q}/${me}`), { choice: b.dataset.side, ts: serverTimestamp() }); }
      catch (e) { document.getElementById("err").textContent = "제출하지 못했어요. 다시 눌러 주세요."; }
    });
    return;
  }
  renderMine(q, "제출 완료! 다른 모둠을 기다려 주세요.");
}
