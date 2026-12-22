// ===== AI 윤리 밸런스 게임 : 공통 설정 =====
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

export const firebaseConfig = {
  apiKey: "AIzaSyCRqDIjWw3sw568YKxZXRtafDJhcoBiono",
  authDomain: "ai-ethics-game-fad1c.firebaseapp.com",
  databaseURL: "https://ai-ethics-game-fad1c-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "ai-ethics-game-fad1c",
  storageBucket: "ai-ethics-game-fad1c.firebasestorage.app",
  messagingSenderId: "1034943050626",
  appId: "1:1034943050626:web:7306b96ece1e15629b159b"
};

// 교사 계정 (여러 명 등록 가능) — UID 또는 이메일 중 하나만 맞으면 교사로 인정
export const TEACHER_UIDS = ["W2i4pSUoT6U5x7kuqKvdlbgRs1f2", "5PpKob38wmPpiZQXN9ZaIh1zB8m1", "24M9YdKR1CZfunSNTurMxLNOyo93"];
export const TEACHER_EMAILS = ["kite2@senedu.kr"];
export const isTeacher = u => !!u && (TEACHER_UIDS.includes(u.uid) ||
  TEACHER_EMAILS.includes((u.email || "").toLowerCase()));

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getDatabase(app);

export const GRADE = 2;          // 학년
export const MAX_GROUP = 6;      // 모둠 최대 인원
export const GROUP_COUNT = 8;    // 모둠 개수(선택지)
export const MIN_REASON = 10;    // 이유 최소 글자 수(공백 제외)

// ===== 문제 8개 =====
export const QUESTIONS = [
  { key: "개인정보",
    a: "AI가 내 유튜브 시청기록으로 만든 '성격 분석 리포트'가 반 단톡방에 공개",
    b: "AI가 내 사진첩으로 만든 '올해의 하이라이트 영상'이 가족 단톡방에 자동 공유",
    talk: "AI는 내 데이터로 나에 대해 얼마나 알아낼 수 있을까?" },
  { key: "프라이버시",
    a: "AI 챗봇과 나눈 대화 전체가 부모님께 공개",
    b: "내 검색 기록 전체가 담임쌤께 공개",
    talk: "AI 챗봇에게 한 말은 비밀일까?" },
  { key: "AI 복제·사칭",
    a: "내 말투를 학습한 AI가 나인 척 답장하다가 단톡방에 내가 절대 안 할 말을 보냄 (친구들은 내가 한 줄 앎)",
    b: "내 목소리로 만든 AI 노래가 점심시간 교내 방송에 나옴",
    talk: "AI가 내 이름으로 한 말은 누구 책임일까?" },
  { key: "알고리즘·필터버블",
    a: "1년 동안 알고리즘이 내가 제일 싫어하는 영상만 추천",
    b: "1년 동안 추천 없이 검색만 가능",
    talk: "추천 알고리즘은 내 생각을 얼마나 바꾸고 있을까?" },
  { key: "데이터 수집·동의",
    a: "AI 스피커가 내 혼잣말을 듣고 매주 가족에게 요약 보고",
    b: "폰 AI가 내 메모장을 친구들에게 랜덤으로 하루 1개씩 공유",
    talk: "내 데이터를 모으려면 무엇을 먼저 물어봐야 할까?" },
  { key: "AI 판정의 신뢰성",
    a: "AI로 숙제한 게 걸려서 전교 방송에 이름이 나옴",
    b: "직접 했는데 AI 판독기가 \"AI 작성 98%\" 판정 → 0점 처리, 아무도 안 믿어 줌",
    talk: "AI가 틀렸을 때 억울함은 누가 풀어 줄까?" },
  { key: "AI 편향·공정성",
    a: "AI 면접관이 내 표정만 보고 \"자신감 부족\"으로 탈락 처리",
    b: "사람 면접관이 첫인상만 보고 탈락 처리",
    talk: "AI의 판단은 사람보다 공정할까?" },
  { key: "저작권·창작",
    a: "내 그림을 AI가 허락 없이 학습해서 남이 돈을 벌고 나는 0원",
    b: "AI로 그린 그림으로 상을 받았는데 \"AI 작품\"이라는 소문이 퍼짐",
    talk: "AI로 만든 작품은 누구의 것일까?" }
];

// ===== 진행 단계 =====
// 개별 세션: 각자 선택 → 결과 공개
// 모둠 세션(개별 세션과 연결): 모둠 토의 → 결과 공개
// 모둠 세션(연결 없음): 각자 선택 → 모둠 토의 → 결과 공개
export function phasesFor(meta) {
  if (meta.mode === "individual") return ["answer", "reveal"];
  return meta.linked ? ["group", "reveal"] : ["answer", "group", "reveal"];
}

export function buildSteps(meta) {
  const s = [{ q: -1, phase: "wait" }];
  QUESTIONS.forEach((_, q) => phasesFor(meta).forEach(p => s.push({ q, phase: p })));
  s.push({ q: QUESTIONS.length, phase: "end" });
  return s;
}

export function stepIndex(meta) {
  const cur = meta.current || { q: -1, phase: "wait" };
  return buildSteps(meta).findIndex(s => s.q === cur.q && s.phase === cur.phase);
}

export const nonSpaceLen = s => (s || "").replace(/\s/g, "").length;

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
