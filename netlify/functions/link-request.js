/**
 * Netlify Function: POST /api/link-request — 로그인한 고객의 링크 의뢰 접수
 */
const { admin, initAdmin } = require('./_firebase-admin');
const LinkRequest = require('../../link-request-core');
const { sendAdminNewRequestEmail } = require('../../admin-notify-email');
const { notifyCustomerRequestReceived } = require('../../notification-dispatch');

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

  try {
    const result = await LinkRequest.createLinkRequest({
      db: admin.firestore(),
      serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
      notifyAdmin: sendAdminNewRequestEmail,
      notifyCustomer: notifyCustomerRequestReceived
    }, { user, body, clientIp: getClientIp(event) });
    return json(result.status, result.body);
  } catch (error) {
    console.error('link-request error:', error);
    return json(500, { error: '의뢰 접수 중 오류가 발생했습니다.' });
  }
};
