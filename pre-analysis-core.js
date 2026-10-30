/**
 * 접수 직후 사전 분석 — 비교 후보 수집 + 규칙 기반 초안을 의뢰 문서(autoAnalysis)에 저장
 * 일반 함수 시간 제한(약 10초) 안에 끝나도록 외부 요청은 짧게 끊는다. AI 초안은 관리자 화면에서 생성.
 */
'use strict';

const Pipeline = require('./analysis-pipeline');

const PRE_ANALYSIS_TIMEOUT_MS = 5000;
const STALE_RUNNING_MS = 2 * 60 * 1000;

function toPipelineRequest(data) {
  const name = data.name && data.name !== '(링크로 확인 예정)' ? data.name : '';
  return {
    name,
    url: data.customerProductUrl || data.url || '',
    urls: Array.isArray(data.urls) ? data.urls : [],
    price: data.price,
    description: data.desc || ''
  };
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function shouldSkip(existing, nowMs, force) {
  if (force || !existing) return false;
  if (existing.status === 'ready') return true;
  return existing.status === 'running' && nowMs - (existing.startedAt || 0) < STALE_RUNNING_MS;
}

/**
 * @param {object} deps { db, pipeline? }
 * @param {object} input { user, body: { firebaseDocId }, force?, trusted? }
 */
async function runPreAnalysis(deps, input) {
  const { db } = deps;
  const pipeline = deps.pipeline || Pipeline;
  const user = (input && input.user) || {};
  const docId = String(((input && input.body) || {}).firebaseDocId || '').trim();
  if (!input.trusted && !user.uid) return { status: 401, body: { error: '로그인이 필요합니다.' } };
  if (!docId) return { status: 400, body: { error: '의뢰 정보가 없습니다.' } };

  const ref = db.collection('requests').doc(docId);
  const snap = await ref.get();
  const data = snap.exists ? snap.data() || {} : null;
  if (!data || (!input.trusted && data.uid !== user.uid)) {
    return { status: 404, body: { error: '의뢰를 찾을 수 없습니다.' } };
  }

  const nowMs = Date.now();
  if (shouldSkip(data.autoAnalysis, nowMs, input.force)) {
    return { status: 200, body: { ok: true, skipped: true, status: data.autoAnalysis.status } };
  }

  await ref.update({ autoAnalysis: { status: 'running', startedAt: nowMs } });
  try {
    const request = toPipelineRequest(data);
    const priceData = await pipeline.collectPrices(request, { timeoutMs: PRE_ANALYSIS_TIMEOUT_MS });
    const { draft, mode } = await pipeline.generateDraft(request, priceData, { skipAi: true });
    await ref.update({
      autoAnalysis: plain({
        status: 'ready',
        mode,
        startedAt: nowMs,
        completedAt: Date.now(),
        priceData,
        draft
      })
    });
    const confidence = priceData.automation ? priceData.automation.confidence : null;
    return { status: 200, body: { ok: true, status: 'ready', confidence } };
  } catch (err) {
    await ref.update({
      autoAnalysis: { status: 'error', startedAt: nowMs, completedAt: Date.now(), error: String(err.message || err).slice(0, 300) }
    });
    return { status: 200, body: { ok: false, status: 'error' } };
  }
}

module.exports = { runPreAnalysis, toPipelineRequest };
