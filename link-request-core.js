/**
 * 회원 링크 의뢰 접수 (로그인한 고객 — Firebase ID 토큰으로 확인)
 * Netlify Function(link-request)과 server.js가 함께 사용한다.
 */
'use strict';

const { validateProductLinkUrl } = require('./url-safety');
const ResultView = require('./result-view-core');

const DEFAULT_DAILY_LIMIT = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

function dailyLimit() {
  const n = parseInt(process.env.LINK_REQUEST_DAILY_LIMIT || '', 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_DAILY_LIMIT;
}

function generateRequestNumber(now) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const rand = String(Math.floor(Math.random() * 900) + 100);
  return `#PH-${y}${m}${d}${rand}`;
}

function parsePrice(raw) {
  if (raw == null || raw === '') return { ok: true, value: null };
  const n = Number(String(raw).replace(/[^\d.]/g, ''));
  if (!Number.isFinite(n) || n < 0) return { ok: false };
  return { ok: true, value: n || null };
}

function validateInput(body) {
  body = body || {};
  const url = String(body.url || '').trim();
  if (!url || url.length < 10) return { error: '쇼핑몰 상품 링크를 입력해주세요.' };
  const urlCheck = validateProductLinkUrl(url);
  if (!urlCheck.ok) return { error: urlCheck.error };

  const optionName = String(body.optionName || body.option || '').trim().slice(0, 300);
  if (!optionName) return { error: '옵션을 입력해주세요. 옵션이 없으면 "단일옵션"이라고 적어주세요.' };

  const price = parsePrice(body.price);
  if (!price.ok) return { error: '가격 형식이 올바르지 않습니다.' };

  return {
    value: {
      url: urlCheck.normalized,
      urlCheck,
      productName: String(body.productName || '').trim().slice(0, 200),
      optionName,
      note: String(body.note || '').trim().slice(0, 500),
      price: price.value
    }
  };
}

/**
 * users 문서가 없으면 로그인 정보로 최소 프로필을 만든다 (전화번호는 받지 않음).
 */
async function ensureUserProfile(db, user, nowMs, serverTimestamp) {
  const ref = db.collection('users').doc(user.uid);
  const snap = await ref.get();
  if (snap.exists) return snap.data() || {};
  const name = String(user.name || '').trim();
  const profile = {
    uid: user.uid,
    email: user.email || '',
    name,
    displayName: name,
    loginMethod: user.provider || 'unknown',
    isActive: true,
    profileIncomplete: !name,
    signupSource: 'link_request',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    createdAtMs: nowMs
  };
  await ref.set(profile, { merge: true });
  return profile;
}

async function countRecentRequests(db, uid, nowMs) {
  const snap = await db.collection('requests').where('uid', '==', uid).limit(100).get();
  return snap.docs.filter((doc) => {
    const d = doc.data() || {};
    return typeof d.date === 'number' && nowMs - d.date < DAY_MS;
  }).length;
}

/**
 * @param {object} deps { db, serverTimestamp, now, notifyAdmin, notifyCustomer, siteUrl }
 * @param {object} input { user: {uid,email,name,provider}, body, clientIp }
 * @returns {Promise<{status:number, body:object}>}
 */
async function createLinkRequest(deps, input) {
  const { db } = deps;
  const serverTimestamp = deps.serverTimestamp || (() => new Date());
  const now = deps.now ? deps.now() : new Date();
  const nowMs = now.getTime();
  const user = (input && input.user) || {};

  if (!user.uid) return { status: 401, body: { error: '로그인이 필요합니다.', code: 'AUTH_REQUIRED' } };
  if (!user.email) {
    return { status: 400, body: { error: '결과를 받을 이메일이 계정에 없습니다. 다른 방법으로 로그인해 주세요.', code: 'EMAIL_REQUIRED' } };
  }

  const validated = validateInput(input.body);
  if (validated.error) return { status: 400, body: { error: validated.error } };
  const v = validated.value;

  const limit = dailyLimit();
  if (await countRecentRequests(db, user.uid, nowMs) >= limit) {
    return {
      status: 429,
      body: { error: `하루 ${limit}건까지 무료로 의뢰할 수 있습니다. 내일 다시 이용해 주세요.`, code: 'DAILY_LIMIT' }
    };
  }

  const profile = await ensureUserProfile(db, user, nowMs, serverTimestamp);
  const userName = String(profile.name || user.name || '').trim();
  const phone = String(profile.phone || profile.userPhone || '').trim();

  const reqNum = generateRequestNumber(now);
  const resultToken = ResultView.generateResultToken();
  const resultUrl = ResultView.buildResultUrl(resultToken, deps.siteUrl);

  const requestData = {
    uid: user.uid,
    userId: user.uid,
    email: user.email,
    userName,
    phone,
    url: v.url,
    urls: [v.url],
    customerProductUrl: v.url,
    name: v.productName || '(링크로 확인 예정)',
    optionName: v.optionName,
    desc: v.note,
    price: v.price,
    clientIp: input.clientIp || null,
    urlSafety: {
      flagged: v.urlCheck.flagged === true,
      flags: v.urlCheck.flags || [],
      hostname: v.urlCheck.hostname || ''
    },
    requestNumber: reqNum,
    reqNum,
    source: 'link_request',
    isGuest: false,
    status: 'pending',
    statusDetail: '의뢰가 접수되었습니다. 확인이 끝나면 결과 링크를 보내드립니다.',
    progress: 10,
    estimatedTime: '최대 24시간',
    comparisonType: 'exact',
    reviewBoardAgree: false,
    resultToken,
    date: nowMs,
    createdAt: serverTimestamp(),
    lastUpdated: nowMs
  };

  const docRef = await db.collection('requests').add(requestData);

  let adminNotifySent = false;
  if (deps.notifyAdmin) {
    try {
      await deps.notifyAdmin({
        requestNumber: reqNum,
        requestType: '회원 링크 의뢰',
        customerEmail: user.email,
        productUrl: v.url,
        productOption: v.optionName,
        productPrice: v.price
      });
      adminNotifySent = true;
    } catch (err) {
      console.warn('link-request admin notify failed:', err.message || err);
    }
  }

  let customerNotifySent = false;
  if (deps.notifyCustomer) {
    try {
      const r = await deps.notifyCustomer({
        toEmail: user.email,
        toPhone: phone || undefined,
        userName: userName || '고객',
        requestNumber: reqNum,
        productOption: v.optionName,
        isGuest: false,
        source: 'link_request',
        requestType: '회원 링크 의뢰',
        resultUrl
      });
      customerNotifySent = !!(r && r.success);
    } catch (err) {
      console.warn('link-request customer notify failed:', err.message || err);
    }
  }

  return {
    status: 201,
    body: {
      success: true,
      requestNumber: reqNum,
      firebaseDocId: docRef.id,
      resultUrl,
      hasPhone: !!phone,
      alimtalkEnabled: !!deps.alimtalkEnabled,
      adminNotifySent,
      customerNotifySent
    }
  };
}

function normalizeMobilePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!/^01[016789]\d{7,8}$/.test(digits)) return null;
  return digits.length === 11
    ? `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`
    : `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
}

/**
 * 접수 후 「카카오톡으로도 받기」 — 해당 의뢰와 계정에 휴대폰 번호 저장
 */
async function saveNotifyPhone(deps, input) {
  const { db } = deps;
  const user = (input && input.user) || {};
  const body = (input && input.body) || {};
  if (!user.uid) return { status: 401, body: { error: '로그인이 필요합니다.', code: 'AUTH_REQUIRED' } };

  const phone = normalizeMobilePhone(body.phone);
  if (!phone) return { status: 400, body: { error: '휴대폰 번호를 확인해 주세요. 예: 010-1234-5678' } };

  const docId = String(body.firebaseDocId || '').trim();
  if (!docId) return { status: 400, body: { error: '의뢰 정보가 없습니다.' } };
  const ref = db.collection('requests').doc(docId);
  const snap = await ref.get();
  if (!snap.exists || (snap.data() || {}).uid !== user.uid) {
    return { status: 404, body: { error: '의뢰를 찾을 수 없습니다.' } };
  }

  await ref.update({ phone, lastUpdated: Date.now() });
  await db.collection('users').doc(user.uid).set({ phone, phoneNumber: phone }, { merge: true });
  return { status: 200, body: { ok: true, phone } };
}

/**
 * Authorization: Bearer <Firebase ID token> 확인
 */
async function verifyUserFromAuthHeader(auth, headerValue) {
  const m = String(headerValue || '').match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  try {
    const decoded = await auth.verifyIdToken(m[1].trim());
    const signIn = (decoded.firebase && decoded.firebase.sign_in_provider) || '';
    let provider = signIn;
    if (signIn === 'google.com') provider = 'google';
    else if (signIn === 'password') provider = 'email';
    else if (signIn === 'custom' && String(decoded.uid).startsWith('kakao_')) provider = 'kakao';
    return {
      uid: decoded.uid,
      email: decoded.email || '',
      name: decoded.name || decoded.displayName || '',
      provider
    };
  } catch (err) {
    return null;
  }
}

module.exports = {
  createLinkRequest,
  saveNotifyPhone,
  normalizeMobilePhone,
  verifyUserFromAuthHeader,
  validateInput
};
