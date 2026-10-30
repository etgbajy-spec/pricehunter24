/**
 * 결과 전용 링크 (로그인 없이 열람)
 * requests 문서의 resultToken으로 조회하고, 고객 개인정보는 응답에서 제외한다.
 */
'use strict';

const crypto = require('crypto');

const TOKEN_RE = /^[A-Za-z0-9_-]{24,64}$/;
const COMPLETE_STATUSES = new Set(['답변완료', 'complete', 'completed']);

const REPORT_FIELDS = {
  top: ['reportVersion', 'price', 'origin', 'summary', 'link', 'evidenceNotes'],
  decision: ['verdict', 'summary', 'confidence', 'recommendFor', 'notRecommendFor'],
  priceAnalysis: ['currentPrice', 'lowestPrice', 'avgPrice', 'requestedPrice', 'trend', 'timingScore', 'timingNote'],
  productAnalysis: ['valueScore', 'reviewSummary', 'pros', 'cons', 'alternatives'],
  sellerAnalysis: ['sellerName', 'trustScore', 'risks', 'domesticVsImport']
};

function generateResultToken() {
  return crypto.randomBytes(24).toString('base64url');
}

function isValidResultToken(token) {
  return TOKEN_RE.test(String(token || ''));
}

function buildResultUrl(token, siteUrl) {
  const base = String(siteUrl || process.env.SITE_URL || 'https://pricehunt24.com').replace(/\/+$/, '');
  return base + '/result.html?t=' + encodeURIComponent(token);
}

function pick(src, keys) {
  const out = {};
  if (!src || typeof src !== 'object') return out;
  keys.forEach((k) => {
    if (src[k] != null && src[k] !== '') out[k] = src[k];
  });
  return out;
}

function sanitizeReport(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const report = pick(raw, REPORT_FIELDS.top);
  ['decision', 'priceAnalysis', 'productAnalysis', 'sellerAnalysis'].forEach((section) => {
    const picked = pick(raw[section], REPORT_FIELDS[section]);
    if (Object.keys(picked).length) report[section] = picked;
  });
  return Object.keys(report).length ? report : null;
}

function reportFromAdminResponse(ar) {
  if (!ar || typeof ar !== 'object') return null;
  if (!ar.lowestPrice && !ar.link && !ar.sellerLink && !ar.additionalInfo) return null;
  return sanitizeReport({
    price: ar.lowestPrice,
    origin: ar.seller,
    summary: ar.additionalInfo,
    link: ar.link || ar.sellerLink,
    decision: {
      verdict: ar.purchaseVerdict,
      summary: ar.purchaseSummary,
      confidence: ar.confidence
    }
  });
}

function toMillis(value) {
  if (!value) return null;
  if (typeof value === 'number') return value;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toPublicResult(data) {
  data = data || {};
  const report = sanitizeReport(data.purchaseReport) || reportFromAdminResponse(data.adminResponse);
  const complete = !!report || COMPLETE_STATUSES.has(String(data.status || ''));
  const productName = data.name && data.name !== '(링크로 확인 예정)' ? data.name : '';
  return {
    requestNumber: String(data.requestNumber || data.reqNum || '').replace(/^#+/, ''),
    productName,
    optionName: data.optionName || '',
    productUrl: data.customerProductUrl || data.url || '',
    requestedPrice: data.originalPrice != null ? data.originalPrice : (data.price != null ? data.price : null),
    status: complete ? 'complete' : 'in_progress',
    createdAt: toMillis(data.createdAt) || toMillis(data.date),
    completedAt: complete ? (toMillis(data.responseDate) || toMillis(data.updatedAt)) : null,
    report: complete ? report : null
  };
}

/**
 * @returns {Promise<{status:number, body:object}>}
 */
async function getPublicResult(db, token) {
  if (!isValidResultToken(token)) {
    return { status: 400, body: { error: '결과 링크가 올바르지 않습니다.' } };
  }
  const snap = await db.collection('requests').where('resultToken', '==', token).limit(1).get();
  if (snap.empty) {
    return { status: 404, body: { error: '결과를 찾을 수 없습니다. 링크를 다시 확인해 주세요.' } };
  }
  const doc = snap.docs[0];
  const data = doc.data() || {};
  const result = toPublicResult(data);
  await recordView(doc.ref, data, result.status === 'complete');
  return { status: 200, body: { ok: true, result } };
}

/** 고객이 링크를 처음 연 시각 / 완료된 리포트를 처음 본 시각 (리포트 확인률 지표) */
async function recordView(ref, data, complete) {
  if (!ref) return;
  const now = Date.now();
  const updates = {};
  if (!data.firstViewedAt) updates.firstViewedAt = now;
  if (complete && !data.reportViewedAt) updates.reportViewedAt = now;
  if (!Object.keys(updates).length) return;
  try {
    await ref.update(updates);
  } catch (err) {
    console.warn('result view record failed:', err.message || err);
  }
}

module.exports = {
  generateResultToken,
  isValidResultToken,
  buildResultUrl,
  sanitizeReport,
  toPublicResult,
  getPublicResult
};
