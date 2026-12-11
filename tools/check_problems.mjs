#!/usr/bin/env node
// 문제 데이터 검사 도구 — 커밋 전에 개발자 PC에서 돌린다.
// 규칙 출처: docs/data-model.md 2-2 · 2-3 · 7-2, 수용 기준 AC-06~13 · AC-36 · AC-66 · AC-67 · AC-79~85(실전 읽기).
// 필드워드 용어 사전은 읽기만 한다(필드워드 저장소를 고치지 않는다).
//
// 사용: node tools/check_problems.mjs [--problems 경로] [--words 경로] [--glossary 경로] [--reading 경로] [--with-candidates]
//   --with-candidates: 검토 전 후보(docs/candidates/problems-candidates.json)를 승인된 문제 뒤에 붙여 함께 검사한다(후보만 따로는 선행 문제를 못 찾으므로).
//   파이썬 연습(site/data/python.json, --with-candidates면 docs/candidates/python-candidates.json도)은 이 PC의 파이썬으로 실제 실행해 검사한다(AC-114, A17).

import { Worker } from 'node:worker_threads';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as READING from '../site/js/reading.js'; // 실전 읽기 숫자(20~30줄 · 점 3~5개)는 사이트와 같은 상수를 쓴다

// ---- 규칙 숫자 (요구 문서의 숫자는 설명용 사본, 바꾸면 문서도 같이 고친다) ----
export const RUN_LIMIT_MS = 1000;          // AC-67 실행 상한 1초 (추론, AS-2)
export const CODE_MIN_LINES = 3;           // AC-08
export const CODE_MAX_LINES = 10;          // AC-08
export const MASKS_PER_PROBLEM = 2;        // AC-10
export const OPTIONS_PER_QUIZ = 4;         // AC-12
export const LEVEL_MIN = 1;                // A10 등급 1~4
export const LEVEL_MAX = 4;
export const PROTOTYPE_PROBLEMS = 40;      // AC-74: 검증 시작 전 40개, 등급마다 10개 (Q54, 옛 값 48). 모자라면 경고만
export const WORD_EX_MIN = 20;          // AC-135: 계산 예시(ex)가 있는 낱말 수 하한 (Q66, 2026-12-11)
export const PLAY_VALUE_MAX_CHARS = 20;    // 바꿔 보기 값은 짧은 글자만 (data-model 2-2)
export const IN_CODE_MAX = 4;              // 이 코드에서 이 용어는: 항목 4개까지 (맨 위 한 칸에 들어가게)
export const OUT_MAX_LINES = 4;            // ② 보기를 출력 모양으로 보여 주는 최대 줄 수 (넘으면 짧은 설명 글)

const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const PLAY_VALUE_RE = /^[0-9A-Za-z가-힣 ._-]+$/;

// ---- 출력 글자 규칙 (data-model 2-3): 글자는 그대로, 그 밖은 JSON, 띄어쓰기 하나로 잇기 ----
export function formatArgs(args) {
  return args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
}

// ---- 코드 실행: 새 vm 맥락, console.log만 둔다, 1초 상한 ----
// 예제마다 따로 도는 일꾼(worker thread)을 만들어 실행한다. 브라우저 runner.js(Web Worker)와 같은 방식이라,
// 동기 오류 · 1초 넘김 · 비동기 오류(처리되지 않은 Promise 거부)를 브라우저와 똑같이 잡는다.
// 일꾼 안에서는 vm 맥락에 console.log만 두고, 마이크로태스크까지 1초 상한 안에서 비운다(microtaskMode).
// 예제는 타이머(setTimeout)를 쓰지 않는다.
const WORKER_SRC = `
const vm = require('node:vm');
const { parentPort, workerData } = require('node:worker_threads');
const { lines, limitMs } = workerData;
const out = [];
const fmt = (a) => a.map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join(' ');
let asyncError = null;
process.on('unhandledRejection', (r) => { if (!asyncError) asyncError = String((r && r.message) || r); });
const done = (r) => parentPort.postMessage(r);
let script;
try { script = new vm.Script(lines.join(String.fromCharCode(10)), { filename: 'problem.js' }); }
catch (e) { done({ ok: false, kind: 'syntax', error: String(e && e.message), out, ms: 0 }); return; }
const context = vm.createContext({ console: { log: (...a) => out.push(fmt(a)) } }, { microtaskMode: 'afterEvaluate' });
const t0 = performance.now();
try { script.runInContext(context, { timeout: limitMs }); }
catch (e) {
  const kind = e && e.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? 'timeout' : 'runtime';
  done({ ok: false, kind, error: String(e && e.message), out, ms: performance.now() - t0 });
  return;
}
const ms = performance.now() - t0;
setImmediate(() => done(asyncError ? { ok: false, kind: 'runtime', error: asyncError, out, ms } : { ok: true, out, ms }));
`;

export function runCode(lines, limitMs = RUN_LIMIT_MS) {
  return new Promise((resolve) => {
    const w = new Worker(`(function(){${WORKER_SRC}})()`, { eval: true, workerData: { lines, limitMs } });
    let settled = false;
    const finish = (r) => { if (settled) return; settled = true; clearTimeout(guard); w.terminate(); resolve(r); };
    // 일꾼이 아예 답하지 않을 때를 대비한 안전장치(상한 + 1초)
    const guard = setTimeout(() => finish({ ok: false, kind: 'timeout', error: `${limitMs}ms 상한 넘음`, out: [], ms: limitMs }), limitMs + 1000);
    w.once('message', finish);
    w.once('error', (e) => finish({ ok: false, kind: 'runtime', error: String(e && e.message), out: [], ms: 0 }));
  });
}

// 파이썬 연습 실행: 개발자 PC의 파이썬으로 site/py/cm_run.py를 부른다(브라우저 Pyodide와 같은 도우미).
// 실행 시간(ms)은 파이썬 안에서 잰 값이고, 1초 상한은 자바스크립트와 같다(AC-112). 파이썬을 띄우는 시간은 넣지 않는다.
const PY_RUN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'py_run.py');
export function runPython(lines, limitMs = RUN_LIMIT_MS) {
  const r = spawnSync('python', ['-I', PY_RUN], { input: JSON.stringify({ src: lines.join(String.fromCharCode(10)) }), timeout: limitMs + 5000, encoding: 'utf8' });
  if (r.error || r.status !== 0) return Promise.resolve({ ok: false, kind: r.error && r.error.code === 'ETIMEDOUT' ? 'timeout' : 'runtime', error: String((r.error && r.error.message) || r.stderr).slice(0, 300), out: [], ms: limitMs });
  const res = JSON.parse(r.stdout);
  if (res.ok && res.ms > limitMs) return Promise.resolve({ ok: false, kind: 'timeout', error: `${limitMs}ms 상한 넘음`, out: res.out, ms: res.ms });
  return Promise.resolve(res);
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isInt = (n) => Number.isInteger(n);
const KIND_KO = { syntax: '문법 오류', runtime: '실행 중 오류', timeout: `${RUN_LIMIT_MS}ms 상한 넘음` };

// ---- 검사 본체 ----
// data: problems.json 내용, words: words.json 내용, glossary: Map(용어 id → 등급) 또는 null(용어 검사 건너뜀)
// opts.python: 파이썬 연습(실행은 runPython, 40개 목표 경고는 하지 않음)
export async function checkProblems(data, words, glossary, opts = {}) {
  const errors = [];
  const warnings = [];
  const runs = [];
  const err = (id, rule, msg) => errors.push({ id, rule, msg });
  const runner = opts.python ? runPython : runCode;
  const run = async (lines) => {
    const r = await runner(lines);
    runs.push(r.ms);
    return r;
  };

  const problems = Array.isArray(data && data.problems) ? data.problems : null;
  if (!problems) {
    err('-', 'file-shape', 'problems.json에 problems 목록이 없습니다.');
    return { errors, warnings, runs };
  }
  if (data.schema_version !== '1.0') err('-', 'schema-version', `schema_version은 "1.0"이어야 합니다(지금 ${data.schema_version}).`);
  const wordTable = (words && words.words) || {};

  const ids = new Set();
  for (const [i, p] of problems.entries()) {
    const id = p && typeof p.id === 'string' ? p.id : `#${i}`;
    if (!ID_RE.test(p.id || '')) err(id, 'id-format', 'id는 영어 소문자 · 숫자 · 하이픈만 씁니다.');
    if (ids.has(p.id)) err(id, 'id-dup', 'id가 겹칩니다.');
    ids.add(p.id);
  }

  for (const [i, p] of problems.entries()) {
    const id = p && typeof p.id === 'string' ? p.id : `#${i}`;
    const code = p.code;
    const n = Array.isArray(code) ? code.length : 0;
    const inRange = (line) => isInt(line) && line >= 0 && line < n;

    // 언어 · 용어 · 등급 (AC-06 · 07 · 09)
    const wantLang = opts.python ? 'python' : 'javascript'; // 파이썬 연습은 python.json에만 (AC-95)
    if (p.lang !== wantLang) err(id, 'lang', `lang은 "${wantLang}"이어야 합니다(AC-06 · 95).`);
    if (!Array.isArray(p.terms) || p.terms.length < 1) err(id, 'terms-empty', '필드워드 용어를 1개 이상 연결해야 합니다(AC-07).');
    if (!isInt(p.code_level) || p.code_level < LEVEL_MIN || p.code_level > LEVEL_MAX) err(id, 'code-level', `code_level은 ${LEVEL_MIN}~${LEVEL_MAX}입니다.`);
    if (glossary && Array.isArray(p.terms)) {
      const levels = [];
      for (const t of p.terms) {
        if (!glossary.has(t)) err(id, 'term-unknown', `필드워드에 없는 용어입니다: ${t}`);
        else levels.push(glossary.get(t));
      }
      if (levels.length === p.terms.length && isInt(p.code_level)) {
        const want = Math.max(p.code_level, ...levels);
        if (p.level !== want) err(id, 'level', `level은 max(용어 등급 ${levels.join(',')}, code_level ${p.code_level}) = ${want}이어야 합니다(지금 ${p.level}, AC-09).`);
      }
    } else if (isInt(p.code_level) && !(isInt(p.level) && p.level >= p.code_level && p.level <= LEVEL_MAX)) {
      err(id, 'level', 'level이 code_level보다 낮거나 범위 밖입니다.');
    }

    // 선행 문제 (AC-36)
    if (!Array.isArray(p.prereq)) err(id, 'prereq-shape', 'prereq는 목록이어야 합니다(없으면 []).');
    else for (const q of p.prereq) {
      if (q === p.id) err(id, 'prereq-self', '자기 자신을 선행 문제로 둘 수 없습니다.');
      else if (!ids.has(q)) err(id, 'prereq-unknown', `없는 선행 문제입니다: ${q}`);
    }

    // 코드 줄 수 (AC-08)
    if (!Array.isArray(code) || code.some((l) => typeof l !== 'string')) {
      err(id, 'code-shape', 'code는 글자 줄 목록이어야 합니다.');
      continue;
    }
    if (n < CODE_MIN_LINES || n > CODE_MAX_LINES) err(id, 'code-lines', `code는 ${CODE_MIN_LINES}~${CODE_MAX_LINES}줄입니다(지금 ${n}줄, AC-08).`);
    for (const key of ['explain', 'ko']) {
      if (!Array.isArray(p[key]) || p[key].length !== n) err(id, `${key}-lines`, `${key}는 code와 줄 수가 같아야 합니다(code ${n}줄).`);
    }

    // 덩어리 이름표 (AC-55)
    if (!Array.isArray(p.labels) || p.labels.length < 1) err(id, 'labels', '덩어리 이름표가 1개 이상 있어야 합니다(AC-55).');
    else {
      let prevTo = -1;
      for (const l of p.labels) {
        if (!inRange(l.from) || !inRange(l.to) || l.from > l.to) err(id, 'label-range', `이름표 범위가 잘못됐습니다: ${l.from}~${l.to}`);
        else if (l.from <= prevTo) err(id, 'label-overlap', `이름표가 겹치거나 순서가 뒤바뀌었습니다: ${l.from}~${l.to}`);
        if (!l.text) err(id, 'label-text', '이름표 글이 비었습니다.');
        if (isInt(l.to)) prevTo = Math.max(prevTo, l.to);
      }
    }

    // 이 코드에서 이 용어는 (in_code): 비유와 코드 줄을 잇는 1~4개 항목, 줄은 범위 안
    if (!Array.isArray(p.in_code) || p.in_code.length < 1 || p.in_code.length > IN_CODE_MAX) {
      err(id, 'in-code', `in_code(이 코드에서 이 용어는)는 1~${IN_CODE_MAX}개 항목이어야 합니다.`);
    } else {
      for (const it of p.in_code) {
        if (!it.text) err(id, 'in-code-text', 'in_code 항목 글이 비었습니다.');
        if (!Array.isArray(it.lines) || it.lines.length < 1 || !it.lines.every(inRange)) err(id, 'in-code-line', `in_code 줄 번호가 비었거나 범위 밖입니다: ${JSON.stringify(it.lines)}`);
      }
    }

    // 조각 풀이 (pieces): 줄마다 [코드 조각, 뜻] 1개 이상, 조각은 그 줄 안에 차례대로 들어 있어야 한다
    if (!Array.isArray(p.pieces) || p.pieces.length !== n) {
      err(id, 'pieces-lines', `pieces(조각 풀이)는 code와 줄 수가 같아야 합니다(code ${n}줄).`);
    } else {
      p.pieces.forEach((list, j) => {
        if (!Array.isArray(list) || list.length < 1) { err(id, 'pieces-empty', `${j + 1}번 줄 조각 풀이가 비었습니다.`); return; }
        let from = 0;
        for (const pc of list) {
          const [c, mean] = Array.isArray(pc) ? pc : [];
          if (!c || !mean) { err(id, 'piece-shape', `${j + 1}번 줄 조각은 [코드, 뜻]이어야 합니다.`); continue; }
          const at = code[j].indexOf(c, from);
          if (at < 0) { err(id, 'piece-order', `${j + 1}번 줄에 조각 "${c}"이(가) 차례대로 없습니다.`); continue; }
          from = at + c.length;
        }
      });
    }

    // 이름 풀이 (names): 코드에 실제로 있는 이름만
    for (const [name, mean] of Object.entries(p.names || {})) {
      if (!mean) err(id, 'name-mean', `이름 풀이가 비었습니다: ${name}`);
      if (!new RegExp(`(^|[^A-Za-z0-9_$])${name.replace(/\$/g, '\\$')}([^A-Za-z0-9_$]|$)`).test(code.join('\n'))) err(id, 'name-unknown', `코드에 없는 이름입니다: ${name}`);
    }

    // 낱말 (words.json에 있는 것만)
    for (const w of p.words || []) if (!wordTable[w]) err(id, 'word-unknown', `words.json에 없는 낱말입니다: ${w}`);

    // 원래 코드 실행 · 저장 출력 (data-model 2-2)
    const orig = await run(code);
    if (!orig.ok) {
      err(id, 'run-original', `원래 코드가 실행되지 않습니다(${KIND_KO[orig.kind]}: ${orig.error}).`);
    } else if (!p.outputs || !same(p.outputs.original, orig.out)) {
      err(id, 'output-original', `저장 출력이 실제와 다릅니다. 실제: ${JSON.stringify(orig.out)}`);
    }

    // 한 줄 실행 장면: 마지막 out = 저장 출력
    if (!Array.isArray(p.trace) || p.trace.length < 1) err(id, 'trace-empty', '한 줄 실행 장면(trace)이 없습니다.');
    else {
      for (const s of p.trace) if (!inRange(s.line)) err(id, 'trace-line', `trace의 줄 번호가 범위 밖입니다: ${s.line}`);
      const last = p.trace[p.trace.length - 1];
      if (p.outputs && !same(last.out, p.outputs.original)) err(id, 'trace-output', 'trace 마지막 장면의 out이 저장 출력과 다릅니다.');
    }

    // 가릴 줄 (AC-10 · 11) · 보기 (AC-12 · 13)
    if (!Array.isArray(p.masks) || p.masks.length !== MASKS_PER_PROBLEM) {
      err(id, 'mask-count', `가릴 줄 후보는 정확히 ${MASKS_PER_PROBLEM}개입니다(AC-10).`);
    }
    const maskLines = new Set();
    for (const [k, m] of (p.masks || []).entries()) {
      const tag = `masks[${k}]`;
      if (!inRange(m.line)) { err(id, 'mask-line', `${tag} 줄 번호가 범위 밖입니다: ${m.line}`); continue; }
      if (maskLines.has(m.line)) err(id, 'mask-dup', `${tag} 같은 줄을 두 번 가립니다: ${m.line}`);
      maskLines.add(m.line);
      const masked = await run(code.filter((_, j) => j !== m.line));
      if (!masked.ok) {
        err(id, `mask-${masked.kind}`, `${tag} ${m.line + 1}번 줄을 지우면 ${KIND_KO[masked.kind]}가 납니다(AC-11): ${masked.error}`);
      } else {
        if (orig.ok && same(masked.out, orig.out)) err(id, 'mask-same-output', `${tag} ${m.line + 1}번 줄을 지워도 출력이 같습니다(AC-11).`);
        if (!same(m.output, masked.out)) err(id, 'mask-output', `${tag} 저장 출력이 실제와 다릅니다. 실제: ${JSON.stringify(masked.out)}`);
        // ② 보기의 출력 줄(out): 출력이 짧으면 정답 보기는 출력 모양이어야 하고, 실제 실행 결과와 같아야 한다
        const right = (m.predict && Array.isArray(m.predict.options) ? m.predict.options : []).find((o) => o.correct === true);
        if (right) {
          if (right.out === undefined && masked.out.length <= OUT_MAX_LINES) err(id, 'predict-out-missing', `${tag} 출력이 ${OUT_MAX_LINES}줄 이하라 정답 보기에 출력 줄(out)이 있어야 합니다.`);
          if (right.out !== undefined && !same(right.out, masked.out)) err(id, 'predict-out', `${tag} 정답 보기의 출력 줄이 실제 실행 결과와 다릅니다. 실제: ${JSON.stringify(masked.out)}`);
        }
        for (const o of m.predict.options || []) {
          if (o.out !== undefined && (!Array.isArray(o.out) || o.out.length > OUT_MAX_LINES || o.out.some((l) => typeof l !== 'string'))) err(id, 'predict-out-shape', `${tag} 보기 출력 줄은 ${OUT_MAX_LINES}줄 이하의 글자 목록이어야 합니다: ${o.text}`);
        }
      }
      // ③ 보기의 코드 조각(code): 모두 있어야 하고, 정답은 가린 줄 안의 조각이어야 한다
      for (const o of (m.interpret && m.interpret.options) || []) {
        if (!o.code) err(id, 'interpret-code', `${tag} ③ 보기에 코드 조각(code)이 없습니다: ${o.text}`);
        else if (o.correct === true && !code[m.line].includes(o.code)) err(id, 'interpret-code-line', `${tag} ③ 정답 보기의 코드 조각이 ${m.line + 1}번 줄에 없습니다: ${o.code}`);
      }
      for (const quiz of ['predict', 'interpret']) checkOptions(id, `${tag}.${quiz}`, m[quiz], err);
    }

    // 자주 묻는 질문: 줄 번호(0부터)별
    for (const [key, list] of Object.entries(p.faq || {})) {
      if (!/^\d+$/.test(key) || !inRange(Number(key))) err(id, 'faq-line', `faq 줄 번호가 범위 밖입니다: ${key}`);
      for (const f of Array.isArray(list) ? list : []) if (!f.q || !f.a) err(id, 'faq-entry', `faq ${key}: q와 a가 모두 있어야 합니다.`);
    }

    // 바꿔 보기 (AC-52): 정해 둔 칸 · 값만, 값마다 1초 안에 끝나는지
    if (p.play) {
      for (const [k, s] of (p.play.slots || []).entries()) {
        const tag = `play.slots[${k}]`;
        if (!inRange(s.line)) { err(id, 'play-line', `${tag} 줄 번호가 범위 밖입니다.`); continue; }
        const hits = code[s.line].split(s.token).length - 1;
        if (!s.token || hits !== 1) { err(id, 'play-token', `${tag} 바꿀 글자 "${s.token}"가 ${s.line + 1}번 줄에 정확히 1번 있어야 합니다(지금 ${hits}번).`); continue; }
        if (!Array.isArray(s.values) || s.values.length < 1) { err(id, 'play-values', `${tag} 고를 값이 없습니다.`); continue; }
        for (const v of s.values) {
          if (typeof v !== 'string' || v.length > PLAY_VALUE_MAX_CHARS || !PLAY_VALUE_RE.test(v)) {
            err(id, 'play-value', `${tag} 값은 ${PLAY_VALUE_MAX_CHARS}자 이하의 숫자 · 짧은 글자만 됩니다: ${JSON.stringify(v)}`);
            continue;
          }
          const changed = code.map((l, j) => (j === s.line ? l.replace(s.token, v) : l));
          const r = await run(changed);
          if (!r.ok) err(id, `play-${r.kind}`, `${tag} 값 ${v}로 바꾸면 ${KIND_KO[r.kind]}가 납니다: ${r.error}`);
        }
      }
    }
  }

  // 선행 문제 고리 (A → B → A)
  const byId = new Map(problems.map((p) => [p.id, p]));
  const state = new Map(); // 1 방문 중, 2 끝
  const visit = (pid, trail) => {
    if (state.get(pid) === 2) return;
    if (state.get(pid) === 1) { err(pid, 'prereq-cycle', `선행 문제가 고리를 이룹니다: ${[...trail, pid].join(' → ')}`); return; }
    state.set(pid, 1);
    for (const q of (byId.get(pid) && byId.get(pid).prereq) || []) if (byId.has(q)) visit(q, [...trail, pid]);
    state.set(pid, 2);
  };
  for (const p of problems) visit(p.id, []);

  // 낱말 사전의 계산 예시 (AC-134, AC-135): 있으면 빈칸 아닌 글자, 계산 기호와 비교 기호 예시가 20개 이상
  if (!opts.python) {
    let withEx = 0;
    for (const [w, v] of Object.entries(wordTable)) {
      if (v.ex === undefined) continue;
      if (typeof v.ex !== 'string' || !v.ex.trim()) err(`words.json:${w}`, 'word-ex-empty', '계산 예시(ex)는 빈칸이 아닌 글자여야 합니다(AC-134).');
      else withEx += 1;
    }
    if (withEx < WORD_EX_MIN) err('words.json', 'word-ex-count', `계산 예시(ex)가 있는 낱말이 ${withEx}개입니다. ${WORD_EX_MIN}개 이상이어야 합니다(AC-135).`);
  }

  // 낱말 사전의 용어 링크 (AC-51)
  if (glossary) for (const [w, v] of Object.entries(wordTable)) {
    if (v.term && !glossary.has(v.term)) err(`words.json:${w}`, 'word-term-unknown', `필드워드에 없는 용어 링크입니다: ${v.term}`);
  }

  if (!opts.python && problems.length < PROTOTYPE_PROBLEMS) warnings.push(`문제 ${problems.length}개 — 첫 시제품 목표는 ${PROTOTYPE_PROBLEMS}개입니다(AC-74).`);
  return { errors, warnings, runs };
}

function checkOptions(id, tag, quiz, err) {
  const opts = quiz && quiz.options;
  if (!Array.isArray(opts) || opts.length !== OPTIONS_PER_QUIZ) {
    err(id, 'options-count', `${tag} 보기는 정확히 ${OPTIONS_PER_QUIZ}개입니다(AC-12).`);
    return;
  }
  const correct = opts.filter((o) => o.correct === true).length;
  if (correct !== 1) err(id, 'options-correct', `${tag} 정답은 정확히 1개여야 합니다(지금 ${correct}개).`);
  const texts = new Set();
  for (const o of opts) {
    if (!o.text) err(id, 'option-text', `${tag} 보기 글이 비었습니다.`);
    if (texts.has(o.text)) err(id, 'option-dup', `${tag} 같은 보기가 두 번 있습니다: ${o.text}`);
    texts.add(o.text);
    if (o.correct !== true && !o.why) err(id, 'option-why', `${tag} 틀린 보기 "${o.text}"에 착각 풀이(why)가 없습니다(AC-13).`);
  }
}

// ---- 실전 읽기 검사 (data-model 7-2, AC-79 · 81 · 82 · 85). 실전 읽기 코드는 실행하지 않는다 ----
// 비밀 값 모양. 그물일 뿐 다 잡지는 못한다: 커밋 전 사용자가 직접 보는 것이 첫 관문이다.
export const SECRET_PATTERNS = [
  ['API 키 · 토큰', /\bsk-[A-Za-z0-9_-]{16,}|\bAKIA[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{20,}|\bAIza[0-9A-Za-z_-]{30,}/],
  ['JWT 토큰', /\beyJ[\w-]{8,}\.[\w-]{8,}\./],
  ['개인 키', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['비밀번호 · 키 값', /(password|passwd|secret|api[_-]?key|token)\s*[:=]\s*['"`][^'"`\s]{4,}['"`]/i],
  ['이메일 주소', /[\w.+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/],
  ['휴대폰 번호', /\b01[016789]-?\d{3,4}-?\d{4}\b/],
  ['주민등록번호', /\b\d{6}-[1-4]\d{6}\b/],
  ['아이디 · 비밀번호가 든 주소', /:\/\/[^/\s:@]+:[^@\s]+@/],
  ['사설 IP 주소', /\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b|\b192\.168\.\d{1,3}\.\d{1,3}\b|\b172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}\b/],
];

export function checkReadings(data) {
  const errors = [];
  const err = (id, rule, msg) => errors.push({ id, rule, msg });
  const list = data && Array.isArray(data.readings) ? data.readings : [];
  if (!list.length) err('-', 'reading-empty', '실전 읽기 코드가 0개입니다.');
  const ids = new Set();
  for (const r of list) {
    const id = r && typeof r.id === 'string' ? r.id : '(id 없음)';
    if (!r || !ID_RE.test(r.id || '')) err(id, 'reading-id', 'id는 소문자 · 숫자 · 하이픈 슬러그여야 합니다.');
    else if (ids.has(r.id)) err(id, 'reading-id', '같은 id가 두 번 있습니다.');
    ids.add(r && r.id);
    const code = Array.isArray(r && r.code) ? r.code : [];
    if (code.length < READING.CODE_MIN_LINES || code.length > READING.CODE_MAX_LINES)
      err(id, 'reading-lines', `코드는 ${READING.CODE_MIN_LINES}~${READING.CODE_MAX_LINES}줄이어야 합니다(지금 ${code.length}줄, AC-79).`);
    const m = (r && r.model) || {};
    const key = m.key || {};
    if (![m.what, m.io, key.why].every((s) => typeof s === 'string' && s.trim()))
      err(id, 'reading-model', '모범 답 3칸(what · io · key.why)이 모두 있어야 합니다(AC-81).');
    if (!Number.isInteger(key.line) || key.line < 0 || key.line >= code.length)
      err(id, 'reading-key-line', `가장 중요한 줄 번호가 코드 범위 밖입니다(지금 ${key.line}).`);
    const points = Array.isArray(r && r.points) ? r.points : [];
    if (points.length < READING.POINTS_MIN || points.length > READING.POINTS_MAX || !points.every((p) => typeof p === 'string' && p.trim()))
      err(id, 'reading-points', `꼭 짚을 점은 ${READING.POINTS_MIN}~${READING.POINTS_MAX}개, 빈 글 없이(지금 ${points.length}개, AC-82).`);
    const text = [...code, m.what, m.io, key.why, ...points].filter((s) => typeof s === 'string').join('\n');
    for (const [name, re] of SECRET_PATTERNS) {
      const hit = text.match(re);
      if (hit) err(id, 'reading-secret', `비밀 값처럼 보이는 글이 있습니다(${name}): ${hit[0].slice(0, 12)}… (AC-85)`);
    }
  }
  return { errors };
}

// ---- 필드워드 용어 사전 읽기 (읽기만) ----
export function loadGlossary(file) {
  const g = JSON.parse(fs.readFileSync(file, 'utf8'));
  return new Map(g.terms.map((t) => [t.id, t.level]));
}

// ---- 명령줄 ----
function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const problemsFile = arg('--problems', path.join(root, 'site/data/problems.json'));
  const wordsFile = arg('--words', path.join(root, 'site/data/words.json'));
  const glossaryFile = arg('--glossary', path.join(root, '../field-words/site/data/glossary.json'));
  const readingFile = arg('--reading', path.join(root, 'site/data/reading.json'));

  let glossary = null;
  if (fs.existsSync(glossaryFile)) glossary = loadGlossary(glossaryFile);
  else console.log(`! 필드워드 용어 사전을 찾지 못해 용어 · 등급 검사를 건너뜁니다: ${glossaryFile}`);

  const data = JSON.parse(fs.readFileSync(problemsFile, 'utf8'));
  if (process.argv.includes('--with-candidates')) {
    const cf = path.join(root, 'docs/candidates/problems-candidates.json');
    const cand = fs.existsSync(cf) ? JSON.parse(fs.readFileSync(cf, 'utf8')).problems || [] : [];
    console.log(`후보 ${cand.length}개를 함께 검사합니다(사이트에는 아직 없음): ${cand.map((c) => c.id).join(', ')}`);
    data.problems = [...data.problems, ...cand];
  }
  const words = JSON.parse(fs.readFileSync(wordsFile, 'utf8'));
  const { errors, warnings, runs } = await checkProblems(data, words, glossary);

  for (const w of warnings) console.log(`! ${w}`);
  for (const e of errors) console.log(`✗ [${e.id}] ${e.msg} (${e.rule})`);
  const maxMs = runs.length ? Math.max(...runs) : 0;
  console.log(`실행 ${runs.length}번, 가장 긴 실행 ${maxMs.toFixed(1)}ms (상한 ${RUN_LIMIT_MS}ms, AS-2)`);
  // 파이썬 연습 (AC-95 · 114)
  const pyFile = path.join(root, 'site/data/python.json');
  const py = fs.existsSync(pyFile) ? JSON.parse(fs.readFileSync(pyFile, 'utf8')) : { schema_version: '1.0', problems: [] };
  if (process.argv.includes('--with-candidates')) {
    const pcf = path.join(root, 'docs/candidates/python-candidates.json');
    const pc = fs.existsSync(pcf) ? JSON.parse(fs.readFileSync(pcf, 'utf8')).problems || [] : [];
    if (pc.length) console.log(`파이썬 후보 ${pc.length}개를 함께 검사합니다: ${pc.map((c) => c.id).join(', ')}`);
    py.problems = [...py.problems, ...pc];
  }
  let pyCount = 0;
  if (py.problems.length) {
    const r = await checkProblems(py, words, glossary, { python: true });
    for (const e of r.errors) console.log(`✗ [파이썬 ${e.id}] ${e.msg} (${e.rule})`);
    errors.push(...r.errors);
    pyCount = py.problems.length;
    console.log(`파이썬 실행 ${r.runs.length}번, 가장 긴 실행 ${Math.max(0, ...r.runs).toFixed(1)}ms (이 PC 파이썬, 상한 ${RUN_LIMIT_MS}ms)`);
  }
  let readingCount = 0;
  if (fs.existsSync(readingFile)) {
    const rd = JSON.parse(fs.readFileSync(readingFile, 'utf8'));
    readingCount = (rd.readings || []).length;
    const r = checkReadings(rd);
    for (const e of r.errors) console.log(`✗ [실전 읽기 ${e.id}] ${e.msg} (${e.rule})`);
    errors.push(...r.errors);
  }
  if (errors.length) {
    console.log(`✗ 오류 ${errors.length}건 — 커밋하지 마세요.`);
    process.exit(1);
  }
  console.log(`✓ 문제 ${data.problems.length}개 모두 통과`);
  if (pyCount) console.log(`✓ 파이썬 연습 ${pyCount}개 모두 통과`);
  if (readingCount) console.log(`✓ 실전 읽기 ${readingCount}개 모두 통과 (비밀 값 모양 0건. 커밋 전 사람 확인도 함께)`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main();
