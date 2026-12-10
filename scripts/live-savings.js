(function () {
  var section = document.getElementById("ph-total-savings");
  if (!section) return;

  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  var narrow = window.matchMedia("(max-width: 767px)");
  var flaps = document.getElementById("hero-gap-savings");
  var rateEl = document.getElementById("hero-gap-rate");
  var panel = section.querySelector(".ph-ls-panel");
  var ambient = section.querySelector(".ph-ls-ambient");
  var targetValue = 0;
  var played = false;
  var expandTween = null;

  function formatInt(n) {
    return Math.max(0, Math.round(n || 0)).toLocaleString("ko-KR");
  }

  function buildFlaps(value) {
    if (!flaps) return;
    var text = formatInt(value);
    var frag = document.createDocumentFragment();
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (ch === "," || ch === ".") {
        var sep = document.createElement("span");
        sep.className = "ph-ls-sep";
        sep.textContent = ch;
        sep.setAttribute("aria-hidden", "true");
        frag.appendChild(sep);
        continue;
      }
      var slot = document.createElement("span");
      slot.className = "ph-ls-slot";
      slot.setAttribute("data-digit", ch);
      var reel = document.createElement("span");
      reel.className = "ph-ls-reel";
      for (var d = 0; d <= 9; d++) {
        var cell = document.createElement("span");
        cell.textContent = String(d);
        reel.appendChild(cell);
      }
      slot.appendChild(reel);
      frag.appendChild(slot);
    }
    flaps.replaceChildren(frag);
    flaps.setAttribute("aria-label", text + "원");
  }

  function landSlotsInstant(value) {
    buildFlaps(value);
    if (!flaps) return;
    flaps.querySelectorAll(".ph-ls-slot").forEach(function (slot) {
      var digit = parseInt(slot.getAttribute("data-digit"), 10) || 0;
      var reel = slot.querySelector(".ph-ls-reel");
      if (reel) {
        reel.style.transition = "none";
        reel.style.transform = "translate3d(0, -" + digit * 1.18 + "em, 0)";
      }
      slot.classList.add("is-landed");
    });
  }

  function playOdometer(value) {
    if (!flaps) return;
    if (reduced.matches) {
      landSlotsInstant(value);
      section.classList.add("is-settled");
      return;
    }

    buildFlaps(value);
    var slots = flaps.querySelectorAll(".ph-ls-slot");
    var stagger = narrow.matches ? 70 : 100;
    var duration = narrow.matches ? 1400 : 1900;

    slots.forEach(function (slot, index) {
      var digit = parseInt(slot.getAttribute("data-digit"), 10) || 0;
      var reel = slot.querySelector(".ph-ls-reel");
      if (!reel) return;
      reel.style.transition = "none";
      reel.style.transform = "translate3d(0, 0, 0)";
      void reel.offsetWidth;
      setTimeout(function () {
        reel.style.transition =
          "transform " + duration + "ms cubic-bezier(0.22, 1, 0.36, 1)";
        reel.style.transform = "translate3d(0, -" + digit * 1.18 + "em, 0)";
        setTimeout(function () {
          slot.classList.add("is-landed");
        }, duration * 0.85);
      }, index * stagger);
    });

    var total = Math.max(0, slots.length - 1) * stagger + duration;
    setTimeout(function () {
      section.classList.add("is-settled");
    }, Math.min(2200, Math.max(1100, total * 0.62)));
  }

  function tryPlay() {
    if (played || section.hidden) return;
    if (!(targetValue > 0)) return;
    played = true;
    section.classList.add("is-ready");
    playOdometer(targetValue);
  }

  function isSectionVisible() {
    var r = section.getBoundingClientRect();
    var vh = window.innerHeight || document.documentElement.clientHeight;
    return r.top < vh * 0.85 && r.bottom > vh * 0.12;
  }

  function observePlay() {
    if (!("IntersectionObserver" in window)) {
      tryPlay();
      return;
    }
    if (window.__phLsPlayIo) {
      window.__phLsPlayIo.disconnect();
      window.__phLsPlayIo = null;
    }
    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting || !(targetValue > 0)) return;
          tryPlay();
          if (played) {
            io.disconnect();
            window.__phLsPlayIo = null;
          }
        });
      },
      { threshold: 0.28, rootMargin: "0px 0px -6% 0px" }
    );
    window.__phLsPlayIo = io;
    io.observe(section);
    if (isSectionVisible() && targetValue > 0) tryPlay();
  }

  function applyExpandProgress(p) {
    if (!panel) return;
    var startInset = window.innerWidth >= 1440 ? 72 : window.innerWidth >= 1100 ? 56 : 28;
    var startRadius = 40;
    if (narrow.matches) {
      startInset = 10;
      startRadius = 20;
    }
    var t = Math.min(1, Math.max(0, p));
    var e = t * t * (3 - 2 * t);
    panel.style.setProperty("--ls-inset", (startInset * (1 - e)).toFixed(2) + "px");
    panel.style.setProperty("--ls-radius", (startRadius * (1 - e)).toFixed(2) + "px");
  }

  function onScrollExpand() {
    if (!panel || section.hidden || reduced.matches) return;
    var rect = section.getBoundingClientRect();
    var vh = window.innerHeight || document.documentElement.clientHeight;
    var progress = (vh * 0.78 - rect.top) / Math.max(1, vh * 0.36);
    applyExpandProgress(progress);
  }

  function setupExpand() {
    if (!panel) return;
    if (reduced.matches) {
      applyExpandProgress(1);
      return;
    }
    if (window.gsap && window.ScrollTrigger && !narrow.matches) {
      if (expandTween) {
        expandTween.scrollTrigger && expandTween.scrollTrigger.kill();
        expandTween.kill();
        expandTween = null;
      }
      window.gsap.registerPlugin(window.ScrollTrigger);
      var startInset = window.innerWidth >= 1440 ? 72 : window.innerWidth >= 1100 ? 56 : 28;
      expandTween = window.gsap.fromTo(
        panel,
        { "--ls-inset": startInset + "px", "--ls-radius": "40px" },
        {
          "--ls-inset": "0px",
          "--ls-radius": "0px",
          ease: "none",
          scrollTrigger: {
            trigger: section,
            start: "top 78%",
            end: "center 42%",
            scrub: 0.45,
            invalidateOnRefresh: true
          }
        }
      );
      return;
    }
    onScrollExpand();
    if (!window.__phLsExpandBound) {
      window.__phLsExpandBound = true;
      window.addEventListener("scroll", onScrollExpand, { passive: true });
    }
  }

  window.setLiveSavingsValue = function (totalSavings, avgRate) {
    targetValue = Math.max(0, Math.round(totalSavings || 0));
    if (rateEl && typeof avgRate === "number") {
      rateEl.textContent = String(Math.round(avgRate));
    }
    section.hidden = false;
    section.removeAttribute("hidden");
    if (targetValue > 0) {
      setupExpand();
      if (!played) {
        // Show the real total immediately so the section never looks empty,
        // then replay the odometer when it enters the viewport.
        landSlotsInstant(targetValue);
        section.classList.add("is-ready");
        played = false;
        observePlay();
      } else {
        landSlotsInstant(targetValue);
        section.classList.add("is-settled", "is-ready");
      }
    } else {
      buildFlaps(0);
      section.classList.add("is-ready");
    }
  };

  // Mount visible immediately so the section never disappears before data arrives.
  section.hidden = false;
  section.removeAttribute("hidden");
  buildFlaps(0);

  window.paintSavingsDigits = function (el, text) {
    if (!el || el.id !== "hero-gap-savings") {
      if (el) el.textContent = text;
      return;
    }
    var n = parseInt(String(text).replace(/[^\d]/g, ""), 10) || 0;
    if (!played) {
      targetValue = n;
      buildFlaps(0);
      return;
    }
    landSlotsInstant(n);
  };

  function bindAmbient() {
    if (!ambient || reduced.matches || narrow.matches) return;
    var raf = 0;
    section.addEventListener("pointermove", function (e) {
      if (raf) return;
      raf = requestAnimationFrame(function () {
        raf = 0;
        var rect = section.getBoundingClientRect();
        var x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100;
        var y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 100;
        ambient.style.setProperty("--ls-mx", x.toFixed(2) + "%");
        ambient.style.setProperty("--ls-my", y.toFixed(2) + "%");
      });
    });
  }

  section.classList.add("ph-ls");
  if (flaps && !flaps.classList.contains("ph-ls-flaps")) {
    flaps.classList.add("ph-ls-flaps");
  }
  bindAmbient();

  if (!section.hidden) {
    setupExpand();
    observePlay();
  }

  window.addEventListener("resize", function () {
    if (!section.hidden) setupExpand();
  });

  if (window.heroGapStats && window.heroGapStats.totalSavings > 0) {
    window.setLiveSavingsValue(
      window.heroGapStats.totalSavings,
      window.heroGapStats.avgRate
    );
  }
})();
