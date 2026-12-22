// ===== 교사 화면 =====
import { auth, db, isTeacher, QUESTIONS, GRADE, GROUP_COUNT, buildSteps, stepIndex, esc } from "./common.js?v=8";
import { signInWithEmailAndPassword, onAuthStateChanged, signOut, GoogleAuthProvider, signInWithPopup }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { ref, onValue, push, set, update, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const $app = document.getElementById("app");
const $hdr = document.getElementById("hdr");
const $sel = document.getElementById("sessSel");
const STUDENT_URL = new URL("index.html", location.href).href;

let all = {};             // 전체 세션
let activeSid = null;     // 진행 중 세션
let selSid = null;        // 보고 있는 세션
let viewQ = null;         // 결과 탭(null = 현재 문제 따라가기)
let showNames = false;    // 이름 표시
let showMissing = false;  // 미제출 번호 펼치기
let listening = false;
let focusMode = false;     // 결과만 크게 보기
let seen = null;          // 이미 화면에 나온 의견(새 의견 애니메이션용)

// ---------- 유틸 ----------
const list = o => Object.entries(o || {}).filter(([, v]) => v !== null && v !== undefined);
const at = (o, k) => (o ? o[k] : undefined);
const byNum = (a, b) => (+a[0]) - (+b[0]);
const pct = (n, t) => (t ? Math.round((n / t) * 100) : 0);
const fmtDate = ts => { if (!ts) return ""; const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const gradeOf = m => m?.grade ?? GRADE;
const sessLabel = m => `${gradeOf(m)}-${m.cls}반 · ${m.mode === "group" ? "모둠" : "개별"}${m.pace === "self" ? " · 각자" : ""} · ${fmtDate(m.createdAt)}`;
const nameOf = st => showNames ? esc(st?.name || "") : "•••";

// ---------- 로그인 ----------
onAuthStateChanged(auth, u => {
  if (!u) return renderLogin();
  if (!isTeacher(u)) {
    signOut(auth);
    return renderLogin("교사 계정이 아니에요. 등록된 교사 계정으로 로그인해 주세요.");
  }
  $hdr.style.display = "flex";
  if (!listening) startListening();
});

function renderLogin(msg = "") {
  $hdr.style.display = "none";
  $app.innerHTML = `<div class="card login"><h2>교사 로그인</h2>
    <input id="em" type="email" placeholder="이메일" autocomplete="username">
    <input id="pw" type="password" placeholder="비밀번호" autocomplete="current-password">
    <button class="btn main" id="lg" style="width:100%;padding:12px">로그인</button>
    <div style="display:flex;align-items:center;gap:8px;margin:14px 0;color:#6b6880;font-size:13px">
      <span style="flex:1;height:1px;background:#e4e0f5"></span>또는<span style="flex:1;height:1px;background:#e4e0f5"></span></div>
    <button class="btn ghost" id="gg" style="width:100%;padding:12px">
      <img src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg" alt="" style="width:18px;vertical-align:-4px;margin-right:6px">Google로 로그인</button>
    <p class="err" id="le">${esc(msg)}</p></div>`;
  document.getElementById("gg").onclick = async () => {
    try { await signInWithPopup(auth, new GoogleAuthProvider()); }
    catch (e) {
      const m = e.code === "auth/unauthorized-domain" ? "Firebase 콘솔에서 이 주소(승인된 도메인)를 추가해 주세요."
        : e.code === "auth/operation-not-allowed" ? "Firebase 콘솔에서 Google 로그인을 사용 설정해 주세요."
        : e.code === "auth/popup-closed-by-user" ? "" : "Google 로그인에 실패했어요. (" + e.code + ")";
      document.getElementById("le").textContent = m;
    }
  };
  const go = async () => {
    try { await signInWithEmailAndPassword(auth, em.value.trim(), pw.value); }
    catch (e) { document.getElementById("le").textContent = "이메일 또는 비밀번호를 확인해 주세요."; }
  };
  const em = document.getElementById("em"), pw = document.getElementById("pw");
  document.getElementById("lg").onclick = go;
  pw.onkeydown = e => { if (e.key === "Enter") go(); };
}

function startListening() {
  listening = true;
  onValue(ref(db, "control/activeSessionId"), s => { activeSid = s.val() || null; if (!selSid) selSid = activeSid; schedule(); });
  onValue(ref(db, "sessions"), s => { all = s.val() || {}; schedule(); });
}

// ---------- 렌더 예약 (드롭다운 조작 중에는 잠시 멈춤) ----------
let pending = false;
function schedule() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    const a = document.activeElement;
    if (a && a.tagName === "SELECT") { a.addEventListener("blur", schedule, { once: true }); return; }
    render();
  });
}

// ---------- 세션 계산 ----------
function ctx(sid) {
  const S = all[sid]; if (!S || !S.meta) return null;
  const m = S.meta;
  const cur = m.current || { q: -1, phase: "wait" };
  const students = list(S.students).sort(byNum);
  const linked = m.linked ? all[m.linked] : null;
  const baseAnswers = m.linked ? (linked?.answers) : S.answers;   // '개별 선택' 기준
  const presence = num => {
    const p = at(S.presence, num);
    if (!p || !p.online) return "off";
    return p.visible === false ? "away" : "on";
  };
  return { S, m, cur, students, linked, baseAnswers, presence, group: m.mode === "group" };
}

function submittedFor(c, num) {
  const { S, cur } = c;
  if (cur.phase === "answer") return !!at(at(S.answers, cur.q), num);
  if (cur.phase === "group") return !!at(at(S.after, cur.q), num);
  return null;
}

// 각자 속도로: 학생별 진도
function progressOf(c, num) {
  const { S, m } = c;
  const ph = (m.mode === "individual") ? ["answer"] : (m.linked ? ["group"] : ["answer", "group"]);
  let done = 0, qDone = [];
  QUESTIONS.forEach((_, q) => {
    let all = true;
    ph.forEach(p => {
      const ok = p === "answer" ? !!at(at(S.answers, q), num) : !!at(at(S.after, q), num);
      if (ok) done++; else all = false;
    });
    qDone.push(all);
  });
  return { done, total: ph.length * QUESTIONS.length, qDone };
}

function tally(obj) {
  let A = 0, B = 0;
  list(obj).forEach(([, v]) => { if (v.choice === "A") A++; else if (v.choice === "B") B++; });
  return { A, B, T: A + B };
}

// ---------- 메인 렌더 ----------
function render() {
  // 세션 선택 목록
  const ids = Object.keys(all).filter(k => all[k]?.meta).sort((a, b) => (all[b].meta.createdAt || 0) - (all[a].meta.createdAt || 0));
  if (selSid && !all[selSid]) selSid = activeSid || ids[0] || null;
  if (!selSid) selSid = activeSid || ids[0] || null;
  $sel.innerHTML = ids.length
    ? ids.map(k => `<option value="${k}" ${k === selSid ? "selected" : ""}>${k === activeSid ? "🔴 " : ""}${esc(sessLabel(all[k].meta))}${all[k].meta.status === "closed" ? " (종료)" : ""}</option>`).join("")
    : `<option>세션 없음</option>`;
  document.getElementById("nameBtn").textContent = showNames ? "🙈 이름 숨기기" : "👀 이름 보이기";

  const c = selSid ? ctx(selSid) : null;
  if (!c) {
    $app.innerHTML = `<div class="card" style="text-align:center;padding:60px"><h2>아직 세션이 없어요</h2>
      <p class="sub">위의 <b>＋ 새 세션</b>을 눌러 반과 활동 방식을 고르고 시작하세요.</p></div>`;
    return;
  }
  document.body.classList.toggle("focus", focusMode);
  if (focusMode) { $app.innerHTML = focusHtml(c); bindFocus(c); return; }
  $app.innerHTML = controlHtml(c) + stageHtml(c) + statsHtml(c) + resultsHtml(c) + rosterHtml(c);
  bindAfterRender(c);
}

// ---------- 결과만 크게 보기 ----------
function focusHtml(c) {
  const { S, m, cur, baseAnswers } = c;
  const vq = viewQ ?? Math.min(Math.max(cur.q, 0), QUESTIONS.length - 1);
  const Q = QUESTIONS[vq];
  const ans = at(baseAnswers, vq);
  const t = tally(ans);
  const fresh = seen !== null;
  if (!seen) seen = new Set();
  const isNew = k => { const n = fresh && !seen.has(k); seen.add(k); return n ? " new" : ""; };
  const side = s => `<div class="opt ${s}"><span class="tag">${s}</span><br>${esc(s === "A" ? Q.a : Q.b)}
    <div class="pct">${pct(t[s], t.T)}%</div><div class="cnt">${t[s]}명</div></div>`;
  const col = s => {
    const items = list(ans).filter(([, v]) => v.choice === s).sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0));
    return `<div><h3><span class="pill ${s}">${s}</span> ${items.length}명</h3>
      ${items.map(([n, v]) => `<div class="rs ${s}${isNew(`${vq}-${n}`)}">${esc(v.reason)}</div>`).join("") || `<p class="sub">아직 없어요</p>`}</div>`;
  };
  let groupPart = "";
  if (c.group) {
    const f = tally(at(S.after, vq));
    const gr = list(at(S.groupReason, vq)).sort(byNum);
    groupPart = `<div class="fsub">토의 후 내 생각</div>${barHtml(f)}
      ${gr.length ? `<div class="fsub">모둠 이유</div>${gr.map(([g, r]) => {
        const gc = at(at(S.groupChoice, vq), g)?.choice || "";
        return `<div class="rs ${gc}${isNew(`${vq}-g${g}`)}" style="font-size:19px"><b>${g}모둠 ${gc ? `<span class="pill ${gc}">${gc}</span>` : ""}</b> ${esc(r)}</div>`;
      }).join("")}` : ""}`;
  }
  const live = selSid === activeSid && m.status === "open" && m.pace !== "self";
  const steps = buildSteps(m), i = stepIndex(m), next = live ? steps[i + 1] : null;
  return `<div class="stage">
    <div class="fq"><span class="qnum">${vq + 1} / ${QUESTIONS.length}</span><span class="kw">${esc(Q.key)}</span>
      <span class="fcount">응답 ${t.T}명</span></div>
    <div class="vs">${side("A")}<div class="mid">VS</div>${side("B")}</div>
    ${groupPart}
    <div class="freasons">${col("A")}${col("B")}</div></div>
    <div class="fbar">
      <button class="btn ghost sm" id="fPrev" ${vq > 0 ? "" : "disabled"}>◀</button>
      <span class="qi">${vq + 1}번</span>
      <button class="btn ghost sm" id="fNext" ${vq < QUESTIONS.length - 1 ? "" : "disabled"}>▶</button>
      ${next ? `<button class="btn main sm" id="fStep">${nextLabel(next)} ▶</button>` : ""}
      <button class="btn sm" id="fClose">✕ 나가기</button>
    </div>`;
}

function bindFocus(c) {
  const $ = id => document.getElementById(id);
  const vq = viewQ ?? Math.min(Math.max(c.cur.q, 0), QUESTIONS.length - 1);
  if ($("fPrev")) $("fPrev").onclick = () => { viewQ = Math.max(0, vq - 1); render(); };
  if ($("fNext")) $("fNext").onclick = () => { viewQ = Math.min(QUESTIONS.length - 1, vq + 1); render(); };
  if ($("fClose")) $("fClose").onclick = () => { focusMode = false; render(); };
  if ($("fStep")) $("fStep").onclick = () => {
    const steps = buildSteps(c.m), s = steps[stepIndex(c.m) + 1]; if (!s) return;
    viewQ = null;
    update(ref(db, `sessions/${selSid}/meta`), { current: s });
  };
}

// ---------- 진행 컨트롤 ----------
function stepLabel(m, s) {
  if (!s) return "";
  if (s.phase === "wait") return "학생 입장 중";
  if (s.phase === "end") return "모든 문제 끝";
  const n = `${s.q + 1}번 문제`;
  return { answer: `${n} · 각자 선택 중`, group: `${n} · 모둠 토의 중`, reveal: `${n} · 결과 공개` }[s.phase];
}
function nextLabel(s) {
  if (!s) return "";
  if (s.phase === "end") return "마치기";
  if (s.phase === "reveal") return "결과 공개";
  if (s.phase === "group") return `${s.q + 1}번 모둠 토의 시작`;
  return `${s.q + 1}번 문제 열기`;
}

function controlHtml(c) {
  const { m } = c;
  const isActive = selSid === activeSid && m.status === "open";
  const steps = buildSteps(m), i = stepIndex(m);
  const next = steps[i + 1], prev = steps[i - 1];
  if (isActive && m.pace === "self") {
    const started = c.cur.phase !== "wait";
    return `<div class="card ctrl"><div class="state">${started ? "🏃 학생 각자 진행 중" : "학생 입장 중"}<small>${esc(sessLabel(m))}${m.linked && all[m.linked] ? ` · 연결: ${esc(sessLabel(all[m.linked].meta))}` : ""}</small></div>
      ${started ? "" : `<button class="btn main" id="startSelf" style="font-size:17px;padding:11px 20px">▶ 시작하기</button>`}
      <button class="btn" id="xlsx">📥 엑셀</button>
      <button class="btn red" id="endSess">세션 종료</button></div>`;
  }
  if (!isActive) {
    return `<div class="card ctrl"><div class="state">${esc(sessLabel(m))}<small>${m.status === "closed" ? "종료된 세션 · 결과 보기" : "진행 중이 아닌 세션"}</small></div>
      <button class="btn" id="reopen">다시 열기</button>
      <button class="btn main" id="xlsx">📥 엑셀 다운로드</button></div>`;
  }
  return `<div class="card ctrl">
    <div class="state">${stepLabel(m, steps[i])}<small>${esc(sessLabel(m))}${m.linked && all[m.linked] ? ` · 연결: ${esc(sessLabel(all[m.linked].meta))}` : ""}</small></div>
    <button class="btn ghost" id="prev" ${prev ? "" : "disabled"}>◀ 이전</button>
    ${next ? `<button class="btn main" id="next" style="font-size:17px;padding:11px 20px">${nextLabel(next)} ▶</button>` : ""}
    <button class="btn" id="xlsx">📥 엑셀</button>
    <button class="btn red" id="endSess">세션 종료</button></div>`;
}

// ---------- 무대(화면 공유용) ----------
function stageHtml(c) {
  const { S, m, cur, students } = c;
  if (selSid !== activeSid || m.status !== "open") return "";
  if (cur.phase === "wait") {
    const on = students.filter(([n]) => c.presence(n) !== "off").length;
    return `<div class="card stage"><div class="waitbox"><div id="qr"></div>
      <div><div class="sub" style="font-weight:700">QR을 찍거나 주소로 들어오세요</div>
      <div class="url">${esc(STUDENT_URL)}</div>
      <div style="margin-top:14px;font-size:22px;font-weight:800">${gradeOf(m)}학년 ${esc(m.cls)}반 · ${c.group ? "👥 모둠" : "🙋 개별"} — 입장 <span style="color:var(--main)">${on}명</span></div></div></div></div>`;
  }
  if (m.pace === "self") {
    const total = students.length;
    const prog = students.map(([n]) => progressOf(c, n));
    const fin = prog.filter(p => p.done === p.total).length;
    const rows = QUESTIONS.map((Q, q) => {
      const k = prog.filter(p => p.qDone[q]).length;
      return `<div style="display:grid;grid-template-columns:60px 1fr;gap:10px;align-items:center;margin:6px 0"><b>${q + 1}번</b>
        <div class="bar" style="margin:0">${k ? `<div style="flex:${k};background:var(--main)">${k}명</div>` : ""}${total - k ? `<div style="flex:${total - k};background:#eee;color:#999">${k ? "" : "0명"}</div>` : ""}</div></div>`;
    }).join("");
    return `<div class="card stage"><h2>진행 현황 <span class="sub" style="font-size:16px">8문제 모두 끝낸 학생 <b style="color:var(--main)">${fin}</b> / ${total}명</span></h2>${rows}</div>`;
  }
  if (cur.phase === "end") {
    return `<div class="card stage" style="text-align:center;padding:40px"><div style="font-size:60px">🎉</div>
      <h2 style="font-size:30px">8문제 모두 끝!</h2><p class="sub">아래 결과 탭에서 문제별 결과를 다시 볼 수 있어요.</p></div>`;
  }
  const q = cur.q, Q = QUESTIONS[q];
  let t = null, label = "";
  if (cur.phase === "reveal") {
    t = c.group ? tally(at(S.after, q)) : tally(at(S.answers, q));
    label = c.group ? "토의 후 내 생각" : "";
  }
  const side = s => `<div class="opt ${s}"><span class="tag">${s}</span><br>${esc(s === "A" ? Q.a : Q.b)}
    ${t ? `<div class="pct">${pct(t[s], t.T)}%</div><div class="cnt">${t[s]}명${label ? ` · ${label}` : ""}</div>` : ""}</div>`;
  return `<div class="card stage"><div class="qhead"><span class="qnum">${q + 1} / ${QUESTIONS.length}</span><span class="kw">${esc(Q.key)}</span></div>
    <div class="vs">${side("A")}<div class="mid">VS</div>${side("B")}</div>
    ${cur.phase === "reveal" ? `<div class="talk">💬 ${esc(Q.talk)}</div>` : ""}</div>`;
}

// ---------- 제출 현황 ----------
function statsHtml(c) {
  const { S, m, cur, students } = c;
  if (selSid !== activeSid || m.status !== "open") return "";
  if (m.pace === "self" && cur.phase !== "wait") {
    const onS = students.filter(([n]) => c.presence(n) !== "off");
    const offS = students.filter(([n]) => c.presence(n) === "off");
    const awayS = students.filter(([n]) => c.presence(n) === "away");
    const ns = arr => arr.map(([n]) => `${n}번`).join(", ");
    const going = students.map(([n]) => [n, progressOf(c, n)]).filter(([, p]) => p.done < p.total);
    return `<div class="card"><div class="stats">
      <div class="stat">접속 <b>${onS.length}</b>명</div>
      ${awayS.length ? `<div class="stat warn">🟡 다른 화면 ${awayS.length}명 · ${ns(awayS)}</div>` : ""}
      ${offS.length ? `<div class="stat warn">⚪ 연결 끊김 ${offS.length}명 · ${ns(offS)}</div>` : ""}
      ${going.length ? `<button class="btn ghost" id="missBtn">아직 진행 중 ${going.length}명 ${showMissing ? "▲" : "▼"}</button>` : ""}
      </div>
      ${showMissing && going.length ? `<div style="margin-top:10px;font-weight:700">${going.map(([n, p]) => `${n}번(${p.done}/${p.total})`).join(", ")}</div>` : ""}
      <div class="legend" style="margin-top:8px">🟢 게임 화면 보는 중 · 🟡 다른 탭/앱으로 나감 · ⚪ 연결 끊김 (태블릿 화면이 꺼져도 잠깐 ⚪가 돼요)</div></div>`;
  }
  const on = students.filter(([n]) => c.presence(n) !== "off");
  const off = students.filter(([n]) => c.presence(n) === "off");
  const away = students.filter(([n]) => c.presence(n) === "away");
  const tracking = cur.phase === "answer" || cur.phase === "group";
  const done = tracking ? students.filter(([n]) => submittedFor(c, n)) : [];
  const missing = tracking ? students.filter(([n]) => !submittedFor(c, n)) : [];
  const nums = arr => arr.map(([n]) => `${n}번`).join(", ");
  let groupStat = "";
  if (cur.phase === "group") {
    const gs = list(S.groupMembers).length;
    const gd = list(at(S.groupChoice, cur.q)).length;
    groupStat = `<div class="stat">모둠 최종 제출 <b>${gd}</b> / ${gs}모둠</div>`;
  }
  return `<div class="card"><div class="stats">
    ${tracking ? `<div class="stat">${cur.phase === "group" ? "토의 후 내 생각 " : "제출 "}<b>${done.length}</b> / 접속 ${on.length}명</div>` : `<div class="stat">접속 <b>${on.length}</b>명</div>`}
    ${groupStat}
    ${away.length ? `<div class="stat warn">🟡 다른 화면 ${away.length}명 · ${nums(away)}</div>` : ""}
    ${off.length ? `<div class="stat warn">⚪ 연결 끊김 ${off.length}명 · ${nums(off)}</div>` : ""}
    ${tracking && missing.length ? `<button class="btn ghost" id="missBtn">미제출 ${missing.length}명 ${showMissing ? "▲" : "▼"}</button>` : ""}
    </div>
    ${tracking && showMissing && missing.length ? `<div style="margin-top:10px;font-weight:700">아직 안 낸 학생: ${nums(missing)}</div>` : ""}
    <div class="legend" style="margin-top:8px">🟢 게임 화면 보는 중 · 🟡 다른 탭/앱으로 나감 · ⚪ 연결 끊김 (태블릿 화면이 꺼져도 잠깐 ⚪가 돼요)</div></div>`;
}

// ---------- 결과 ----------
function resultsHtml(c) {
  const { S, m, cur } = c;
  const open = m.status === "open" && selSid === activeSid;
  let vq = viewQ ?? Math.min(Math.max(cur.q, 0), QUESTIONS.length - 1);
  const tabs = QUESTIONS.map((_, i) => `<button data-q="${i}" class="${i === vq ? "on" : ""}">${i + 1}번</button>`).join("");
  const hidden = open && m.pace !== "self" && ((vq === cur.q && cur.phase !== "reveal") || (cur.phase !== "end" && vq > cur.q));
  let body;
  if (hidden) {
    body = `<p class="sub" style="padding:20px;text-align:center">🔒 아직 결과 공개 전이에요. <b>결과 공개</b>를 누르면 보여요.</p>`;
  } else {
    body = (c.group ? groupCompareHtml(c, vq) : "") + individualHtml(c, vq);
  }
  return `<div class="card"><h2>문제별 결과</h2><div class="tabs">${tabs}</div>
    <div style="font-weight:700;margin-bottom:12px">${vq + 1}. <span style="color:var(--a)">A</span> ${esc(QUESTIONS[vq].a)} <span class="sub">vs</span> <span style="color:var(--b)">B</span> ${esc(QUESTIONS[vq].b)}</div>
    ${body}</div>`;
}

function barHtml(t) {
  if (!t.T) return `<div class="bar"><div style="flex:1;color:#888">아직 응답 없음</div></div>`;
  return `<div class="bar">${t.A ? `<div class="A" style="flex:${t.A}">A ${pct(t.A, t.T)}% (${t.A})</div>` : ""}${t.B ? `<div class="B" style="flex:${t.B}">B ${pct(t.B, t.T)}% (${t.B})</div>` : ""}</div>`;
}

function individualHtml(c, q) {
  const { S, baseAnswers } = c;
  const ans = at(baseAnswers, q);
  const t = tally(ans);
  const studentsMap = c.linked && c.m.linked ? c.linked.students : S.students;
  const col = side => {
    const items = list(ans).filter(([, v]) => v.choice === side).sort(byNum);
    return `<div class="col"><h3><span class="pill ${side}">${side}</span> ${items.length}명</h3>
      ${items.map(([n, v]) => `<div class="rs ${side}">${esc(v.reason)}${showNames ? `<br><small>${n}번 ${esc(at(studentsMap, n)?.name || "")}</small>` : ""}</div>`).join("") || `<p class="sub">없음</p>`}</div>`;
  };
  return `<h3 style="margin-top:6px">${c.group ? (c.m.linked ? "개별 선택 (연결된 1교시 세션)" : "각자 선택 (토의 전)") : "선택 결과"}</h3>
    ${barHtml(t)}<div class="reasons" style="margin-top:12px">${col("A")}${col("B")}</div>`;
}

function groupCompareHtml(c, q) {
  const { S, baseAnswers } = c;
  const groups = list(S.groupMembers).sort(byNum);
  const baseQ = at(baseAnswers, q), afterQ = at(S.after, q);
  let bA = 0, bT = 0, aA = 0, aT = 0, gA = 0, gB = 0, flipsTotal = 0;
  const rows = groups.map(([g, mem]) => {
    const members = list(mem).map(([n]) => n);
    let iA = 0, iB = 0, none = 0, fA = 0, fB = 0, flips = 0;
    members.forEach(n => {
      const b = at(baseQ, n)?.choice, a = at(afterQ, n)?.choice;
      if (b === "A") iA++; else if (b === "B") iB++; else none++;
      if (a === "A") fA++; else if (a === "B") fB++;
      if (b && a && a !== b) flips++;
    });
    bA += iA; bT += iA + iB; aA += fA; aT += fA + fB; flipsTotal += flips;
    const gc = at(at(S.groupChoice, q), g)?.choice;
    if (gc === "A") gA++; else if (gc === "B") gB++;
    const majority = iA > iB ? "A" : iB > iA ? "B" : null;
    const flipped = gc && majority && gc !== majority;
    const reason = at(at(S.groupReason, q), g);
    return `<tr><td><b>${g}모둠</b></td><td>${members.length}명</td>
      <td>A ${iA} · B ${iB}${none ? ` <span class="sub">(기록 없음 ${none})</span>` : ""}</td>
      <td>${gc ? `<span class="pill ${gc}">${gc}</span>${flipped ? ` <span class="flip">← 뒤집힘!</span>` : ""}` : `<span class="pill none">대기</span>`}</td>
      <td>A ${fA} · B ${fB}</td><td>${flips ? `<b>${flips}명</b>` : "0"}</td>
      <td style="text-align:left;max-width:320px">${reason ? esc(reason) : `<span class="sub">-</span>`}</td></tr>`;
  }).join("");
  return `<h3>토의 전후 비교</h3>
    <div class="summary">
      <div class="box">개별 선택<b>A ${pct(bA, bT)}%</b><span class="sub">${bA}/${bT}명</span></div><span class="arrow">→</span>
      <div class="box">모둠 최종<b>A ${gA} · B ${gB}</b><span class="sub">모둠 수</span></div><span class="arrow">→</span>
      <div class="box">토의 후 내 생각<b>A ${pct(aA, aT)}%</b><span class="sub">${aA}/${aT}명</span></div>
      <div class="box" style="background:#fff0ee">생각을 바꾼 학생<b class="flip">${flipsTotal}명</b></div>
    </div>
    ${groups.length ? `<table><tr><th>모둠</th><th>인원</th><th>개별 선택</th><th>모둠 최종</th><th>토의 후</th><th>생각 바뀜</th><th>모둠 이유</th></tr>${rows}</table>` : `<p class="sub">아직 모둠이 없어요.</p>`}
    <hr style="border:0;border-top:1px solid var(--line);margin:20px 0">`;
}

// ---------- 명단 ----------
function rosterHtml(c) {
  const { S, m, students, cur } = c;
  const live = selSid === activeSid && m.status === "open";
  const dot = n => ({ on: "🟢", away: "🟡", off: "⚪" }[c.presence(n)]);
  const card = ([n, st]) => {
    const sub = live && m.pace !== "self" ? submittedFor(c, n) : null;
    const pg = m.pace === "self" ? progressOf(c, n) : null;
    const gOpts = Array.from({ length: GROUP_COUNT }, (_, i) => `<option value="${i + 1}" ${String(i + 1) === String(st.group) ? "selected" : ""}>${i + 1}모둠</option>`).join("");
    return `<div class="st ${sub ? "sub-ok" : ""}"><div class="top"><span>${n}번 ${st.leader ? "👑" : ""}</span>
      <span>${live ? dot(n) : ""} ${pg ? (pg.done === pg.total ? "✅" : `${pg.done}/${pg.total}`) : sub === null ? "" : sub ? "✅" : "⬜"}</span></div>
      <div class="nm">${nameOf(st)}</div>
      <div class="acts">
        ${c.group ? `<select class="mv" data-n="${n}" style="font-size:12px;padding:2px;border-radius:6px">${gOpts}</select>
          ${!st.leader ? `<button class="btn sm mk" data-n="${n}" title="모둠장으로 지정">👑</button>` : ""}` : ""}
        <button class="btn sm red kick" data-n="${n}" title="이 번호를 다른 기기에서 다시 들어올 수 있게 풀어 줘요">기기 해제</button>
      </div></div>`;
  };
  let inner;
  if (c.group) {
    const groups = list(S.groupMembers).sort(byNum);
    const stMap = Object.fromEntries(students);
    inner = groups.map(([g, mem]) => {
      const ms = list(mem).map(([n]) => [n, stMap[n]]).filter(([, s]) => s).sort(byNum);
      const hasLeader = ms.some(([, s]) => s.leader);
      return `<div class="gbox"><h3>${g}모둠 <span class="sub">${ms.length}명</span>${hasLeader ? "" : ` <span class="flip" style="font-size:14px">모둠장 없음! 👑를 눌러 지정해 주세요</span>`}</h3>
        <div class="roster">${ms.map(card).join("")}</div></div>`;
    }).join("") || `<p class="sub">아직 입장한 학생이 없어요.</p>`;
  } else {
    inner = students.length ? `<div class="roster">${students.map(card).join("")}</div>` : `<p class="sub">아직 입장한 학생이 없어요.</p>`;
  }
  return `<div class="card"><h2>학생 명단 <span class="sub" style="font-size:15px">${students.length}명</span></h2>
    <p class="legend">'기기 해제'는 학생이 다른 기기로 바꿔야 할 때만 눌러 주세요. 이미 낸 답은 지워지지 않아요.</p>${inner}</div>`;
}

// ---------- 이벤트 ----------
function bindAfterRender(c) {
  const $ = id => document.getElementById(id);
  const M = `sessions/${selSid}`;
  if ($("qr") && window.QRCode) new QRCode($("qr"), { text: STUDENT_URL, width: 200, height: 200 });

  const steps = buildSteps(c.m), i = stepIndex(c.m);
  if ($("next")) $("next").onclick = () => {
    const s = steps[i + 1]; if (!s) return;
    viewQ = null;
    update(ref(db, `${M}/meta`), { current: s });
  };
  if ($("prev")) $("prev").onclick = () => {
    const s = steps[i - 1]; if (!s) return;
    if (!confirm(`'${stepLabel(c.m, s)}' 단계로 돌아갈까요?`)) return;
    viewQ = null;
    update(ref(db, `${M}/meta`), { current: s });
  };
  if ($("endSess")) $("endSess").onclick = async () => {
    if (!confirm("세션을 종료할까요? 학생 화면이 '수업이 끝났어요'로 바뀌어요.")) return;
    await update(ref(db), { [`${M}/meta/status`]: "closed", "control/activeSessionId": null });
  };
  if ($("reopen")) $("reopen").onclick = async () => {
    if (!confirm("이 세션을 다시 열까요? 지금 진행 중인 다른 세션은 종료돼요.")) return;
    const u = { [`${M}/meta/status`]: "open", "control/activeSessionId": selSid };
    if (activeSid && activeSid !== selSid) u[`sessions/${activeSid}/meta/status`] = "closed";
    await update(ref(db), u);
  };
  if ($("startSelf")) $("startSelf").onclick = () => update(ref(db, `${M}/meta`), { current: { q: 0, phase: "self" } });
  if ($("xlsx")) $("xlsx").onclick = () => exportXlsx(c);
  if ($("missBtn")) $("missBtn").onclick = () => { showMissing = !showMissing; render(); };
  document.querySelectorAll(".tabs button").forEach(b => b.onclick = () => { viewQ = +b.dataset.q; render(); });

  document.querySelectorAll(".kick").forEach(b => b.onclick = async () => {
    const n = b.dataset.n;
    if (!confirm(`${n}번의 기기 연결을 풀까요?\n학생이 새 기기에서 같은 번호로 다시 들어올 수 있어요.`)) return;
    await update(ref(db, M), { [`roster/${n}`]: null, [`presence/${n}/online`]: false });
  });
  document.querySelectorAll(".mv").forEach(s => s.onchange = async () => {
    const n = s.dataset.n, ng = s.value, st = c.S.students[n], og = String(st.group);
    if (ng === og) return;
    const u = { [`students/${n}/group`]: ng, [`students/${n}/leader`]: false,
                [`groupMembers/${og}/${n}`]: null, [`groupMembers/${ng}/${n}`]: true };
    if (String(at(c.S.groupLeaders, og)) === String(n)) u[`groupLeaders/${og}`] = null;
    await update(ref(db, M), u);
    s.blur();
  });
  document.querySelectorAll(".mk").forEach(b => b.onclick = async () => {
    const n = b.dataset.n, g = String(c.S.students[n].group);
    const old = at(c.S.groupLeaders, g);
    const u = { [`groupLeaders/${g}`]: n, [`students/${n}/leader`]: true };
    if (old && String(old) !== String(n) && c.S.students[old]) u[`students/${old}/leader`] = false;
    await update(ref(db, M), u);
  });
}

// 상단 버튼
$sel.onchange = () => { selSid = $sel.value; viewQ = null; showMissing = false; render(); };
document.getElementById("nameBtn").onclick = () => { showNames = !showNames; render(); };
document.getElementById("focusBtn").onclick = () => { focusMode = true; seen = null; render(); window.scrollTo(0, 0); };
document.addEventListener("keydown", e => {
  if (!focusMode) return;
  const c = selSid ? ctx(selSid) : null; if (!c) return;
  const vq = viewQ ?? Math.min(Math.max(c.cur.q, 0), QUESTIONS.length - 1);
  if (e.key === "Escape") { focusMode = false; render(); }
  if (e.key === "ArrowLeft" && vq > 0) { viewQ = vq - 1; render(); }
  if (e.key === "ArrowRight" && vq < QUESTIONS.length - 1) { viewQ = vq + 1; render(); }
});
document.getElementById("outBtn").onclick = () => signOut(auth).then(() => location.reload());

// ---------- 새 세션 ----------
const $modal = document.getElementById("modal");
const mode = () => document.querySelector('input[name="mMode"]:checked').value;
function refreshLinkOptions() {
  const cls = document.getElementById("mCls").value;
  const grade = document.getElementById("mGrade").value;
  const wrap = document.getElementById("mLinkWrap");
  wrap.style.display = mode() === "group" ? "block" : "none";
  const cands = Object.entries(all).filter(([, s]) => s?.meta && s.meta.mode === "individual" && String(s.meta.cls) === String(cls) && String(gradeOf(s.meta)) === String(grade))
    .sort((a, b) => (b[1].meta.createdAt || 0) - (a[1].meta.createdAt || 0));
  document.getElementById("mLink").innerHTML =
    cands.map(([k, s], i) => `<option value="${k}" ${i === 0 ? "selected" : ""}>${esc(sessLabel(s.meta))} · ${list(s.students).length}명</option>`).join("")
    + `<option value="" ${cands.length ? "" : "selected"}>연결 안 함 (이 세션에서 각자 선택부터)</option>`;
}
document.getElementById("newBtn").onclick = () => { document.getElementById("mErr").textContent = ""; refreshLinkOptions(); $modal.classList.add("on"); };
document.getElementById("mCancel").onclick = () => $modal.classList.remove("on");
document.getElementById("mCls").oninput = refreshLinkOptions;
document.getElementById("mGrade").onchange = refreshLinkOptions;
document.querySelectorAll('input[name="mMode"]').forEach(r => r.onchange = refreshLinkOptions);
document.getElementById("mOk").onclick = async () => {
  const cls = parseInt(document.getElementById("mCls").value, 10);
  const grade = parseInt(document.getElementById("mGrade").value, 10);
  if (!(cls >= 1 && cls <= 20)) { document.getElementById("mErr").textContent = "반을 입력해 주세요."; return; }
  if (activeSid && all[activeSid]?.meta?.status === "open" &&
      !confirm("지금 진행 중인 세션이 있어요. 그 세션을 종료하고 새로 시작할까요?")) return;
  const md = mode();
  const pace = document.querySelector('input[name="mPace"]:checked').value;
  const linked = md === "group" ? (document.getElementById("mLink").value || null) : null;
  const newRef = push(ref(db, "sessions"));
  const u = {
    [`sessions/${newRef.key}/meta`]: { grade, cls, mode: md, pace, linked, status: "open", createdAt: serverTimestamp(), current: { q: -1, phase: "wait" } },
    "control/activeSessionId": newRef.key
  };
  if (activeSid && all[activeSid]?.meta?.status === "open") u[`sessions/${activeSid}/meta/status`] = "closed";
  try {
    await update(ref(db), u);
    selSid = newRef.key; viewQ = null; showMissing = false;
    $modal.classList.remove("on");
  } catch (e) { document.getElementById("mErr").textContent = "만들지 못했어요: " + e.message; }
};

// ---------- 엑셀 ----------
function exportXlsx(c) {
  const { S, m, students, baseAnswers } = c;
  const wb = XLSX.utils.book_new();
  // 1) 학생별
  const rows = students.map(([n, st]) => {
    const r = { 반: `${gradeOf(m)}-${m.cls}`, 번호: +n, 이름: st.name };
    if (c.group) { r["모둠"] = st.group ? +st.group : ""; r["모둠장"] = st.leader ? "O" : ""; }
    QUESTIONS.forEach((_, q) => {
      const a = at(at(baseAnswers, q), n);
      r[`Q${q + 1} ${c.group ? "개별 선택" : "선택"}`] = a?.choice || "";
      r[`Q${q + 1} 이유`] = a?.reason || "";
      if (c.group) {
        r[`Q${q + 1} 모둠 답`] = at(at(S.groupChoice, q), st.group)?.choice || "";
        r[`Q${q + 1} 토의 후`] = at(at(S.after, q), n)?.choice || "";
      }
    });
    return r;
  });
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), "학생별");
  // 2) 문제별 요약
  const sum = QUESTIONS.map((Q, q) => {
    const t = tally(at(baseAnswers, q));
    const r = { 문제: q + 1, 키워드: Q.key, A: Q.a, B: Q.b, "A 명": t.A, "B 명": t.B, "A 비율(%)": pct(t.A, t.T) };
    if (c.group) { const f = tally(at(S.after, q)); r["토의 후 A 명"] = f.A; r["토의 후 B 명"] = f.B; r["토의 후 A 비율(%)"] = pct(f.A, f.T); }
    return r;
  });
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sum), "문제별 요약");
  // 3) 모둠별
  if (c.group) {
    const gRows = [];
    list(S.groupMembers).sort(byNum).forEach(([g, mem]) => {
      const members = list(mem).map(([n]) => n);
      QUESTIONS.forEach((_, q) => {
        let iA = 0, iB = 0, fA = 0, fB = 0, flips = 0;
        members.forEach(n => {
          const b = at(at(baseAnswers, q), n)?.choice, a = at(at(S.after, q), n)?.choice;
          if (b === "A") iA++; else if (b === "B") iB++;
          if (a === "A") fA++; else if (a === "B") fB++;
          if (a && b && a !== b) flips++;
        });
        gRows.push({ 모둠: +g, 문제: q + 1, 인원: members.length, "개별 A": iA, "개별 B": iB,
          "모둠 최종": at(at(S.groupChoice, q), g)?.choice || "", "모둠 이유": at(at(S.groupReason, q), g) || "",
          "토의 후 A": fA, "토의 후 B": fB, "생각 바뀐 학생": flips });
      });
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(gRows), "모둠별");
  }
  const d = new Date(m.createdAt || Date.now());
  const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  XLSX.writeFile(wb, `밸런스게임_${gradeOf(m)}-${m.cls}반_${c.group ? "모둠" : "개별"}_${ds}.xlsx`);
}
