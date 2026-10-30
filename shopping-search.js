/**
 * 비교 후보 수집 — 네이버 쇼핑 검색 API
 * https://developers.naver.com/docs/serviceapi/search/shopping/shopping.md
 * 환경변수: NAVER_CLIENT_ID, NAVER_CLIENT_SECRET
 */
'use strict';

const { stripTags } = require('./product-matching');

const NAVER_SHOP_ENDPOINT = 'https://openapi.naver.com/v1/search/shop.json';
const DEFAULT_DISPLAY = 30;
const TIMEOUT_MS = 8000;

/** productType 1~3만 신품 판매 상품 (4~6 중고, 7~9 단종, 10~12 판매예정) */
const SELLABLE_PRODUCT_TYPES = new Set(['1', '2', '3']);

function isConfigured() {
  return !!(process.env.NAVER_CLIENT_ID && process.env.NAVER_CLIENT_SECRET);
}

function buildSearchQuery(productName) {
  return stripTags(productName)
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/(무료배송|당일발송|빠른배송|정품|공식|특가|최저가|사은품)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function toCandidate(item) {
  return {
    source: 'naver_shopping',
    title: stripTags(item.title),
    price: parseInt(item.lprice, 10) || 0,
    mallName: item.mallName || '',
    link: item.link || '',
    image: item.image || '',
    brand: item.brand || '',
    maker: item.maker || '',
    productId: item.productId || '',
    productType: String(item.productType || ''),
    category: [item.category1, item.category2, item.category3, item.category4].filter(Boolean).join(' > ')
  };
}

/**
 * @returns {Promise<{status:string, query:string, candidates:Array, error?:string, fetchedAt:string}>}
 */
async function searchCandidates(productName, options) {
  options = options || {};
  const fetchedAt = new Date().toISOString();
  const query = buildSearchQuery(productName);

  if (!isConfigured()) {
    return { status: 'not_configured', query, candidates: [], fetchedAt };
  }
  if (!query || query.length < 2) {
    return { status: 'no_query', query, candidates: [], fetchedAt };
  }

  const params = new URLSearchParams({
    query,
    display: String(options.display || DEFAULT_DISPLAY),
    sort: 'sim',
    exclude: 'used:rental'
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || TIMEOUT_MS);
  try {
    const res = await fetch(`${NAVER_SHOP_ENDPOINT}?${params}`, {
      signal: controller.signal,
      headers: {
        'X-Naver-Client-Id': process.env.NAVER_CLIENT_ID,
        'X-Naver-Client-Secret': process.env.NAVER_CLIENT_SECRET
      }
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { status: 'error', query, candidates: [], fetchedAt, error: `네이버 쇼핑 API ${res.status}: ${body.slice(0, 200)}` };
    }
    const data = await res.json();
    const candidates = (data.items || [])
      .filter((item) => !item.productType || SELLABLE_PRODUCT_TYPES.has(String(item.productType)))
      .map(toCandidate)
      .filter((c) => c.price > 0 && /^https?:\/\//i.test(c.link));
    return { status: 'ok', query, candidates, fetchedAt, total: data.total || 0 };
  } catch (err) {
    const msg = err.name === 'AbortError' ? '네이버 쇼핑 API 응답 시간 초과' : (err.message || 'search_failed');
    return { status: 'error', query, candidates: [], fetchedAt, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  isConfigured,
  buildSearchQuery,
  searchCandidates
};
