(function () {
  window.__phSplashV2 = true;
  var TOTAL_MS = 9800;
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  var timers = [];
  var running = false;

  function clearTimers() {
    timers.forEach(clearTimeout);
    timers = [];
  }

  function later(ms, fn) {
    var id = setTimeout(fn, ms);
    timers.push(id);
    return id;
  }

  function setProgress(ratio) {
    var bar = document.getElementById("splash-ad-progress-bar");
    if (bar) bar.style.width = Math.min(100, Math.max(0, ratio * 100)) + "%";
  }

  function activate(name) {
    document.querySelectorAll(".sp2-scene").forEach(function (el) {
      el.classList.toggle("is-active", el.getAttribute("data-scene") === name);
    });
  }

  function resetFlags(splash) {
    [
      "is-products",
      "is-hook",
      "is-pasted",
      "is-expanded",
      "is-report",
      "is-diff",
      "is-handoff",
      "is-lit",
      "hiding"
    ].forEach(function (c) {
      splash.classList.remove(c);
    });
    document.querySelectorAll(".sp2-mask").forEach(function (m) {
      m.classList.remove("is-in");
    });
  }

  function finishSplashScreen(fadeMs) {
    var splash = document.getElementById("splash-screen");
    if (!splash) return;
    clearTimers();
    running = false;
    try {
      sessionStorage.setItem("ph_splash_seen", "true");
    } catch (e) { /* ignore */ }
    document.documentElement.classList.remove("ph-awaiting-splash");
    document.documentElement.classList.add("ph-splash-seen");
    splash.classList.add("hiding");
    splash.setAttribute("aria-hidden", "true");
    later(fadeMs || 320, function () {
      splash.style.display = "none";
      splash.classList.remove("show");
      if (document.body) {
        document.body.classList.remove("splash-active");
        document.body.style.overflow = "";
      }
      if (document.documentElement) document.documentElement.style.overflow = "";
      if (typeof window.showMainContent === "function") window.showMainContent();
      else {
        var hero = document.getElementById("hero-section");
        if (hero) {
          hero.style.visibility = "visible";
          hero.style.opacity = "1";
        }
      }
    });
  }

  function skipSplashScreen() {
    finishSplashScreen(220);
  }

  function runSplashAdTimeline(splash) {
    if (!splash || running) return;
    running = true;
    clearTimers();
    resetFlags(splash);
    splash.classList.add("splash-v2", "show", "is-lit");
    activate("products");
    setProgress(0);

    if (reduced.matches) {
      activate("handoff");
      splash.classList.add("is-handoff");
      setProgress(1);
      later(700, function () {
        finishSplashScreen(250);
      });
      return;
    }

    // products settle
    splash.classList.add("is-products");
    setProgress(0.05);

    // hook + mask reveal
    later(1200, function () {
      activate("hook");
      splash.classList.add("is-hook");
      setProgress(0.16);
      later(120, function () {
        var masks = splash.querySelectorAll(".sp2-mask");
        masks.forEach(function (m) {
          m.classList.add("is-in");
        });
      });
    });

    // paste url + expand checklist
    later(3000, function () {
      activate("check");
      splash.classList.add("is-pasted");
      setProgress(0.34);
    });
    later(3700, function () {
      splash.classList.add("is-expanded");
      setProgress(0.44);
    });

    // morph to report + price diff
    later(5000, function () {
      activate("report");
      splash.classList.add("is-report");
      setProgress(0.6);
    });
    later(6000, function () {
      splash.classList.add("is-diff");
      setProgress(0.72);
    });

    // handoff to homepage composition
    later(7600, function () {
      activate("handoff");
      splash.classList.add("is-handoff");
      setProgress(0.88);
    });

    later(TOTAL_MS, function () {
      setProgress(1);
      finishSplashScreen(560);
    });
  }

  function initSplashScreen() {
    var splash = document.getElementById("splash-screen");
    var seen = false;
    try {
      seen = sessionStorage.getItem("ph_splash_seen") === "true";
    } catch (e) { /* ignore */ }

    if (!splash || seen) {
      document.documentElement.classList.remove("ph-awaiting-splash");
      document.documentElement.classList.add("ph-splash-seen");
      if (splash) {
        splash.style.display = "none";
        splash.classList.remove("show");
        splash.setAttribute("aria-hidden", "true");
      }
      if (document.body) {
        document.body.classList.remove("splash-active");
        document.body.style.overflow = "";
      }
      if (typeof window.showMainContent === "function") window.showMainContent();
      if (typeof window.bindGuestTrialUi === "function") window.bindGuestTrialUi();
      return;
    }

    splash.classList.add("splash-v2", "show");
    splash.style.display = "flex";
    splash.setAttribute("aria-hidden", "false");
    document.documentElement.classList.add("ph-awaiting-splash");
    if (document.body) {
      document.body.classList.add("splash-active");
      document.body.style.overflow = "hidden";
    }
    document.documentElement.style.overflow = "hidden";

    var hero = document.getElementById("hero-section");
    if (hero) {
      hero.style.visibility = "hidden";
      hero.style.opacity = "0";
    }

    var skip = document.getElementById("splash-skip-btn");
    if (skip && !skip.dataset.boundV2) {
      skip.dataset.boundV2 = "true";
      skip.addEventListener("click", function (e) {
        e.preventDefault();
        e.stopPropagation();
        skipSplashScreen();
      });
    }

    var trial = document.getElementById("splash-trial-btn");
    if (trial && !trial.dataset.boundV2) {
      trial.dataset.boundV2 = "true";
      trial.addEventListener("click", function (e) {
        e.preventDefault();
        finishSplashScreen(220);
        setTimeout(function () {
          if (typeof window.scrollToGuestTrial === "function") window.scrollToGuestTrial();
        }, 280);
      });
    }

    runSplashAdTimeline(splash);
    if (typeof window.bindGuestTrialUi === "function") window.bindGuestTrialUi();
  }

  // Index.html keeps a local initSplashScreen; expose V2 entry for that call site.
  window.__phInitSplashV2 = initSplashScreen;
  window.finishSplashScreen = finishSplashScreen;
  window.skipSplashScreen = skipSplashScreen;
  window.runSplashAdTimeline = runSplashAdTimeline;
  window.initSplashScreen = initSplashScreen;
})();
