(function () {
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  var narrow = window.matchMedia("(max-width: 767px)");
  var sectionObs = null;
  var rowObs = null;

  function formatWon(n) {
    return Math.round(n).toLocaleString("ko-KR") + "원";
  }

  function countUp(el, to, duration) {
    if (!el) return;
    if (reduced.matches || narrow.matches) {
      el.textContent = formatWon(to);
      el.classList.add("is-count-done");
      return;
    }
    var start = performance.now();
    var from = Math.max(0, Math.round(to * 0.72));
    function tick(now) {
      var t = Math.min(1, (now - start) / duration);
      var eased = 1 - Math.pow(1 - t, 3);
      var val = Math.round(from + (to - from) * eased);
      el.textContent = formatWon(val);
      if (t < 1) requestAnimationFrame(tick);
      else el.classList.add("is-count-done");
    }
    requestAnimationFrame(tick);
  }

  function activateSteps(row) {
    var steps = row.querySelectorAll(".ph-pr-steps li");
    if (!steps.length) return;
    if (reduced.matches || narrow.matches) {
      steps.forEach(function (li) { li.classList.add("is-on"); });
      return;
    }
    steps.forEach(function (li) { li.classList.remove("is-on"); });
    [0, 1, 2].forEach(function (i) {
      setTimeout(function () {
        if (steps[i]) steps[i].classList.add("is-on");
      }, 260 + i * 300);
    });
  }

  function playRow(row) {
    if (!row || row.dataset.played === "1") return;
    row.dataset.played = "1";
    row.classList.add("is-in");
    var duration = narrow.matches ? 900 : 1200;
    row.querySelectorAll("[data-count-to]").forEach(function (el) {
      var to = parseInt(el.getAttribute("data-count-to"), 10) || 0;
      countUp(el, to, duration);
    });
    activateSteps(row);
  }

  function markSection(section) {
    section.classList.add("is-in");
    var head = section.querySelector(".ph-pr-head, .center");
    if (head) head.classList.add("ph-pr-anim");
  }

  function isInViewport(el, ratio) {
    var r = el.getBoundingClientRect();
    var vh = window.innerHeight || document.documentElement.clientHeight;
    var visible = Math.min(r.bottom, vh) - Math.max(r.top, 0);
    return visible > Math.min(r.height, vh) * (ratio || 0.12);
  }

  function disconnect() {
    if (sectionObs) { sectionObs.disconnect(); sectionObs = null; }
    if (rowObs) { rowObs.disconnect(); rowObs = null; }
  }

  window.initPurchaseReportMotion = function (container) {
    var section = document.getElementById("reviews-section");
    if (!section) return;
    var rows = (container || section).querySelectorAll(".ph-pr-row");
    disconnect();

    if (reduced.matches || !("IntersectionObserver" in window)) {
      markSection(section);
      rows.forEach(function (row) {
        row.classList.add("is-in");
        row.dataset.played = "1";
        row.querySelectorAll(".ph-pr-steps li").forEach(function (li) {
          li.classList.add("is-on");
        });
      });
      return;
    }

    sectionObs = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          markSection(section);
          sectionObs.unobserve(section);
        });
      },
      { threshold: 0.12, rootMargin: "0px 0px -4% 0px" }
    );
    sectionObs.observe(section);

    rowObs = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          playRow(entry.target);
          rowObs.unobserve(entry.target);
        });
      },
      { threshold: 0.14, rootMargin: "0px 0px -4% 0px" }
    );
    rows.forEach(function (row) {
      rowObs.observe(row);
      if (isInViewport(row, 0.14)) playRow(row);
    });
    if (isInViewport(section, 0.1)) markSection(section);

    // Safety: never leave cards invisible if observer misses
    setTimeout(function () {
      if (!section.classList.contains("is-in") && isInViewport(section, 0.05)) {
        markSection(section);
      }
      rows.forEach(function (row) {
        if (row.dataset.played !== "1" && isInViewport(row, 0.05)) playRow(row);
      });
    }, 1800);
  };

  document.addEventListener("DOMContentLoaded", function () {
    var cards = document.getElementById("hero-savings-cards");
    if (cards && cards.querySelector(".ph-pr-row")) {
      window.initPurchaseReportMotion(cards);
    }
  });
})();
