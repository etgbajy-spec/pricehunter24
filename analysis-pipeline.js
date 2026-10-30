/**
 * PriceHunter AI 분석 파이프라인 (Phase 2)
 * 가격 수집 → AI 초안 생성
 */
'use strict';

const ReportPresets = require('./report-presets');
const ProductMatching = require('./product-matching');
const ShoppingSearch = require('./shopping-search');

const MAX_STORED_CANDIDATES = 15;
const MAX_PROMPT_CANDIDATES = 8;

const REPORT_JSON_SCHEMA = {
  reportVersion: 'v2',
  price: 'string (최저가, 숫자 또는 N원)',
  origin: 'string',
  summary: 'string (HTML 가능, 종합설명)',
  link: 'string (구매 URL)',
  decision: {
    verdict: 'buy | check | switch | hold',
    summary: 'string (한 줄 결론)',
    confidence: 'number 0-100',
    recommendFor: 'string',
    notRecommendFor: 'string'
  },
  priceAnalysis: {
    currentPrice: 'string',
    lowestPrice: 'string',
    avgPrice: 'string',
    requestedPrice: 'string',
    trend: 'down | stable | up',
    timingScore: 'number 0-100',
    timingNote: 'string'
  },
  productAnalysis: {
    valueScore: 'number 0-100',
    reviewSummary: 'string',
    pros: 'string',
    cons: 'string',
    alternatives: 'string (줄바꿈 구분)'
  },
  sellerAnalysis: {
    sellerName: 'string',
    trustScore: 'number 0-100',
    risks: 'string',
    domesticVsImport: 'string'
  },
  evidenceNotes: 'string'
};

function parsePriceNumber(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value);
  const cleaned = String(value).replace(/[^\d]/g, '');
  const num = parseInt(cleaned, 10);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function formatPriceKr(num) {
  if (!num) return '';
  return num.toLocaleString('ko-KR') + '원';
}

function detectMarketplace(url) {
  if (!url) return null;
  const u = url.toLowerCase();
  if (u.includes('coupang')) return { name: '쿠팡', trust: 85 };
  if (u.includes('11st') || u.includes('11번가')) return { name: '11번가', trust: 80 };
  if (u.includes('gmarket') || u.includes('지마켓')) return { name: 'G마켓', trust: 80 };
  if (u.includes('auction') || u.includes('옥션')) return { name: '옥션', trust: 78 };
  if (u.includes('naver') || u.includes('smartstore')) return { name: '네이버 스마트스토어', trust: 82 };
  if (u.includes('amazon')) return { name: 'Amazon', trust: 75 };
  if (u.includes('aliexpress') || u.includes('alibaba')) return { name: '해외직구', trust: 60 };
  return { name: '외부 판매처', trust: 70 };
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

function decodeHtmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(parseInt(d, 10)));
}

function cleanProductTitle(raw) {
  if (!raw) return null;
  let t = decodeHtmlEntities(raw).trim();
  t = t.replace(/\s*[-|:|]\s*(쿠팡|Coupang|네이버|Naver|스마트스토어|11번가|G마켓|옥션|Gmarket|Auction).*$/i, '');
  t = t.replace(/\s*:\s*.*$/, '').trim();
  return t.slice(0, 200) || null;
}

function isGenericMallProductName(name) {
  const t = String(name || '').replace(/\s+/g, ' ').trim();
  if (!t || t.length < 6) return true;
  if (/^(products|product|vp|item|goods|쿠팡|상품)$/i.test(t)) return true;
  if (/^(G마켓|지마켓|옥션|Auction|Gmarket|쿠팡|Coupang|네이버|Naver|11번가|스마트스토어)\s*상품$/i.test(t)) {
    return true;
  }
  if (/^(G마켓|지마켓|옥션|Auction|Gmarket|쿠팡|Coupang|네이버|Naver|11번가|스마트스토어)$/i.test(t)) {
    return true;
  }
  return false;
}

function guessProductNameFromUrl(url) {
  if (!url) return null;
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    const skip = new Set(['vp', 'products', 'product', 'items', 'item', 'goods', 'catalog', 'mall', 'shop']);
    const parts = decodeURIComponent(u.pathname)
      .split('/')
      .map((p) => p.trim())
      .filter(Boolean);
    if (host.includes('coupang') || host.includes('naver') || host.includes('11st') ||
        host.includes('gmarket') || host.includes('auction')) {
      const slug = parts.find((p) => /[가-힣a-zA-Z]/.test(p) && !/^\d+$/.test(p) && p.length > 2 &&
        !skip.has(p.toLowerCase()));
      if (slug) return slug.replace(/[-_+]/g, ' ').slice(0, 200);
    }
  } catch (e) { /* ignore */ }
  return null;
}

function extractMetaContent(html, prop) {
  const re = new RegExp(
    '<meta[^>]+(?:property|name)=["\']' + prop + '["\'][^>]+content=["\']([^"\']+)["\']',
    'i'
  );
  const m1 = html.match(re);
  if (m1) return m1[1];
  const re2 = new RegExp(
    '<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:property|name)=["\']' + prop + '["\']',
    'i'
  );
  const m2 = html.match(re2);
  return m2 ? m2[1] : null;
}

function extractFromJsonLd(html) {
  const result = { title: null, price: null };
  const blocks = html.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  if (!blocks) return result;
  for (const block of blocks) {
    const inner = (block.match(/<script[^>]*>([\s\S]*?)<\/script>/i) || [])[1];
    if (!inner) continue;
    try {
      let data = JSON.parse(inner.trim());
      const items = Array.isArray(data) ? data : [data];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const nodes = item['@graph'] ? item['@graph'] : [item];
        for (const node of nodes) {
          if (!node || typeof node !== 'object') continue;
          const type = String(node['@type'] || '').toLowerCase();
          if (!result.title && node.name) result.title = String(node.name);
          if (type.includes('product') && node.name) result.title = String(node.name);
          const offers = node.offers;
          const offerList = Array.isArray(offers) ? offers : offers ? [offers] : [];
          for (const offer of offerList) {
            if (!offer) continue;
            const p = parsePriceNumber(offer.price || offer.lowPrice || offer.highPrice);
            if (p) result.price = result.price ? Math.min(result.price, p) : p;
          }
          if (!result.price && node.lowPrice) {
            const p = parsePriceNumber(node.lowPrice);
            if (p) result.price = p;
          }
        }
      }
    } catch (e) { /* ignore invalid JSON-LD */ }
  }
  return result;
}

function extractMarketplacePrice(html, url) {
  const u = (url || '').toLowerCase();
  const jsonPatterns = [
    /"salePrice"\s*:\s*(\d{3,9})/g,
    /"discountedSalePrice"\s*:\s*(\d{3,9})/g,
    /"finalPrice"\s*:\s*(\d{3,9})/g,
    /"lowPrice"\s*:\s*(\d{3,9})/g,
    /"price"\s*:\s*(\d{3,9})/g,
    /"originPrice"\s*:\s*(\d{3,9})/g
  ];
  const prices = [];
  for (const re of jsonPatterns) {
    let m;
    while ((m = re.exec(html)) !== null) {
      const n = parseInt(m[1], 10);
      if (n >= 1000 && n <= 100000000) prices.push(n);
    }
  }
  if (prices.length) return Math.min(...prices);

  if (u.includes('naver') || u.includes('smartstore')) {
    const naver = html.match(/"dispName"\s*:\s*"([^"]{2,200})"/);
    if (naver) return { title: naver[1], price: null };
  }
  if (u.includes('gmarket') || u.includes('auction')) {
    const gm = html.match(/"goodsName"\s*:\s*"([^"]{2,200})"/) ||
      html.match(/"gdscNm"\s*:\s*"([^"]{2,200})"/) ||
      html.match(/"itemName"\s*:\s*"([^"]{2,200})"/);
    if (gm) return { title: gm[1], price: null };
  }
  return null;
}

function extractPriceFromHtml(html, url) {
  const ogPrice =
    extractMetaContent(html, 'product:price:amount') ||
    extractMetaContent(html, 'og:price:amount') ||
    extractMetaContent(html, 'product:price');
  if (ogPrice) {
    const n = parsePriceNumber(ogPrice);
    if (n) return n;
  }

  const jsonLd = extractFromJsonLd(html);
  if (jsonLd.price) return jsonLd.price;

  const mp = extractMarketplacePrice(html, url);
  if (mp && typeof mp === 'number') return mp;

  const patterns = [
    /(?:판매가|할인가|최종가|현재가|salePrice|priceAmount)[^0-9]{0,30}([0-9][0-9,]{2,})/gi,
    /₩\s*([0-9][0-9,]{2,})/g,
    /([0-9][0-9,]{2,})\s*원/g
  ];
  const found = [];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(html)) !== null) {
      const n = parsePriceNumber(m[1]);
      if (n && n >= 1000 && n <= 100000000) found.push(n);
    }
  }
  if (found.length) return Math.min(...found);
  return null;
}

function extractTitleFromHtml(html, url) {
  const og =
    extractMetaContent(html, 'og:title') ||
    extractMetaContent(html, 'twitter:title') ||
    extractMetaContent(html, 'title');
  if (og) return cleanProductTitle(og);
  const titleTag = (html.match(/<title[^>]*>([^<]+)<\/title>/i) || [])[1];
  if (titleTag) return cleanProductTitle(titleTag);
  const jsonLd = extractFromJsonLd(html);
  if (jsonLd.title) return cleanProductTitle(jsonLd.title);
  const mp = extractMarketplacePrice(html, url);
  if (mp && typeof mp === 'object' && mp.title) return cleanProductTitle(mp.title);
  const disp = html.match(/"dispName"\s*:\s*"([^"]{2,200})"/);
  if (disp) return cleanProductTitle(disp[1]);
  const prodName = html.match(/"productName"\s*:\s*"([^"]{2,200})"/);
  if (prodName) return cleanProductTitle(prodName[1]);
  return guessProductNameFromUrl(url);
}

async function fetchPageMeta(url, timeoutMs) {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs || 10000);
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
        'Cache-Control': 'no-cache'
      },
      redirect: 'follow'
    });
    clearTimeout(timer);
    const html = res.ok ? await res.text() : '';
    const title = html ? extractTitleFromHtml(html, url) : guessProductNameFromUrl(url);
    const priceFromHtml = html ? extractPriceFromHtml(html, url) : null;
    const blocked =
      !res.ok ||
      (html.length < 800 && !title && !priceFromHtml) ||
      /access denied|robot|captcha|봇/i.test(html.slice(0, 3000));
    const safeTitle = isGenericMallProductName(title) ? (guessProductNameFromUrl(url) || '') : title;
    return {
      url,
      status: res.status,
      title: safeTitle || guessProductNameFromUrl(url) || '',
      detectedPrice: priceFromHtml,
      marketplace: detectMarketplace(url),
      fetchBlocked: blocked,
      htmlLength: html.length
    };
  } catch (err) {
    return {
      url,
      error: err.message || 'fetch_failed',
      title: guessProductNameFromUrl(url),
      marketplace: detectMarketplace(url),
      fetchBlocked: true
    };
  }
}

/**
 * 1단계: 가격·판매처 데이터 수집
 */
async function collectPrices(requestData, options) {
  options = options || {};
  const productName = requestData.name || requestData.productName || '';
  const description = requestData.description || requestData.desc || '';
  const urlList = []
    .concat(requestData.url || [])
    .concat(requestData.referenceUrl || [])
    .concat(Array.isArray(requestData.urls) ? requestData.urls : [])
    .filter(Boolean)
    .map(u => String(u).trim())
    .filter(u => /^https?:\/\//i.test(u));
  const uniqueUrls = [...new Set(urlList)];
  const referenceUrl = uniqueUrls[0] || '';
  const requestedPrice = parsePriceNumber(requestData.price || requestData.userPrice);

  const wantsSearch = options.searchCandidates !== false;
  const searchOptions = options.timeoutMs ? { timeoutMs: options.timeoutMs } : {};
  const earlySearch = wantsSearch && productName ? ShoppingSearch.searchCandidates(productName, searchOptions) : null;
  const sources = (await Promise.all(uniqueUrls.slice(0, 3).map(u => fetchPageMeta(u, options.timeoutMs))))
    .filter(Boolean)
    .map(meta => ({ type: 'reference_url', ...meta }));

  const marketplace = detectMarketplace(referenceUrl);
  const referencePrices = sources.map(s => s.detectedPrice).filter(Boolean);
  const referencePrice = referencePrices.length ? Math.min(...referencePrices) : null;

  let comparison = null;
  if (wantsSearch) {
    const searchName = productName || (sources.find(s => s.title) || {}).title || '';
    const search = earlySearch ? await earlySearch : await ShoppingSearch.searchCandidates(searchName, searchOptions);
    comparison = buildComparison(search, { productName: searchName, referencePrice, requestedPrice, marketplace });
  }
  const bestCandidate = comparison && comparison.bestCandidate;

  const prices = [requestedPrice, referencePrice, bestCandidate && bestCandidate.price].filter(Boolean);
  const lowest = prices.length ? Math.min(...prices) : null;
  const highest = prices.length ? Math.max(...prices) : null;
  const avg = prices.length
    ? Math.round(prices.reduce((a, b) => a + b, 0) / prices.length)
    : null;

  let trend = 'stable';
  if (requestedPrice && referencePrice) {
    if (referencePrice < requestedPrice * 0.95) trend = 'down';
    else if (referencePrice > requestedPrice * 1.05) trend = 'up';
  }

  return {
    collectedAt: new Date().toISOString(),
    productName,
    description: description.slice(0, 500),
    referenceUrl,
    requestedPrice,
    referencePrice,
    lowestPrice: lowest,
    avgPrice: avg,
    highestPrice: highest,
    trend,
    marketplace,
    sources,
    candidateSearch: comparison ? comparison.search : null,
    candidates: comparison ? comparison.candidates : [],
    bestCandidate: bestCandidate || null,
    automation: comparison ? comparison.automation : null,
    summary: buildPriceCollectionSummary({
      productName, requestedPrice, referencePrice, lowest, avg, trend, marketplace,
      automation: comparison && comparison.automation
    })
  };
}

/**
 * 비교 후보 동일 상품 판별 + 자동화 확신도
 */
function buildComparison(search, ctx) {
  const ranked = ProductMatching.rankCandidates(ctx.productName, search.candidates, {
    referencePrice: ctx.referencePrice || ctx.requestedPrice
  });
  const automation = ProductMatching.assessAutomation(ranked, {
    referencePrice: ctx.referencePrice,
    requestedPrice: ctx.requestedPrice,
    isImport: !!(ctx.marketplace && ctx.marketplace.trust < 75)
  });
  if (search.status !== 'ok') {
    automation.reasons.unshift(
      search.status === 'not_configured'
        ? '비교 후보 자동 수집 미설정 (NAVER_CLIENT_ID)'
        : `비교 후보 수집 실패: ${search.error || search.status}`
    );
  }
  const bestCandidate = ranked.find(c => ProductMatching.isUsableMatch(c.matchLevel)) || null;
  return {
    search: {
      status: search.status,
      query: search.query,
      error: search.error || null,
      fetchedAt: search.fetchedAt,
      provider: 'naver_shopping'
    },
    candidates: ranked.slice(0, MAX_STORED_CANDIDATES),
    bestCandidate,
    automation
  };
}

function buildPriceCollectionSummary(ctx) {
  const parts = [];
  if (ctx.requestedPrice) parts.push(`의뢰가 ${formatPriceKr(ctx.requestedPrice)}`);
  if (ctx.referencePrice) parts.push(`참고가 ${formatPriceKr(ctx.referencePrice)}`);
  if (ctx.lowest) parts.push(`수집 최저 ${formatPriceKr(ctx.lowest)}`);
  if (ctx.marketplace?.name) parts.push(`판매처 추정: ${ctx.marketplace.name}`);
  if (ctx.automation && ctx.automation.candidateCount) {
    parts.push(`비교 후보 ${ctx.automation.candidateCount}건 중 동일 상품 ${ctx.automation.usableCount}건`);
  }
  return parts.join(' · ') || '가격 데이터 수집됨 (수동 보완 필요)';
}

/**
 * 가격·링크 근거 검증 — 수집된 데이터에 없는 가격·URL은 사용하지 않는다
 */
function collectAllowedValues(requestData, priceData) {
  const prices = new Set();
  const links = new Set();
  const addPrice = (v) => { const n = parsePriceNumber(v); if (n) prices.add(n); };
  const addLink = (v) => { const s = String(v || '').trim(); if (/^https?:\/\//i.test(s)) links.add(s); };

  addPrice(priceData.requestedPrice);
  addPrice(priceData.referencePrice);
  addPrice(priceData.lowestPrice);
  addLink(priceData.referenceUrl);
  addLink(priceData.link);
  addLink(requestData.url);
  (Array.isArray(requestData.urls) ? requestData.urls : []).forEach(addLink);
  (priceData.sources || []).forEach((s) => { addPrice(s.detectedPrice); addLink(s.url); });
  (priceData.candidates || [])
    .filter((c) => ProductMatching.isUsableMatch(c.matchLevel))
    .forEach((c) => { addPrice(c.price); addLink(c.link); });
  return { prices, links };
}

const VALID_VERDICTS = new Set(['buy', 'check', 'switch', 'hold']);

function groundDraft(draft, requestData, priceData) {
  const { prices, links } = collectAllowedValues(requestData, priceData);
  const warnings = [];
  draft.decision = draft.decision || {};
  if (draft.decision.verdict && !VALID_VERDICTS.has(draft.decision.verdict)) {
    draft.decision.verdict = 'hold';
  }
  const fallbackPrice = parsePriceNumber(priceData.lowestPrice);
  const best = priceData.bestCandidate;
  const fallbackLink = priceData.adminProvided
    ? (priceData.link || priceData.referenceUrl || '')
    : (best && best.link) || priceData.referenceUrl || requestData.url || '';

  const draftPrice = parsePriceNumber(draft.price);
  if (draftPrice && !prices.has(draftPrice)) {
    warnings.push(`AI가 제시한 가격(${formatPriceKr(draftPrice)})이 수집 데이터에 없어 ${formatPriceKr(fallbackPrice) || '빈 값'}으로 교체`);
    draft.price = formatPriceKr(fallbackPrice);
  } else if (!draftPrice && fallbackPrice) {
    draft.price = formatPriceKr(fallbackPrice);
  }

  draft.priceAnalysis = draft.priceAnalysis || {};
  const analysisLowest = parsePriceNumber(draft.priceAnalysis.lowestPrice);
  if (analysisLowest && !prices.has(analysisLowest)) {
    draft.priceAnalysis.lowestPrice = draft.price;
  }

  const draftLink = String(draft.link || '').trim();
  if (draftLink && !links.has(draftLink)) {
    warnings.push('AI가 제시한 링크가 수집 데이터에 없어 확인된 링크로 교체');
    draft.link = fallbackLink;
  } else if (!draftLink) {
    draft.link = fallbackLink;
  }

  draft.grounding = { checkedAt: new Date().toISOString(), warnings };
  return draft;
}

function buildComparisonEvidence(priceData) {
  const lines = [];
  if (priceData.collectedAt) {
    lines.push('확인일시: ' + new Date(priceData.collectedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }));
  }
  const auto = priceData.automation;
  if (auto && auto.candidateCount) {
    lines.push(`비교 범위: 네이버 쇼핑 판매처 ${auto.candidateCount}곳 확인, 동일 모델·옵션 ${auto.usableCount}곳`);
  }
  const excluded = (priceData.candidates || []).filter((c) => c.matchLevel === 'excluded');
  const cheaperExcluded = excluded
    .filter((c) => priceData.lowestPrice && c.price < priceData.lowestPrice)
    .slice(0, 2);
  cheaperExcluded.forEach((c) => {
    lines.push(`제외: ${c.mallName || '판매처'} ${formatPriceKr(c.price)} — ${(c.reasons || [])[0] || '동일 상품 아님'}`);
  });
  return lines;
}

function slimPriceDataForPrompt(priceData) {
  const candidates = (priceData.candidates || []).slice(0, MAX_PROMPT_CANDIDATES).map((c) => ({
    title: c.title,
    price: c.price,
    mallName: c.mallName,
    link: c.link,
    matchLevel: c.matchLevel,
    reasons: c.reasons
  }));
  return Object.assign({}, priceData, { candidates, sources: (priceData.sources || []).map((s) => ({
    url: s.url, title: s.title, detectedPrice: s.detectedPrice, marketplace: s.marketplace, fetchBlocked: s.fetchBlocked
  })) });
}

const SWITCH_SAVINGS_RATIO = 0.97;
const PRICE_JUMP_RATIO = 1.15;

/**
 * 의견 등급 (규칙 기반)
 *   buy    — 지금 보고 있는 조건으로 구매해도 괜찮음
 *   check  — 가격은 괜찮지만 옵션·구성 확인 후 구매
 *   switch — 같은 상품을 더 좋은 조건에 파는 다른 구매처 추천
 *   hold   — 판단할 근거가 부족하거나 가격이 올라 지금은 보류
 */
function decideVerdict(priceData) {
  const requested = priceData.requestedPrice;
  const reference = priceData.referencePrice;
  const lowest = priceData.lowestPrice;
  const customerPrice = requested || reference;

  if (priceData.adminProvided) {
    if (!lowest && !customerPrice) return 'hold';
    if (lowest && requested && lowest < requested * SWITCH_SAVINGS_RATIO) return 'switch';
    return 'buy';
  }

  if (!customerPrice && !lowest) return 'hold';
  if (reference && requested && reference > requested * PRICE_JUMP_RATIO) return 'hold';

  const best = priceData.bestCandidate;
  if (best && customerPrice && best.price < customerPrice * SWITCH_SAVINGS_RATIO) {
    return best.matchLevel === 'exact' ? 'switch' : 'check';
  }
  if (!best) return 'check';
  return best.matchLevel === 'exact' ? 'buy' : 'check';
}

/**
 * 규칙 기반 초안 (OpenAI 없을 때 fallback)
 */
function generateRuleBasedDraft(requestData, priceData) {
  const requested = priceData.requestedPrice;
  const reference = priceData.referencePrice;
  const lowest = priceData.lowestPrice;
  const marketplace = priceData.marketplace || detectMarketplace(priceData.referenceUrl);
  const productName = priceData.productName || requestData.name || '해당 제품';
  const adminProvided = !!priceData.adminProvided;

  const verdict = decideVerdict(priceData);
  const trend = priceData.trend || (verdict === 'switch' ? 'down' : verdict === 'hold' ? 'up' : 'stable');
  const verifiedPrice = formatPriceKr(lowest || reference || requested || '');
  const best = priceData.bestCandidate;
  const bestIsLowest = !adminProvided && best && lowest && best.price === lowest;
  let purchaseLink = adminProvided
    ? (priceData.link || priceData.referenceUrl || requestData.url || '')
    : (priceData.referenceUrl || requestData.url || '');
  let sellerLabel = adminProvided && priceData.sellerName
    ? priceData.sellerName
    : (marketplace?.name ? `${marketplace.name} / PriceHunter 검증` : 'PriceHunter 검증');
  if (bestIsLowest) {
    purchaseLink = best.link;
    sellerLabel = best.mallName || sellerLabel;
  }

  const base = normalizeDraft({
    reportVersion: 'v2',
    price: verifiedPrice,
    origin: sellerLabel,
    summary: `<p><strong>${productName}</strong> — PriceHunter 검증팀이 ${verifiedPrice} 수준의 최저가를 확인했습니다.</p>`,
    link: purchaseLink,
    decision: { verdict },
    priceAnalysis: {
      currentPrice: formatPriceKr(reference || requested || ''),
      lowestPrice: verifiedPrice,
      avgPrice: formatPriceKr(priceData.avgPrice || reference || requested || ''),
      requestedPrice: formatPriceKr(requested || ''),
      trend
    }
  });

  return ReportPresets.enrichDraft(base, {
    productName,
    lowestPrice: lowest || reference || requested,
    requestedPrice: requested,
    sellerName: base.origin,
    referenceUrl: purchaseLink,
    description: requestData.description || requestData.desc || '',
    priceSummary: priceData.summary || ''
  });
}

function normalizeDraft(raw) {
  const draft = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!draft.reportVersion) draft.reportVersion = 'v2';
  draft.decision = draft.decision || {};
  draft.priceAnalysis = draft.priceAnalysis || {};
  draft.productAnalysis = draft.productAnalysis || {};
  draft.sellerAnalysis = draft.sellerAnalysis || {};
  return draft;
}

function buildAiPrompt(requestData, priceData) {
  return `당신은 PriceHunter의 구매판단 분석가입니다.
고객 의뢰와 수집된 가격 데이터를 바탕으로 구매판단 리포트 JSON을 작성하세요.

## 의뢰 정보
- 제품명: ${requestData.name || requestData.productName || '(없음)'}
- 설명: ${(requestData.description || '').slice(0, 800)}
- 참고 URL: ${requestData.url || '(없음)'}
- 의뢰가: ${priceData.requestedPrice ? formatPriceKr(priceData.requestedPrice) : '(없음)'}

## 수집된 가격 데이터
candidates는 다른 판매처 비교 후보이며 matchLevel로 동일 상품 여부가 판별되어 있습니다.
(exact=모델명 일치, likely=부분 일치, uncertain=판단 불가, excluded=옵션·구성 상이 또는 중고·액세서리)
${JSON.stringify(slimPriceDataForPrompt(priceData), null, 2)}

## 출력 규칙
1. 반드시 유효한 JSON만 출력 (마크다운 코드블록 금지)
2. 스키마: ${JSON.stringify(REPORT_JSON_SCHEMA)}
3. verdict는 다음 중 하나: buy(지금 보고 있는 조건으로 구매해도 괜찮음) / check(가격은 괜찮지만 옵션·구성 확인 후 구매) / switch(같은 상품을 더 좋은 조건에 파는 다른 구매처 추천) / hold(근거 부족·가격 상승 등으로 지금은 보류)
4. confidence, timingScore, valueScore, trustScore는 0~100 정수
5. summary는 간단한 HTML(p, strong, ul, li) 사용 가능
6. price와 link는 위 데이터에 실제로 있는 값만 그대로 사용. 새로운 가격·URL을 만들거나 추정하지 말 것
7. 추천 구매처는 matchLevel이 exact 또는 likely인 후보, 또는 고객이 보낸 링크 중에서만 선택
8. excluded 후보가 더 싸더라도 추천하지 말고, 왜 제외했는지 summary에 짧게 설명
9. 더 나은 구매처가 없으면 고객이 보낸 상품을 지금 구매해도 괜찮은지 솔직하게 판단
10. 한국어로 작성
11. 확실하지 않으면 hold + confidence 낮게
12. 명품(명품백·시계·주얼리) 의뢰로 보이면 verdict=hold, evidenceNotes에 명품 제외 안내`;
}

async function callOpenAiDraft(requestData, priceData) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;

  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const prompt = buildAiPrompt(requestData, priceData);

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model,
      temperature: 0.3,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: 'You output only valid JSON for Korean purchase decision reports. No markdown.'
        },
        { role: 'user', content: prompt }
      ]
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenAI API 오류 (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = await res.json();
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('OpenAI 응답이 비어 있습니다.');
  return normalizeDraft(content);
}

/**
 * 2단계: AI 초안 생성 (OpenAI → fallback 규칙 기반)
 */
async function generateDraft(requestData, priceData, options) {
  options = options || {};
  let mode = 'rule_based';
  let draft;

  if (!options.skipAi && process.env.OPENAI_API_KEY) {
    try {
      draft = await callOpenAiDraft(requestData, priceData);
      mode = 'openai';
    } catch (err) {
      console.warn('OpenAI draft failed, using rule-based fallback:', err.message);
      draft = generateRuleBasedDraft(requestData, priceData);
      mode = 'rule_based_fallback';
    }
  } else {
    draft = generateRuleBasedDraft(requestData, priceData);
  }

  draft = groundDraft(draft, requestData, priceData);

  draft = ReportPresets.enrichDraft(draft, {
    productName: requestData.name || requestData.productName,
    lowestPrice: parsePriceNumber(draft.price) || priceData.lowestPrice,
    requestedPrice: priceData.requestedPrice,
    sellerName: draft.origin,
    referenceUrl: draft.link || requestData.url,
    description: requestData.description || requestData.desc,
    priceSummary: priceData.summary
  });

  const evidence = buildComparisonEvidence(priceData);
  if (evidence.length) {
    draft.evidenceNotes = [draft.evidenceNotes, ...evidence].filter(Boolean).join('\n');
  }
  if (priceData.automation) draft.automation = priceData.automation;

  return { draft, mode, pipelineMeta: { mode, generatedAt: new Date().toISOString() } };
}

/**
 * 전체 파이프라인
 */
async function runAnalysisPipeline(requestData, options) {
  options = options || {};
  const steps = [];

  steps.push({ step: 'collect', status: 'running', at: new Date().toISOString() });
  const priceData = await collectPrices(requestData);
  steps[0].status = 'done';
  steps[0].result = { summary: priceData.summary };

  steps.push({ step: 'generate', status: 'running', at: new Date().toISOString() });
  const { draft, mode } = await generateDraft(requestData, priceData, options);
  steps[1].status = 'done';
  steps[1].mode = mode;

  return {
    ok: true,
    priceData,
    draft,
    mode,
    steps,
    generatedAt: new Date().toISOString()
  };
}

const VERDICT_LABELS = {
  buy: { label: '구매 가능성 있음', tone: 'positive' },
  check: { label: '조건 확인 필요', tone: 'caution' },
  switch: { label: '더 나은 구매처 가능성', tone: 'positive' },
  hold: { label: '보류 · 정밀 검토 권장', tone: 'caution' },
  skip: { label: '주의 · 정밀 검토 권장', tone: 'warning' }
};

function assessVerifiedReportNeed(priceData, draft, urlMeta, pageMeta) {
  const reasons = [];
  if (urlMeta?.flagged) reasons.push('등록되지 않은 쇼핑몰 — 판매처 확인 필요');
  const hasPrice = !!(priceData.referencePrice || priceData.requestedPrice);
  if (!hasPrice && pageMeta?.fetchBlocked) {
    reasons.push('쇼핑몰 보안 정책으로 자동 가격 수집 불가 — 정밀 리포트에서 확인');
  } else if (!hasPrice) {
    reasons.push('페이지에서 가격을 확인하지 못했습니다');
  }
  const trust = priceData.marketplace?.trust || 70;
  if (trust < 75) reasons.push('해외·직구 판매처 — 배송·관세 확인 필요');
  const verdict = draft.decision?.verdict || 'hold';
  if (verdict === 'skip' || verdict === 'hold' || verdict === 'check') {
    reasons.push('옵션·구성품·실구매가 정밀 검증 권장');
  }
  const confidence = Number(draft.decision?.confidence) || 0;
  if (confidence > 0 && confidence < 65) reasons.push('1차 스캔 확신도가 낮습니다');
  reasons.push('배송비·카드할인·멤버십 포함 실구매가는 정밀 리포트에서 확인');
  return {
    needsVerifiedReport: true,
    urgency: urlMeta?.flagged || !priceData.referencePrice || verdict === 'skip' ? 'high' : 'normal',
    reasons: [...new Set(reasons)]
  };
}

/**
 * Tier 0 — Quick Scan (공개 API용, AI 비용 절감을 위해 규칙 기반 우선)
 */
async function quickScan(input, options) {
  options = options || {};
  const url = String(input?.url || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    return { ok: false, error: '유효한 상품 URL이 필요합니다.' };
  }

  const clientPrice = parsePriceNumber(input?.price);
  let pageMeta = null;
  try {
    pageMeta = await fetchPageMeta(url);
  } catch (e) {
    pageMeta = { url, error: e.message || 'fetch_failed', fetchBlocked: true, title: guessProductNameFromUrl(url) };
  }

  const productName = (
    String(input?.productName || input?.name || '').trim() ||
    pageMeta?.title ||
    guessProductNameFromUrl(url) ||
    ''
  ).slice(0, 200);
  const safeProductName = isGenericMallProductName(productName) ? '' : productName;

  const detectedPrice = clientPrice || pageMeta?.detectedPrice || null;

  const requestData = {
    name: safeProductName,
    url,
    price: detectedPrice
  };

  const priceData = await collectPrices(requestData, { searchCandidates: false });
  const { draft, mode } = await generateDraft(requestData, priceData, {
    skipAi: options.skipAi !== false
  });

  const verdict = draft.decision?.verdict || 'hold';
  const verdictInfo = VERDICT_LABELS[verdict] || VERDICT_LABELS.hold;
  const verification = assessVerifiedReportNeed(priceData, draft, input?.urlMeta || null, pageMeta);
  const hasDetectedPrice = !!(priceData.referencePrice || priceData.requestedPrice);
  const fetchBlocked = !!(pageMeta?.fetchBlocked && !clientPrice);

  return {
    ok: true,
    tier: 0,
    scan: {
      productName: isGenericMallProductName(priceData.productName || productName)
        ? safeProductName
        : (priceData.productName || safeProductName),
      url,
      marketplace: priceData.marketplace,
      detectedPrice: priceData.referencePrice || clientPrice || null,
      requestedPrice: priceData.requestedPrice,
      lowestPrice: priceData.lowestPrice,
      trend: priceData.trend,
      priceSummary: priceData.summary,
      verdict,
      verdictLabel: verdictInfo.label,
      verdictTone: verdictInfo.tone,
      confidence: draft.decision?.confidence || null,
      summary: draft.decision?.summary || draft.summary || '',
      oneLineNote: buildQuickScanNote(priceData, verdict, fetchBlocked),
      needsVerifiedReport: verification.needsVerifiedReport,
      verificationUrgency: verification.urgency,
      verificationReasons: verification.reasons,
      pageFetchOk: hasDetectedPrice || !!(pageMeta?.title && !pageMeta?.fetchBlocked),
      fetchBlocked,
      priceFromClient: !!clientPrice,
      mode
    },
    disclaimer:
      '1차 Quick Scan 결과입니다. 배송·옵션·구성품·판매처 검증은 정밀 리포트(24시간 이내)에서 제공됩니다.',
    scannedAt: new Date().toISOString()
  };
}

function buildQuickScanNote(priceData, verdict, fetchBlocked) {
  const mp = priceData.marketplace?.name;
  const parts = [];
  if (mp) parts.push(mp);
  if (priceData.referencePrice || priceData.requestedPrice) {
    parts.push(formatPriceKr(priceData.referencePrice || priceData.requestedPrice) + ' 확인');
  } else if (fetchBlocked) {
    parts.push('자동 수집 제한 — 입력 가격 또는 정밀 리포트 이용');
  }
  if (verdict === 'buy') parts.push('정밀 리포트로 최종 확인 권장');
  else if (verdict === 'skip' || verdict === 'switch') parts.push('더 나은 대안이 있을 수 있습니다');
  else parts.push('정밀 리포트로 확인을 권장합니다');
  return parts.join(' · ') || '정밀 리포트 의뢰를 권장합니다';
}

module.exports = {
  parsePriceNumber,
  formatPriceKr,
  detectMarketplace,
  fetchPageMeta,
  collectPrices,
  generateDraft,
  generateRuleBasedDraft,
  runAnalysisPipeline,
  normalizeDraft,
  groundDraft,
  decideVerdict,
  buildComparison,
  buildComparisonEvidence,
  quickScan,
  VERDICT_LABELS
};
