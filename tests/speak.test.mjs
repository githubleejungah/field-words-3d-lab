// speak.js 시험 — 해석 전체 듣기에서 읽을 글 (AC-125 · 126 · 128, flows 16-3)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readList, plainText, supported, textList } from '../site/js/speak.js';

const explain = ['`total`에 0을 넣어요.', '`for`로 하나씩 돌아요.', '`total`을 보여 줘요.'];

test('줄마다 "n번 줄" + 해석, 코드 표시 기호는 뺀다 (AC-125)', () => {
  assert.deepEqual(readList(explain).map((x) => x.text), ['1번 줄. total에 0을 넣어요.', '2번 줄. for로 하나씩 돌아요.', '3번 줄. total을 보여 줘요.']);
  assert.equal(plainText('  `a`  더하기\n `b` '), 'a 더하기 b');
});

test('가린 줄의 해석은 0번 읽는다 (AC-126)', () => {
  const list = readList(explain, 1);
  assert.deepEqual(list.map((x) => x.line), [0, 2]);
  assert.ok(list.every((x) => !x.text.includes('for')));
});

test('빈 해석 줄은 건너뛰고, 음성 합성이 없으면 지원 안 함 (AC-128)', () => {
  assert.deepEqual(readList(['', '있어요']).map((x) => x.line), [1]);
  assert.equal(supported(), false);   // node에는 window가 없다
});

test('결과 상자는 상태 이름 1개 → 풀이 문장 순서로 읽고, 빈 글은 건너뛴다 (AC-132)', () => {
  const list = textList('불안', ['`append`는 있던 리스트에 더해요.', '']);
  assert.deepEqual(list.map((x) => x.text), ['불안', 'append는 있던 리스트에 더해요.']);
  assert.ok(list.every((x) => x.line === -1));   // 결과 상자는 줄 강조가 없다
});
