/**
 * Netlify Function: 로그인한 고객의 링크 의뢰
 *   POST /api/link-request  — 의뢰 접수
 *   POST /api/notify-phone  — 접수 후 카카오톡 알림 번호 저장
 *   POST /api/pre-analysis  — 접수 직후 사전 분석 (비교 후보 + 규칙 초안)
 */
const { admin, initAdmin } = require('./_firebase-admin');
const LinkRequest = require('../../link-request-core');
const PreAnalysis = require('../../pre-analysis-core');
const { sendAdminNewRequestEmail } = require('../../admin-notify-email');
const { notifyCustomerRequestReceived, getNotificationConfig } = require('../../notification-dispatch');

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json'
};

function json(statusCode, body) {
  return { statusCode, headers, body: JSON.stringify(body) };
}

function getClientIp(event) {
  const forwarded = event.headers['x-forwarded-for'] || event.headers['X-Forwarded-For'];
  if (forwarded) return String(forwarded).split(',')[0].trim();
  return event.headers['client-ip'] || '';
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' };
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  if (!initAdmin()) return json(503, { error: '서버가 준비되지 않았습니다. 잠시 후 다시 시도해주세요.' });

  const user = await LinkRequest.verifyUserFromAuthHeader(
    admin.auth(),
    event.headers.authorization || event.headers.Authorization
  );
  if (!user) return json(401, { error: '로그인이 필요합니다.', code: 'AUTH_REQUIRED' });

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch (e) {
    return json(400, { error: '잘못된 요청 형식입니다.' });
  }

  const path = event.path || '';
  const db = admin.firestore();
  try {
    let result;
    if (path.includes('notify-phone')) {
      result = await LinkRequest.saveNotifyPhone({ db }, { user, body });
    } else if (path.includes('pre-analysis')) {
      result = await PreAnalysis.runPreAnalysis({ db }, { user, body });
    } else {
      result = await LinkRequest.createLinkRequest({
        db,
        serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
        notifyAdmin: sendAdminNewRequestEmail,
        notifyCustomer: notifyCustomerRequestReceived,
        alimtalkEnabled: getNotificationConfig().alimtalk.configured
      }, { user, body, clientIp: getClientIp(event) });
    }
    return json(result.status, result.body);
  } catch (error) {
    console.error('link-request error:', error);
    return json(500, { error: '요청 처리 중 오류가 발생했습니다.' });
  }
};
