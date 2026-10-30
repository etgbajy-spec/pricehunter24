/**
 * 동일 상품 판별 · 가격/링크 근거 검증 자체 테스트
 * 실행: npm run test:matching
 */
'use strict';

const assert = require('assert');
const Matching = require('../product-matching');
const ShoppingSearch = require('../shopping-search');
const Pipeline = require('../analysis-pipeline');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ✓ ' + name);
  } catch (e) {
    console.error('  ✗ ' + name + '\n    ' + e.message);
    process.exitCode = 1;
  }
}

function level(source, title, price, referencePrice) {
  return Matching.scoreCandidate(source, { title, price: price || 0 }, { referencePrice }).matchLevel;
}

console.log('동일 상품 판별');

test('모델명 완전 일치 → exact', () => {
  assert.strictEqual(level('소니 WH-1000XM5 블랙', 'SONY WH-1000XM5 노이즈캔슬링 헤드폰'), 'exact');
});

test('다른 세대 모델명 → excluded', () => {
  assert.strictEqual(level('소니 WH-1000XM5 블랙', '소니 WH-1000XM4 헤드폰'), 'excluded');
});

test('모델 등급 상이 (울트라 ↔ FE) → excluded', () => {
  assert.strictEqual(level('갤럭시 S24 울트라 256GB', '갤럭시 S24 FE 256GB'), 'excluded');
});

test('기본 모델 ↔ 프로 모델 → excluded', () => {
  assert.strictEqual(level('아이폰 15 128GB', 'Apple 아이폰 15 Pro 128GB'), 'excluded');
});

test('용량 옵션 상이 (256GB ↔ 512GB) → excluded', () => {
  assert.strictEqual(level('갤럭시 S24 울트라 256GB', '갤럭시 S24 울트라 512GB'), 'excluded');
});

test('같은 모델·옵션, 부가 문구만 다름 → exact', () => {
  assert.strictEqual(level('갤럭시 S24 울트라 256GB', '삼성 갤럭시 S24 울트라 256GB 자급제'), 'exact');
});

test('액세서리 (케이스) → excluded', () => {
  assert.strictEqual(level('갤럭시 S24 울트라 256GB', '갤럭시 S24 울트라 케이스'), 'excluded');
});

test('고객 상품명에 같은 단어가 있으면 제외하지 않음', () => {
  assert.notStrictEqual(level('갤럭시 S24 울트라 정품 케이스', '삼성 갤럭시 S24 울트라 정품 케이스'), 'excluded');
});

test('비정상적으로 싼 가격 → excluded', () => {
  assert.strictEqual(level('갤럭시 S24 울트라 256GB', '갤럭시 S24 울트라 256GB', 30000, 1500000), 'excluded');
});

test('모델명 없는 상품, 핵심 단어 모두 일치 → likely', () => {
  assert.strictEqual(level('한샘 원목 책상 1200', '한샘 원목 책상 1200 화이트'), 'likely');
});

test('모델명 없는 상품, 단어 대부분 불일치 → excluded', () => {
  assert.strictEqual(level('한샘 원목 책상 1200', '이케아 철제 선반'), 'excluded');
});

test('정렬: 동일 상품 우선, 그 안에서 가격 낮은 순', () => {
  const ranked = Matching.rankCandidates('소니 WH-1000XM5', [
    { title: '소니 WH-1000XM4', price: 250000 },
    { title: 'SONY WH-1000XM5', price: 399000 },
    { title: 'SONY WH-1000XM5 블랙', price: 389000 }
  ]);
  assert.deepStrictEqual(ranked.map((c) => c.price), [389000, 399000, 250000]);
});

test('자동화 확신도: 모델 일치 2건 + 가격 확인 → high', () => {
  const ranked = Matching.rankCandidates('소니 WH-1000XM5', [
    { title: 'SONY WH-1000XM5', price: 399000 },
    { title: 'SONY WH-1000XM5 블랙', price: 389000 }
  ]);
  const auto = Matching.assessAutomation(ranked, { referencePrice: 420000 });
  assert.strictEqual(auto.confidence, 'high');
  assert.strictEqual(auto.needsHumanReview, false);
});

test('자동화 확신도: 해외직구는 high로 올리지 않음', () => {
  const ranked = Matching.rankCandidates('소니 WH-1000XM5', [
    { title: 'SONY WH-1000XM5', price: 399000 },
    { title: 'SONY WH-1000XM5 블랙', price: 389000 }
  ]);
  const auto = Matching.assessAutomation(ranked, { referencePrice: 420000, isImport: true });
  assert.strictEqual(auto.confidence, 'medium');
  assert.strictEqual(auto.needsHumanReview, true);
});

console.log('\n검색어 정리');

test('대괄호·홍보 문구 제거', () => {
  assert.strictEqual(ShoppingSearch.buildSearchQuery('[공식] 소니 WH-1000XM5 무료배송 (블랙)'), '소니 WH-1000XM5');
});

console.log('\n의견 등급 (규칙 기반)');

const exactBest = (price) => ({ price, matchLevel: 'exact', link: 'https://shop.example/a' });

test('같은 모델이 9% 싸게 있으면 → 다른 구매처 추천(switch)', () => {
  assert.strictEqual(Pipeline.decideVerdict({ requestedPrice: 429000, lowestPrice: 389000, bestCandidate: exactBest(389000) }), 'switch');
});

test('더 싼 후보가 부분 일치뿐이면 → 조건 확인 후 구매(check)', () => {
  assert.strictEqual(Pipeline.decideVerdict({ requestedPrice: 429000, bestCandidate: { price: 389000, matchLevel: 'likely' } }), 'check');
});

test('고객 가격이 가장 좋으면 → 구매 추천(buy)', () => {
  assert.strictEqual(Pipeline.decideVerdict({ requestedPrice: 389000, bestCandidate: exactBest(399000) }), 'buy');
});

test('비교 후보가 없으면 → 조건 확인 후 구매(check)', () => {
  assert.strictEqual(Pipeline.decideVerdict({ requestedPrice: 389000 }), 'check');
});

test('가격 정보가 전혀 없으면 → 보류(hold)', () => {
  assert.strictEqual(Pipeline.decideVerdict({}), 'hold');
});

test('본 가격보다 15% 넘게 올랐으면 → 보류(hold)', () => {
  assert.strictEqual(Pipeline.decideVerdict({ requestedPrice: 100000, referencePrice: 120000, bestCandidate: exactBest(119000) }), 'hold');
});

test('관리자가 고른 구매처가 더 싸면 switch, 같으면 buy', () => {
  assert.strictEqual(Pipeline.decideVerdict({ adminProvided: true, requestedPrice: 429000, lowestPrice: 389000 }), 'switch');
  assert.strictEqual(Pipeline.decideVerdict({ adminProvided: true, requestedPrice: 389000, lowestPrice: 389000, referencePrice: 389000 }), 'buy');
});

test('AI가 예전 등급(skip)을 내면 보류로 바꿈', () => {
  const draft = Pipeline.groundDraft({ decision: { verdict: 'skip' }, price: '', link: '' }, { url: 'https://a.example' }, {});
  assert.strictEqual(draft.decision.verdict, 'hold');
});

console.log('\n가격·링크 근거 검증');

const priceData = {
  requestedPrice: 420000,
  lowestPrice: 389000,
  referenceUrl: 'https://www.coupang.com/vp/products/1',
  candidates: [
    { title: 'SONY WH-1000XM5', price: 389000, link: 'https://shop.example/a', mallName: 'A몰', matchLevel: 'exact' },
    { title: 'SONY WH-1000XM5 케이스', price: 25000, link: 'https://shop.example/b', mallName: 'B몰', matchLevel: 'excluded', reasons: ["'케이스' 포함"] }
  ],
  bestCandidate: { price: 389000, link: 'https://shop.example/a', mallName: 'A몰' }
};
const requestData = { name: '소니 WH-1000XM5', url: 'https://www.coupang.com/vp/products/1' };

test('수집 데이터에 없는 가격·링크는 교체', () => {
  const draft = Pipeline.groundDraft({ price: '377,000원', link: 'https://made-up.example/x' }, requestData, priceData);
  assert.strictEqual(draft.price, '389,000원');
  assert.strictEqual(draft.link, 'https://shop.example/a');
  assert.strictEqual(draft.grounding.warnings.length, 2);
});

test('제외된 후보의 가격·링크도 사용하지 않음', () => {
  const draft = Pipeline.groundDraft({ price: '25,000원', link: 'https://shop.example/b' }, requestData, priceData);
  assert.strictEqual(draft.price, '389,000원');
  assert.strictEqual(draft.link, 'https://shop.example/a');
});

test('수집 데이터에 있는 값은 그대로 유지', () => {
  const draft = Pipeline.groundDraft({ price: '420,000원', link: 'https://www.coupang.com/vp/products/1' }, requestData, priceData);
  assert.strictEqual(draft.price, '420,000원');
  assert.strictEqual(draft.link, 'https://www.coupang.com/vp/products/1');
  assert.strictEqual(draft.grounding.warnings.length, 0);
});

test('API 미설정이면 사람 검수로 넘기고 사유 표시', () => {
  const comparison = Pipeline.buildComparison(
    { status: 'not_configured', query: '소니 WH-1000XM5', candidates: [] },
    { productName: '소니 WH-1000XM5', referencePrice: 420000 }
  );
  assert.strictEqual(comparison.automation.needsHumanReview, true);
  assert.ok(comparison.automation.reasons[0].includes('미설정'));
  assert.strictEqual(comparison.bestCandidate, null);
});

test('비교 근거에 더 싸지만 제외한 후보와 사유 표시', () => {
  const lines = Pipeline.buildComparisonEvidence(Object.assign({}, priceData, {
    collectedAt: '2026-10-26T03:00:00.000Z',
    automation: { candidateCount: 2, usableCount: 1 }
  }));
  assert.ok(lines.some((l) => l.startsWith('확인일시:')));
  assert.ok(lines.some((l) => l.includes('B몰') && l.includes('케이스')));
});

console.log('\n' + (process.exitCode ? '실패가 있습니다.' : `모두 통과 (${passed}건)`));
