// 코드 가려 보기 — 해석 전체 듣기 (flows 16-3, AC-123~129, ADR-0011)
// 브라우저 내장 음성(Web Speech API)으로 줄마다 "n번 줄. <해석>"을 차례로 읽는다.
// 저장 칸을 쓰지 않는다(AC-129). 켜고 끄는 설정 없이 누를 때만 읽는다.

export const LANG = 'ko-KR';
export const RATE = 1.0;   // A18: 필드워드와 같은 기본 빠르기

export const supported = () => typeof window !== 'undefined' && 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function';

// 코드 표시 기호(`)를 뺀 글. 코드 자체는 읽지 않는다
export const plainText = (s) => String(s || '').replace(/`/g, '').replace(/\s+/g, ' ').trim();

// 읽을 목록. hideLine(답하기 전 가린 줄)은 빼서 0번 읽는다 (AC-126)
export function readList(explain, hideLine = null) {
  return (explain || [])
    .map((e, i) => ({ line: i, text: `${i + 1}번 줄. ${plainText(e)}` }))
    .filter((it) => it.line !== hideLine && it.text.length > `${it.line + 1}번 줄. `.length);
}

// 결과 상자 읽기 (AC-132): 상태 이름 1개 → 풀이 문장을 화면 순서대로. 줄 강조는 없다(line -1)
export function textList(status, sentences = []) {
  return [status, ...sentences].map((t) => ({ line: -1, text: plainText(t) })).filter((it) => it.text);
}

let session = 0;
let onStop = null;

function koVoice() {
  const list = window.speechSynthesis.getVoices() || [];
  return list.find((v) => v.lang === LANG) || list.find((v) => (v.lang || '').toLowerCase().startsWith('ko')) || null;
}

// 남은 읽기를 0개로 (AC-127). 화면을 다시 그릴 때마다 부른다
export function stop() {
  session += 1;
  const cb = onStop; onStop = null;
  if (supported()) window.speechSynthesis.cancel();
  if (cb) cb();
}

export const speaking = () => onStop !== null;

// items: readList 결과. onLine(line): 읽기 시작한 줄, onEnd(): 다 읽었거나 멈춤
export function speakAll(items, { onLine = () => {}, onEnd = () => {} } = {}) {
  stop();
  if (!supported() || !items.length) { onEnd(); return; }
  const my = session;
  onStop = onEnd;
  let k = 0;
  const next = () => {
    if (my !== session) return;
    if (k >= items.length) { onStop = null; onEnd(); return; }
    const it = items[k++];
    onLine(it.line);
    const u = new window.SpeechSynthesisUtterance(it.text);
    u.lang = LANG; u.rate = RATE;
    const v = koVoice(); if (v) u.voice = v;   // 한국어 목소리가 없으면 브라우저 기본 목소리
    u.onend = next;
    u.onerror = () => { if (my === session) { onStop = null; onEnd(); } };
    window.speechSynthesis.speak(u);
  };
  next();
}
