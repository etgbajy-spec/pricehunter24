/**
 * 고객 여정 테스트 — 링크 제출 → 가입·로그인 → 의뢰 접수 → 결과 링크 → 완료 알림
 * 실제 Firestore 대신 메모리 DB를 사용하므로 운영 데이터에 영향이 없다.
 * 실행: npm run test:journey
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

process.env.LINK_REQUEST_DAILY_LIMIT = '3';
process.env.SITE_URL = 'https://pricehunt24.com';

const LinkRequest = require('../link-request-core');
const ResultView = require('../result-view-core');
const CustomerEmail = require('../customer-notify-email');
const Alimtalk = require('../kakao-alimtalk');
const ShareTextParse = require('../share-text-parse');
const PreAnalysis = require('../pre-analysis-core');
const { validateProductLinkUrl } = require('../url-safety');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ✓ ' + name);
  } catch (e) {
    failed++;
    console.error('  ✗ ' + name + '\n    ' + (e && e.message));
  }
}

function createFakeDb() {
  const collections = {};
  let seq = 0;
  const col = (name) => (collections[name] = collections[name] || new Map());
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

  function docRef(name, id) {
    return {
      id,
      async get() {
        const exists = col(name).has(id);
        return { id, exists, data: () => clone(col(name).get(id)) };
      },
      async set(data, opts) {
        const prev = opts && opts.merge ? col(name).get(id) || {} : {};
        col(name).set(id, Object.assign({}, prev, clone(data)));
      },
      async update(data) {
        col(name).set(id, Object.assign({}, col(name).get(id), clone(data)));
      }
    };
  }

  function query(name, filters, lim) {
    return {
      where(field, op, value) { return query(name, filters.concat([[field, value]]), lim); },
      limit(n) { return query(name, filters, n); },
      async get() {
        const docs = [...col(name).entries()]
          .filter(([, d]) => filters.every(([f, v]) => d[f] === v))
          .slice(0, lim || Infinity)
          .map(([id, d]) => ({ id, ref: docRef(name, id), data: () => clone(d) }));
        return { empty: docs.length === 0, docs };
      }
    };
  }

  return {
    collection(name) {
      return Object.assign(query(name, [], null), {
        doc: (id) => docRef(name, id),
        async add(data) {
          const id = 'doc' + ++seq;
          col(name).set(id, clone(data));
          return { id };
        }
      });
    },
    raw: (name) => col(name)
  };
}

function createDeps(db, sent) {
  return {
    db,
    serverTimestamp: () => 'SERVER_TIMESTAMP',
    notifyAdmin: async (p) => { sent.admin.push(p); },
    notifyCustomer: async (p) => { sent.customer.push(p); return { success: true }; },
    alimtalkEnabled: true
  };
}

const KAKAO_USER = { uid: 'kakao_12345', email: 'customer@example.com', name: '김고객', provider: 'kakao' };
const PRODUCT_BODY = {
  url: 'https://www.coupang.com/vp/products/7654321',
  productName: '소니 WH-1000XM5',
  optionName: '블랙',
  price: '429,000',
  note: '이번 주 안에 받아야 해요'
};

function loadAuthReturn(search, storage) {
  const sandbox = {
    window: {
      location: { search },
      sessionStorage: {
        getItem: (k) => (k in storage ? storage[k] : null),
        setItem: (k, v) => { storage[k] = String(v); },
        removeItem: (k) => { delete storage[k]; }
      }
    },
    URLSearchParams,
    JSON,
    Date
  };
  const code = fs.readFileSync(path.join(__dirname, '..', 'auth-return.js'), 'utf8');
  vm.runInNewContext(code, sandbox);
  return sandbox.window.AuthReturn;
}

(async () => {
  const db = createFakeDb();
  const sent = { admin: [], customer: [] };
  const deps = createDeps(db, sent);
  let firstResult = null;

  console.log('⓪ 쇼핑 앱 공유 문구 붙여넣기');

  await test('G마켓 공유 문구 → 링크·상품명·가격 분리', () => {
    const r = ShareTextParse.parse('[G마켓] 삼성전자 갤럭시 버즈3 프로 249,000원 https://item.gmarket.co.kr/Item?goodscode=4464727804');
    assert.strictEqual(r.url, 'https://item.gmarket.co.kr/Item?goodscode=4464727804');
    assert.strictEqual(r.name, '삼성전자 갤럭시 버즈3 프로');
    assert.strictEqual(r.price, 249000);
  });

  await test('쿠팡 여러 줄 공유 문구 → 홍보 문구 제거', () => {
    const r = ShareTextParse.parse('쿠팡을 추천합니다!\n소니 WH-1000XM5 블랙\nhttps://link.coupang.com/a/bXyZ12');
    assert.strictEqual(r.url, 'https://link.coupang.com/a/bXyZ12');
    assert.strictEqual(r.name, '소니 WH-1000XM5 블랙');
  });

  await test('네이버 단축 링크 공유 문구 → 상품명 + 신뢰 링크', () => {
    const r = ShareTextParse.parse('로지텍 MX Master 3S - 네이버쇼핑\nhttps://naver.me/x8AbCd');
    assert.strictEqual(r.name, '로지텍 MX Master 3S');
    assert.strictEqual(validateProductLinkUrl(r.url).flagged, false);
  });

  await test('링크만 붙여넣으면 상품명은 건드리지 않음', () => {
    const r = ShareTextParse.parse('https://www.coupang.com/vp/products/1');
    assert.strictEqual(r.hasExtraText, false);
    assert.strictEqual(r.name, '');
  });

  await test('쇼핑몰 이름만 있으면 상품명으로 쓰지 않음, 링크 끝 괄호 제거', () => {
    const r = ShareTextParse.parse('[쿠팡] 쿠팡 (https://www.coupang.com/vp/products/1)');
    assert.strictEqual(r.name, '');
    assert.strictEqual(r.url, 'https://www.coupang.com/vp/products/1');
  });

  console.log('\n① 링크 제출 → 로그인 전');

  await test('로그인 없이 제출하면 401 (AUTH_REQUIRED)', async () => {
    const r = await LinkRequest.createLinkRequest(deps, { user: {}, body: PRODUCT_BODY });
    assert.strictEqual(r.status, 401);
    assert.strictEqual(r.body.code, 'AUTH_REQUIRED');
  });

  await test('카카오 로그인 토큰을 kakao 계정으로 인식', async () => {
    const fakeAuth = {
      verifyIdToken: async () => ({ uid: 'kakao_12345', email: 'customer@example.com', name: '김고객', firebase: { sign_in_provider: 'custom' } })
    };
    const user = await LinkRequest.verifyUserFromAuthHeader(fakeAuth, 'Bearer abc');
    assert.strictEqual(user.provider, 'kakao');
    assert.strictEqual(user.uid, 'kakao_12345');
  });

  await test('위조·만료 토큰은 로그인으로 인정하지 않음', async () => {
    const fakeAuth = { verifyIdToken: async () => { throw new Error('expired'); } };
    assert.strictEqual(await LinkRequest.verifyUserFromAuthHeader(fakeAuth, 'Bearer bad'), null);
    assert.strictEqual(await LinkRequest.verifyUserFromAuthHeader(fakeAuth, ''), null);
  });

  console.log('\n② 가입·로그인 후 원래 의뢰 화면으로 복귀');

  await test('의뢰 화면으로 돌아가는 주소는 허용', () => {
    const ar = loadAuthReturn('?next=' + encodeURIComponent('request-lite.html?resume=1'), {});
    assert.strictEqual(ar.peek(), 'request-lite.html?resume=1');
  });

  await test('외부 사이트로 보내는 주소는 차단', () => {
    ['https://evil.example/x.html', '//evil.example/a.html', '/\\evil.example/a.html', 'a//evil.html', '../x.html', 'javascript:alert(1)'].forEach((bad) => {
      const ar = loadAuthReturn('?next=' + encodeURIComponent(bad), {});
      assert.strictEqual(ar.consume('index.html'), 'index.html', bad);
    });
  });

  await test('카카오에 다녀와 주소에 next가 없어도 복귀 (sessionStorage)', () => {
    const storage = {};
    loadAuthReturn('?next=' + encodeURIComponent('request-lite.html?resume=1') + '&auto=kakao', storage).captureFromQuery();
    const afterKakao = loadAuthReturn('?code=xyz&v=1', storage);
    assert.strictEqual(afterKakao.consume('more-reviews.html'), 'request-lite.html?resume=1');
    assert.strictEqual(afterKakao.consume('more-reviews.html'), 'more-reviews.html', '한 번만 사용');
  });

  console.log('\n③ 의뢰 접수');

  await test('옵션 없이 제출하면 400', async () => {
    const r = await LinkRequest.createLinkRequest(deps, { user: KAKAO_USER, body: Object.assign({}, PRODUCT_BODY, { optionName: '' }) });
    assert.strictEqual(r.status, 400);
  });

  await test('위험한 링크(내부 주소)는 400', async () => {
    const r = await LinkRequest.createLinkRequest(deps, { user: KAKAO_USER, body: Object.assign({}, PRODUCT_BODY, { url: 'http://127.0.0.1/admin' }) });
    assert.strictEqual(r.status, 400);
  });

  await test('처음 온 고객 의뢰 → 201, 결과 링크 발급', async () => {
    const r = await LinkRequest.createLinkRequest(deps, { user: KAKAO_USER, body: PRODUCT_BODY, clientIp: '1.2.3.4' });
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    assert.ok(/^https:\/\/pricehunt24\.com\/result\.html\?t=[A-Za-z0-9_-]{24,}$/.test(r.body.resultUrl), r.body.resultUrl);
    assert.ok(/^#PH-\d{11}$/.test(r.body.requestNumber));
    assert.strictEqual(r.body.hasPhone, false);
    assert.strictEqual(r.body.alimtalkEnabled, true, '번호 입력 칸을 보여줄 조건');
    firstResult = r.body;
  });

  await test('가입 정보 자동 생성 — 전화번호 없이 이름만', async () => {
    const user = db.raw('users').get('kakao_12345');
    assert.ok(user, 'users 문서 없음');
    assert.strictEqual(user.name, '김고객');
    assert.strictEqual(user.loginMethod, 'kakao');
    assert.strictEqual(user.profileIncomplete, false);
    assert.ok(!user.phone);
  });

  await test('의뢰 문서 — 회원 의뢰로 저장, 내 의뢰 목록에 보이도록 email·uid 포함', async () => {
    const doc = db.raw('requests').get(firstResult.firebaseDocId);
    assert.strictEqual(doc.uid, 'kakao_12345');
    assert.strictEqual(doc.email, 'customer@example.com');
    assert.strictEqual(doc.source, 'link_request');
    assert.strictEqual(doc.isGuest, false);
    assert.strictEqual(doc.price, 429000);
    assert.strictEqual(doc.desc, '이번 주 안에 받아야 해요');
    assert.strictEqual(doc.estimatedTime, '최대 24시간');
    assert.ok(firstResult.resultUrl.endsWith(doc.resultToken));
  });

  await test('관리자 알림 + 고객 접수 알림(결과 링크 포함) 발송', async () => {
    assert.strictEqual(sent.admin.length, 1);
    assert.strictEqual(sent.customer.length, 1);
    assert.strictEqual(sent.customer[0].resultUrl, firstResult.resultUrl);
    const email = CustomerEmail.buildCustomerReceivedParams(Object.assign({ toEmail: 'customer@example.com' }, sent.customer[0]));
    assert.strictEqual(email.check_url, firstResult.resultUrl);
    assert.ok(email.product_name.includes('최대 24시간'));
  });

  console.log('\n③-1 접수 직후: 카카오톡 알림 번호 · 사전 분석');

  await test('잘못된 번호는 400', async () => {
    const r = await LinkRequest.saveNotifyPhone({ db }, { user: KAKAO_USER, body: { phone: '0101234', firebaseDocId: firstResult.firebaseDocId } });
    assert.strictEqual(r.status, 400);
  });

  await test('다른 사람 의뢰에는 번호를 저장할 수 없음 (404)', async () => {
    const r = await LinkRequest.saveNotifyPhone({ db }, { user: { uid: 'kakao_other' }, body: { phone: '01012345678', firebaseDocId: firstResult.firebaseDocId } });
    assert.strictEqual(r.status, 404);
  });

  await test('번호 저장 → 의뢰·계정에 반영 (완료 알림톡 대상)', async () => {
    const r = await LinkRequest.saveNotifyPhone({ db }, { user: KAKAO_USER, body: { phone: '01012345678', firebaseDocId: firstResult.firebaseDocId } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(db.raw('requests').get(firstResult.firebaseDocId).phone, '010-1234-5678');
    assert.strictEqual(db.raw('users').get('kakao_12345').phone, '010-1234-5678');
  });

  const stubPipeline = {
    calls: 0,
    async collectPrices() {
      this.calls++;
      return {
        collectedAt: '2026-10-30T00:00:00.000Z',
        lowestPrice: 389000,
        candidates: [{ title: 'SONY WH-1000XM5', price: 389000, link: 'https://shop.example/a', matchLevel: 'exact', extra: undefined }],
        bestCandidate: { title: 'SONY WH-1000XM5', price: 389000, link: 'https://shop.example/a', matchLevel: 'exact' },
        automation: { confidence: 'high', usableCount: 1, candidateCount: 1 }
      };
    },
    async generateDraft() {
      return { draft: { price: '389,000원', link: 'https://shop.example/a', decision: { verdict: 'switch' } }, mode: 'rule_based' };
    }
  };

  await test('사전 분석 → 의뢰 문서에 후보·초안 저장', async () => {
    const r = await PreAnalysis.runPreAnalysis({ db, pipeline: stubPipeline }, { user: KAKAO_USER, body: { firebaseDocId: firstResult.firebaseDocId } });
    assert.strictEqual(r.status, 200);
    const auto = db.raw('requests').get(firstResult.firebaseDocId).autoAnalysis;
    assert.strictEqual(auto.status, 'ready');
    assert.strictEqual(auto.priceData.automation.confidence, 'high');
    assert.strictEqual(auto.draft.decision.verdict, 'switch');
  });

  await test('사전 분석은 한 번만 실행 (중복 호출 무시)', async () => {
    const r = await PreAnalysis.runPreAnalysis({ db, pipeline: stubPipeline }, { user: KAKAO_USER, body: { firebaseDocId: firstResult.firebaseDocId } });
    assert.strictEqual(r.body.skipped, true);
    assert.strictEqual(stubPipeline.calls, 1);
  });

  await test('다른 사람 의뢰는 사전 분석 불가 (404)', async () => {
    const r = await PreAnalysis.runPreAnalysis({ db, pipeline: stubPipeline }, { user: { uid: 'kakao_other' }, body: { firebaseDocId: firstResult.firebaseDocId } });
    assert.strictEqual(r.status, 404);
  });

  console.log('\n④ 결과 링크 열기 (로그인 없이)');

  const token = () => decodeURIComponent(firstResult.resultUrl.split('t=')[1]);

  await test('진행 중 화면 — 개인정보는 응답에 없음', async () => {
    const r = await ResultView.getPublicResult(db, token());
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.result.status, 'in_progress');
    assert.strictEqual(r.body.result.productName, '소니 WH-1000XM5');
    const json = JSON.stringify(r.body);
    ['customer@example.com', 'kakao_12345', '1.2.3.4', '010-1234-5678', 'autoAnalysis', token()].forEach((secret) => {
      assert.ok(!json.includes(secret), '노출됨: ' + secret);
    });
  });

  await test('링크를 처음 연 시각 기록, 리포트 확인은 아직 아님', async () => {
    const doc = db.raw('requests').get(firstResult.firebaseDocId);
    assert.ok(doc.firstViewedAt > 0);
    assert.ok(!doc.reportViewedAt);
  });

  await test('잘못된 링크 400 / 없는 링크 404', async () => {
    assert.strictEqual((await ResultView.getPublicResult(db, 'abc')).status, 400);
    assert.strictEqual((await ResultView.getPublicResult(db, 'x'.repeat(32))).status, 404);
  });

  console.log('\n⑤ 관리자 리포트 저장 → 완료 알림 → 결과 확인');

  await test('리포트 저장 후 결과 링크에서 완료 화면', async () => {
    const ref = db.collection('requests').doc(firstResult.firebaseDocId);
    await ref.update({
      status: '답변완료',
      purchaseReport: {
        reportVersion: 'v2',
        price: '389,000원',
        origin: 'A몰',
        link: 'https://shop.example/a',
        summary: '<p>같은 모델 기준 40,000원 저렴</p>',
        decision: { verdict: 'buy', summary: '구매 추천', confidence: 90 },
        grounding: { warnings: ['내부용'] },
        automation: { confidence: 'high' },
        adminMemo: '내부 메모'
      }
    });
    const r = await ResultView.getPublicResult(db, token());
    assert.strictEqual(r.body.result.status, 'complete');
    assert.strictEqual(r.body.result.report.price, '389,000원');
    assert.strictEqual(r.body.result.report.decision.verdict, 'buy');
    const json = JSON.stringify(r.body);
    assert.ok(!json.includes('내부용') && !json.includes('내부 메모') && !json.includes('automation'), '내부 정보 노출');
    assert.ok(db.raw('requests').get(firstResult.firebaseDocId).reportViewedAt > 0, '리포트 확인 시각 기록');
  });

  await test('완료 알림 이메일·카카오톡이 결과 링크로 연결', async () => {
    const data = db.raw('requests').get(firstResult.firebaseDocId);
    const params = CustomerEmail.buildParamsFromRequestData(data, { toEmail: data.email });
    assert.strictEqual(params.resultUrl, firstResult.resultUrl);
    const email = CustomerEmail.buildCustomerCompleteParams(params);
    assert.strictEqual(email.check_url, firstResult.resultUrl);
    assert.strictEqual(email.cta_label, '결과 바로 보기 →');
    const kakao = Alimtalk.buildRequestCompleteVariables(params);
    assert.strictEqual(kakao['#{확인링크}'], firstResult.resultUrl);
  });

  await test('예전 게스트 의뢰(결과 링크 없음)는 기존 안내 유지', async () => {
    const params = CustomerEmail.buildParamsFromRequestData({ email: 'g@example.com', isGuest: true, requestNumber: '#PH-1' }, { toEmail: 'g@example.com' });
    const email = CustomerEmail.buildCustomerCompleteParams(params);
    assert.ok(email.check_url.includes('/guest-result.html'));
  });

  console.log('\n⑥ 남용 방지');

  await test('하루 한도(테스트 3건) 초과 시 429', async () => {
    const user = { uid: 'google_999', email: 'heavy@example.com', name: '많이', provider: 'google' };
    for (let i = 0; i < 3; i++) {
      const ok = await LinkRequest.createLinkRequest(deps, { user, body: PRODUCT_BODY });
      assert.strictEqual(ok.status, 201);
    }
    const r = await LinkRequest.createLinkRequest(deps, { user, body: PRODUCT_BODY });
    assert.strictEqual(r.status, 429);
    assert.strictEqual(r.body.code, 'DAILY_LIMIT');
  });

  await test('이메일 없는 계정은 결과를 보낼 수 없어 400', async () => {
    const r = await LinkRequest.createLinkRequest(deps, { user: { uid: 'kakao_noemail', email: '', name: '이름' }, body: PRODUCT_BODY });
    assert.strictEqual(r.status, 400);
    assert.strictEqual(r.body.code, 'EMAIL_REQUIRED');
  });

  console.log('\n' + (failed ? `실패 ${failed}건 / 통과 ${passed}건` : `모두 통과 (${passed}건)`));
  if (failed) process.exitCode = 1;
})();
