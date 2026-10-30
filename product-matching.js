/**
 * 동일 상품·옵션 판별 (규칙 기반)
 * 고객 상품명과 비교 후보를 대조해 matchLevel을 매긴다.
 *   exact     — 모델명 토큰까지 일치
 *   likely    — 모델명 부분 일치 또는 핵심 단어 대부분 일치
 *   uncertain — 같은 상품인지 판단 불가 (추천 근거로 쓰지 않음)
 *   excluded  — 옵션·구성 상이, 중고·액세서리, 비정상 가격
 */
'use strict';

const EXCLUDE_KEYWORDS = [
  '중고', '리퍼', '리퍼브', '전시상품', '전시품', '반품상품', '렌탈', '대여',
  '케이스', '커버', '보호필름', '강화유리', '필름', '호환', '스킨', '파우치', '거치대'
];

const STOPWORDS = new Set([
  '정품', '무료배송', '당일발송', '공식', '새상품', '신제품', '국내정품', '빠른배송',
  '특가', '할인', '세트', '최신형', '정식', '단독', '인기', '추천'
]);

const VARIANT_WORDS = {
  PRO: 'PRO', 프로: 'PRO', ULTRA: 'ULTRA', 울트라: 'ULTRA', PLUS: 'PLUS', 플러스: 'PLUS',
  MAX: 'MAX', 맥스: 'MAX', MINI: 'MINI', 미니: 'MINI', LITE: 'LITE', 라이트: 'LITE',
  FE: 'FE', AIR: 'AIR', 에어: 'AIR', SE: 'SE'
};

const SPEC_UNITS = ['TB', 'GB', 'MB', 'ML', 'KG', 'MM', 'CM', 'W', 'L', 'G', '인치', '매', '개입', '구', '팩', '롤'];
const SPEC_RE = new RegExp('(\\d+(?:\\.\\d+)?)\\s*(' + SPEC_UNITS.join('|') + ')(?![A-Za-z가-힣])', 'gi');

const MIN_PRICE_RATIO = 0.4;
const MAX_PRICE_RATIO = 3;

function stripTags(str) {
  return String(str || '').replace(/<[^>]*>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim();
}

function normalizeToken(token) {
  return String(token || '').toUpperCase().replace(/[^A-Z0-9가-힣]/g, '');
}

function extractModelTokens(text) {
  const raw = stripTags(text).match(/[A-Za-z0-9]+(?:[-_/][A-Za-z0-9]+)*/g) || [];
  const tokens = raw
    .filter((t) => /[A-Za-z]/.test(t) && /\d/.test(t))
    .map(normalizeToken)
    .filter((t) => t.length >= 3)
    .filter((t) => !new RegExp('^\\d+(' + SPEC_UNITS.join('|') + ')$', 'i').test(t));
  return [...new Set(tokens)];
}

function extractSpecs(text) {
  const specs = {};
  const src = stripTags(text);
  let m;
  SPEC_RE.lastIndex = 0;
  while ((m = SPEC_RE.exec(src)) !== null) {
    const unit = m[2].toUpperCase();
    const value = parseFloat(m[1]);
    if (!specs[unit]) specs[unit] = new Set();
    specs[unit].add(value);
  }
  return specs;
}

function extractWords(text) {
  return stripTags(text)
    .split(/[\s,()[\]{}/|+·\-_]+/)
    .map(normalizeToken)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
}

function findSpecConflict(sourceSpecs, candidateSpecs) {
  for (const unit of Object.keys(sourceSpecs)) {
    const cand = candidateSpecs[unit];
    if (!cand || !cand.size) continue;
    const src = sourceSpecs[unit];
    const overlap = [...src].some((v) => cand.has(v));
    if (!overlap) {
      return `옵션 상이 (${[...src].join('/')}${unit} ↔ ${[...cand].join('/')}${unit})`;
    }
  }
  return null;
}

function extractVariants(text) {
  return new Set(extractWords(text).map((w) => VARIANT_WORDS[w]).filter(Boolean));
}

function findVariantConflict(sourceTitle, candidateTitle) {
  const src = extractVariants(sourceTitle);
  const cand = extractVariants(candidateTitle);
  const missing = [...src].filter((v) => !cand.has(v));
  const extra = [...cand].filter((v) => !src.has(v));
  if (!missing.length && !extra.length) return null;
  return `모델 등급 상이 (${[...src].join('/') || '기본'} ↔ ${[...cand].join('/') || '기본'})`;
}

function findExcludeKeyword(sourceTitle, candidateTitle) {
  const src = stripTags(sourceTitle);
  const cand = stripTags(candidateTitle);
  return EXCLUDE_KEYWORDS.find((kw) => cand.includes(kw) && !src.includes(kw)) || null;
}

/**
 * @param {string} sourceTitle 고객 상품명
 * @param {{title:string, price:number}} candidate
 * @param {{referencePrice?:number}} options
 */
function scoreCandidate(sourceTitle, candidate, options) {
  options = options || {};
  const reasons = [];
  const candTitle = stripTags(candidate.title);
  const price = Number(candidate.price) || 0;
  const reference = Number(options.referencePrice) || 0;

  const keyword = findExcludeKeyword(sourceTitle, candTitle);
  if (keyword) {
    return { matchLevel: 'excluded', score: 0, reasons: [`'${keyword}' 포함 — 다른 상품·구성 의심`] };
  }

  const conflict =
    findVariantConflict(sourceTitle, candTitle) ||
    findSpecConflict(extractSpecs(sourceTitle), extractSpecs(candTitle));
  if (conflict) {
    return { matchLevel: 'excluded', score: 0, reasons: [conflict] };
  }

  if (reference && price) {
    if (price < reference * MIN_PRICE_RATIO) {
      return { matchLevel: 'excluded', score: 0, reasons: ['가격이 비정상적으로 낮음 — 구성·옵션 상이 의심'] };
    }
    if (price > reference * MAX_PRICE_RATIO) {
      return { matchLevel: 'excluded', score: 0, reasons: ['가격이 비정상적으로 높음 — 다른 구성 의심'] };
    }
  }

  const sourceModels = extractModelTokens(sourceTitle);
  const candModels = extractModelTokens(candTitle);
  const candFlat = normalizeToken(candTitle);

  if (sourceModels.length) {
    const exactAll = sourceModels.every((m) => candModels.includes(m));
    const partial = sourceModels.filter((m) => candFlat.includes(m));
    if (exactAll) {
      reasons.push(`모델명 일치 (${sourceModels.join(', ')})`);
      return { matchLevel: 'exact', score: 100, reasons };
    }
    if (partial.length === sourceModels.length) {
      reasons.push(`모델명 부분 일치 (${partial.join(', ')}) — 세부 옵션 확인 필요`);
      return { matchLevel: 'likely', score: 80, reasons };
    }
    if (candModels.length && !partial.length) {
      reasons.push(`다른 모델명 (${candModels.slice(0, 2).join(', ')})`);
      return { matchLevel: 'excluded', score: 0, reasons };
    }
  }

  const srcWords = [...new Set(extractWords(sourceTitle))];
  if (!srcWords.length) {
    return { matchLevel: 'uncertain', score: 30, reasons: ['비교할 상품명 정보 부족'] };
  }
  const hit = srcWords.filter((w) => candFlat.includes(w)).length;
  const ratio = hit / srcWords.length;
  const score = Math.round(ratio * 70);
  if (ratio >= 0.8) {
    reasons.push(`상품명 핵심 단어 ${hit}/${srcWords.length} 일치 — 모델명 확인 필요`);
    return { matchLevel: 'likely', score, reasons };
  }
  if (ratio >= 0.5) {
    reasons.push(`상품명 일부 일치 (${hit}/${srcWords.length})`);
    return { matchLevel: 'uncertain', score, reasons };
  }
  return { matchLevel: 'excluded', score, reasons: [`상품명 불일치 (${hit}/${srcWords.length})`] };
}

const MATCH_ORDER = { exact: 0, likely: 1, uncertain: 2, excluded: 3 };

function isUsableMatch(level) {
  return level === 'exact' || level === 'likely';
}

/**
 * 후보 전체를 판별하고 정렬 (사용 가능한 후보 → 가격 낮은 순)
 */
function rankCandidates(sourceTitle, candidates, options) {
  return (candidates || [])
    .map((c) => Object.assign({}, c, scoreCandidate(sourceTitle, c, options)))
    .sort((a, b) => {
      const lv = MATCH_ORDER[a.matchLevel] - MATCH_ORDER[b.matchLevel];
      if (lv !== 0) return lv;
      return (a.price || Infinity) - (b.price || Infinity);
    });
}

/**
 * 자동화 확신도 — 사람 검수가 필요한지 판단
 */
function assessAutomation(ranked, ctx) {
  ctx = ctx || {};
  const usable = ranked.filter((c) => isUsableMatch(c.matchLevel));
  const exact = usable.filter((c) => c.matchLevel === 'exact');
  const reasons = [];

  if (!ranked.length) reasons.push('비교 후보를 찾지 못함');
  if (!usable.length && ranked.length) reasons.push('동일 상품으로 확인된 후보 없음');
  if (usable.length && !exact.length) reasons.push('모델명 완전 일치 후보 없음 — 옵션 확인 필요');
  if (!ctx.referencePrice && !ctx.requestedPrice) reasons.push('고객 상품 가격 미확인');
  if (ctx.isImport) reasons.push('해외직구 — 관세·배송비 별도 확인 필요');

  let confidence = 'low';
  if (exact.length >= 2 && (ctx.referencePrice || ctx.requestedPrice) && !ctx.isImport) confidence = 'high';
  else if (usable.length >= 1) confidence = 'medium';

  return {
    confidence,
    candidateCount: ranked.length,
    usableCount: usable.length,
    exactCount: exact.length,
    excludedCount: ranked.filter((c) => c.matchLevel === 'excluded').length,
    needsHumanReview: confidence !== 'high',
    reasons
  };
}

module.exports = {
  stripTags,
  extractModelTokens,
  extractSpecs,
  scoreCandidate,
  rankCandidates,
  assessAutomation,
  isUsableMatch
};
