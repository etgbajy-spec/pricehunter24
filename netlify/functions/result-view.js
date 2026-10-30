/**
 * Netlify Function: GET /api/result?t=<resultToken> — 로그인 없이 결과 열람
 */
const { admin, initAdmin } = require('./_firebase-admin');
const ResultView = require('../../result-view-core');

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex'
};

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 200, headers, body: '' };
  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method not allowed' }) };
  }
  if (!initAdmin()) {
    return { statusCode: 503, headers, body: JSON.stringify({ error: '서버가 준비되지 않았습니다.' }) };
  }
  try {
    const token = (event.queryStringParameters && event.queryStringParameters.t) || '';
    const result = await ResultView.getPublicResult(admin.firestore(), token);
    return { statusCode: result.status, headers, body: JSON.stringify(result.body) };
  } catch (error) {
    console.error('result-view error:', error);
    return { statusCode: 500, headers, body: JSON.stringify({ error: '결과를 불러오지 못했습니다.' }) };
  }
};
