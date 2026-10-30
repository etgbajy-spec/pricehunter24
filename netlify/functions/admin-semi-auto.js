/**
 * Netlify Function: 반자동 모드 Firebase 동기화
 */
const admin = require('firebase-admin');
const { verifyAdminBearer } = require('./_admin-auth');

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, x-admin-api-key, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Content-Type': 'application/json'
};

function initAdmin() {
  if (admin.apps.length) return true;
  try {
    const projectId = process.env.FIREBASE_PROJECT_ID || 'pricehunter-99a1b';
    const privateKey = process.env.FIREBASE_ADMIN_PRIVATE_KEY?.replace(/\\n/g, '\n');
    const clientEmail = process.env.FIREBASE_ADMIN_CLIENT_EMAIL;
    if (!privateKey || !clientEmail) return false;
    admin.initializeApp({
      credential: admin.credential.cert({
        type: 'service_account',
        project_id: projectId,
        private_key: privateKey,
        client_email: clientEmail
      }),
      projectId
    });
    return true;
  } catch (e) {
    console.error('Firebase Admin init failed:', e.message);
    return false;
  }
}

/** 관리자 로그인(Firebase ID 토큰) 우선, 자동화 스크립트용 API 키도 허용 */
async function verifyAdminAccess(event) {
  const apiKey = (event.headers['x-admin-api-key'] || event.headers['X-Admin-Api-Key'] || '').trim();
  const expected = process.env.ADMIN_API_SECRET || '';
  if (expected && apiKey && apiKey === expected) return { ok: true };
  if (event.headers.authorization || event.headers.Authorization) return verifyAdminBearer(event);
  return { ok: false, status: 401, error: '관리자 로그인이 필요합니다.' };
}

function sanitizeReqId(input) {
  let reqId = (input || '').toString().trim();
  if (reqId) reqId = reqId.replace(/^#+/, '');
  return reqId;
}

async function loadRequestByReqId(db, reqId) {
  const docSnap = await db.collection('requests').doc(reqId).get();
  if (docSnap.exists) return { id: docSnap.id, data: docSnap.data() };
  const withHash = reqId.startsWith('PH-') ? '#' + reqId : reqId;
  let q = await db.collection('requests').where('requestNumber', '==', reqId).limit(1).get();
  if (!q.empty) return { id: q.docs[0].id, data: q.docs[0].data() };
  q = await db.collection('requests').where('requestNumber', '==', withHash).limit(1).get();
  if (!q.empty) return { id: q.docs[0].id, data: q.docs[0].data() };
  return null;
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers, body: '' };
  }

  const auth = await verifyAdminAccess(event);
  if (!auth.ok) {
    return { statusCode: auth.status, headers, body: JSON.stringify({ error: auth.error }) };
  }

  if (!initAdmin()) {
    return { statusCode: 503, headers, body: JSON.stringify({ error: 'Firebase Admin SDK 초기화 실패' }) };
  }

  const db = admin.firestore();
  const path = event.path || '';

  try {
    if (event.httpMethod === 'GET' || path.includes('pending-requests')) {
      const scope = (event.queryStringParameters && event.queryStringParameters.scope) || 'pending';
      const limit = scope === 'all' ? 200 : 80;
      let snap;
      try {
        snap = await db.collection('requests').orderBy('createdAt', 'desc').limit(limit).get();
      } catch (e) {
        snap = await db.collection('requests').limit(limit).get();
      }
      const items = [];
      snap.forEach(doc => {
        const d = doc.data() || {};
        const st = String(d.status || '');
        const hasReport = !!(d.purchaseReport || d.adminResponse);
        const isAnswered = hasReport || st === '답변완료' || st === 'complete' || st === 'completed';
        if (scope !== 'all' && isAnswered) return;
        items.push({
          id: doc.id,
          requestNumber: d.requestNumber || d.reqNum || doc.id,
          name: d.name || d.productName || '',
          email: d.email || d.userEmail || '',
          price: d.price || '',
          url: (d.urls && d.urls[0]) || d.url || '',
          urls: d.urls || [],
          description: d.desc || d.description || '',
          createdAt: d.createdAt?.toDate?.()?.toISOString?.() || d.date || null,
          status: st,
          hasReport: isAnswered,
          purchaseReport: d.purchaseReport || null,
          adminResponse: d.adminResponse || null
        });
      });
      return { statusCode: 200, headers, body: JSON.stringify({ ok: true, scope, items, total: items.length }) };
    }

    if (event.httpMethod === 'POST' && path.includes('save-purchase-report')) {
      const body = JSON.parse(event.body || '{}');
      const { firebaseDocId, reqNum, report } = body;
      if (!report || typeof report !== 'object') {
        return { statusCode: 400, headers, body: JSON.stringify({ error: 'report 객체가 필요합니다.' }) };
      }
      let docRef = null;
      if (firebaseDocId) {
        const ref = db.collection('requests').doc(String(firebaseDocId));
        const snap = await ref.get();
        if (snap.exists) docRef = ref;
      }
      if (!docRef && reqNum) {
        const loaded = await loadRequestByReqId(db, sanitizeReqId(reqNum));
        if (loaded) docRef = db.collection('requests').doc(loaded.id);
      }
      if (!docRef) {
        return { statusCode: 404, headers, body: JSON.stringify({ error: 'Firebase 의뢰 문서를 찾을 수 없습니다.' }) };
      }
      await docRef.update({
        purchaseReport: report,
        reportVersion: report.reportVersion || 'v2',
        adminResponse: {
          lowestPrice: report.price || '',
          seller: report.origin || '',
          additionalInfo: report.summary || '',
          link: report.link || '',
          purchaseVerdict: report.decision?.verdict || '',
          purchaseSummary: report.decision?.summary || '',
          confidence: report.decision?.confidence || ''
        },
        status: '답변완료',
        analysisStatus: 'published',
        responseDate: admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      return { statusCode: 200, headers, body: JSON.stringify({ ok: true, docId: docRef.id }) };
    }

    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method not allowed' }) };
  } catch (e) {
    console.error('admin-semi-auto error:', e);
    return { statusCode: 500, headers, body: JSON.stringify({ error: e.message || '서버 오류' }) };
  }
};
