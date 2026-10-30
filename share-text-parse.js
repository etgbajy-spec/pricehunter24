/**
 * 쇼핑 앱 「공유하기 → 복사」 문구에서 링크·상품명·가격 분리 (Node + 브라우저 공용)
 * 예: "[G마켓] 삼성 갤럭시 버즈3 프로 249,000원 https://item.gmarket.co.kr/Item?goodscode=123"
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ShareTextParse = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var URL_RE = /https?:\/\/[^\s<>"'`]+/i;
  var PRICE_RE = /(\d{1,3}(?:,\d{3})+|\d{4,9})\s*원/;
  var MAX_NAME_LENGTH = 150;

  var NOISE_PHRASES = [
    '쿠팡을 추천합니다', '추천합니다', '이 상품 어때요', '이 상품 어떠세요', '지금 바로 확인해보세요',
    '지금 확인해보세요', '확인해보세요', '구매하러 가기', '상품 보러가기', '보러가기', '바로가기',
    '친구에게 공유', '공유하기', '최대할인가', '할인가', '판매가', '최저가', '쿠폰적용가'
  ];

  var MALL_WORDS = /^(쿠팡|coupang|G마켓|지마켓|gmarket|옥션|auction|11번가|네이버\s*쇼핑|네이버|naver|스마트스토어|SSG|쓱|롯데ON|롯데온|알리익스프레스|AliExpress|아마존|Amazon)$/i;

  function trimUrl(url) {
    return url.replace(/[)\]}>,.!?。、]+$/, '');
  }

  function cleanName(text) {
    var t = String(text || '');
    t = t.replace(/\[[^\]]{0,20}\]|【[^】]{0,20}】|<[^>]{0,20}>/g, ' ');
    NOISE_PHRASES.forEach(function (p) {
      t = t.split(p).join(' ');
    });
    t = t.replace(/[▶►▷→👉✨🔥💥⭐️★☆♥❤️!?~]+/g, ' ');
    t = t.replace(/\s*[-|:·]\s*(쿠팡|G마켓|지마켓|옥션|11번가|네이버\s*쇼핑|스마트스토어|SSG\.COM|롯데ON)\s*$/i, '');
    t = t.replace(/\(\s*\)|（\s*）/g, ' ');
    t = t.replace(/\s+/g, ' ').replace(/^[\s\-|:·,.(（]+|[\s\-|:·,(（]+$/g, '').trim();
    if (MALL_WORDS.test(t)) return '';
    if (t.length < 2) return '';
    return t.slice(0, MAX_NAME_LENGTH);
  }

  /**
   * @returns {{url:string, name:string, price:number|null, hasExtraText:boolean}}
   */
  function parse(text) {
    var raw = String(text || '').trim();
    var empty = { url: '', name: '', price: null, hasExtraText: false };
    if (!raw) return empty;
    var m = raw.match(URL_RE);
    if (!m) return empty;

    var url = trimUrl(m[0]);
    var rest = (raw.slice(0, m.index) + ' ' + raw.slice(m.index + m[0].length)).trim();
    if (!rest) return { url: url, name: '', price: null, hasExtraText: false };

    var price = null;
    var pm = rest.match(PRICE_RE);
    if (pm) {
      price = parseInt(pm[1].replace(/,/g, ''), 10) || null;
      rest = rest.replace(pm[0], ' ');
    }
    return { url: url, name: cleanName(rest), price: price, hasExtraText: true };
  }

  return { parse: parse };
});
