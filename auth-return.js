/**
 * 로그인·가입 후 원래 페이지로 돌아가기 (?next=)
 * 카카오 로그인은 외부로 나갔다 돌아오므로 sessionStorage에 보관해 둔다.
 */
(function (global) {
  'use strict';

  var KEY = 'ph_auth_next';
  var MAX_AGE_MS = 60 * 60 * 1000;
  var SAFE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]*\.html(\?[a-zA-Z0-9._=&%-]*)?$/;

  function normalize(next) {
    if (!next) return '';
    var value = String(next);
    try { value = decodeURIComponent(value); } catch (e) { /* keep raw */ }
    if (value.indexOf('//') !== -1 || value.indexOf('..') !== -1) return '';
    return SAFE_RE.test(value) ? value : '';
  }

  function fromQuery() {
    return normalize(new URLSearchParams(global.location.search).get('next'));
  }

  function remember(next) {
    var value = normalize(next);
    if (!value) return;
    try {
      global.sessionStorage.setItem(KEY, JSON.stringify({ next: value, at: Date.now() }));
    } catch (e) { /* storage unavailable */ }
  }

  function captureFromQuery() {
    var value = fromQuery();
    if (value) remember(value);
    return value;
  }

  function peek() {
    var value = fromQuery();
    if (value) return value;
    try {
      var saved = JSON.parse(global.sessionStorage.getItem(KEY) || 'null');
      if (saved && saved.next && Date.now() - saved.at < MAX_AGE_MS) return normalize(saved.next);
    } catch (e) { /* ignore */ }
    return '';
  }

  function consume(fallback) {
    var value = peek();
    try { global.sessionStorage.removeItem(KEY); } catch (e) { /* ignore */ }
    return value || fallback;
  }

  function withNext(page, next) {
    var value = normalize(next);
    if (!value) return page;
    return page + (page.indexOf('?') >= 0 ? '&' : '?') + 'next=' + encodeURIComponent(value);
  }

  global.AuthReturn = {
    normalize: normalize,
    remember: remember,
    captureFromQuery: captureFromQuery,
    peek: peek,
    consume: consume,
    withNext: withNext
  };
})(window);
