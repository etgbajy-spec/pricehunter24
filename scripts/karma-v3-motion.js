(function () {
  var form = document.querySelector("#linkform");
  var status = document.querySelector("#status");
  var urlInput = document.querySelector("#hero-guest-url") || document.querySelector("#url");
  if (form) {
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (typeof window.goToGuestTrial === "function") {
        window.goToGuestTrial(urlInput ? urlInput.value : "");
        return;
      }
      if (!status) return;
      try {
        var u = new URL((urlInput && urlInput.value) || "");
        if (!["http:", "https:"].includes(u.protocol)) throw new Error();
        status.textContent = "링크 형식이 확인되었습니다.";
      } catch (err) {
        status.textContent = "올바른 상품 링크를 입력해 주세요.";
      }
    });
  }
})();

(function () {
  var reduced = matchMedia("(prefers-reduced-motion: reduce)");
  var gallery = document.querySelector(".gallery");
  var toggle = document.querySelector(".motion-toggle");
  var progress = document.querySelector(".page-progress");
  if (!gallery || !progress) return;

  var paused = false;
  var frames = new WeakMap();
  var timers = new WeakMap();

  function setMotion() {
    document.documentElement.classList.toggle("motion-ready", !reduced.matches);
  }
  setMotion();
  if (reduced.addEventListener) {
    reduced.addEventListener("change", function () {
      setMotion();
      if (reduced.matches) {
        document.querySelectorAll(".motion-stage").forEach(function (stage) {
          cancelAnimationFrame(frames.get(stage) || 0);
          clearTimeout(timers.get(stage));
          stage.classList.remove("playing");
          var price = stage.querySelector("[data-price]");
          if (price) price.textContent = "259,000원";
        });
      }
    });
  }

  if (toggle) {
    toggle.addEventListener("click", function () {
      paused = !paused;
      gallery.classList.toggle("is-paused", paused);
      toggle.setAttribute("aria-pressed", String(paused));
      toggle.setAttribute(
        "aria-label",
        paused ? "상품 갤러리 움직임 재생" : "상품 갤러리 움직임 일시정지"
      );
      var label = toggle.querySelector("span");
      if (label) label.textContent = paused ? "재생" : "일시정지";
      var path = toggle.querySelector("path");
      if (path) {
        path.setAttribute(
          "d",
          paused ? "M8 5v14l12-7z" : "M8 5h3v14H8zm5 0h3v14h-3z"
        );
      }
    });
  }

  function play(stage) {
    if (reduced.matches) return;
    cancelAnimationFrame(frames.get(stage) || 0);
    clearTimeout(timers.get(stage));
    stage.classList.remove("playing");
    void stage.offsetWidth;
    stage.classList.add("playing");
    var price = stage.querySelector("[data-price]");
    if (price) {
      var start;
      var tick = function (t) {
        if (start === undefined) start = t;
        var f = Math.min((t - start) / 1150, 1);
        var ease = 1 - Math.pow(1 - f, 3);
        var n = Math.round((329000 - 70000 * ease) / 100) * 100;
        price.textContent = n.toLocaleString("ko-KR") + "원";
        if (f < 1) frames.set(stage, requestAnimationFrame(tick));
      };
      price.textContent = "329,000원";
      frames.set(stage, requestAnimationFrame(tick));
    }
    timers.set(
      stage,
      setTimeout(function () {
        stage.classList.remove("playing");
      }, 3100)
    );
  }

  if ("IntersectionObserver" in window) {
    new IntersectionObserver(
      function (entries) {
        gallery.classList.toggle("is-visible", entries[0].isIntersecting);
      },
      { threshold: 0.01 }
    ).observe(gallery);

    // Scroll reaction: play when entering, reset when leaving (no replay buttons)
    var stageObs = new IntersectionObserver(
      function (es) {
        es.forEach(function (e) {
          var el = e.target;
          if (reduced.matches) {
            el.classList.add("entered");
            return;
          }
          if (e.isIntersecting) {
            play(el);
          } else {
            cancelAnimationFrame(frames.get(el) || 0);
            clearTimeout(timers.get(el));
            el.classList.remove("playing");
          }
        });
      },
      { threshold: 0.35, rootMargin: "0px 0px -8% 0px" }
    );
    document.querySelectorAll(".motion-stage").forEach(function (el) {
      stageObs.observe(el);
    });

    var revealObs = new IntersectionObserver(
      function (es) {
        es.forEach(function (e) {
          if (!e.isIntersecting) return;
          e.target.classList.add("entered");
          revealObs.unobserve(e.target);
        });
      },
      { threshold: 0.18 }
    );
    document.querySelectorAll(".motion-reveal").forEach(function (el) {
      revealObs.observe(el);
    });
  } else {
    gallery.classList.add("is-visible");
    document.querySelectorAll(".motion-reveal").forEach(function (el) {
      el.classList.add("entered");
    });
  }

  document.querySelectorAll(".motion-stage").forEach(function (stage) {
    if (matchMedia("(hover:hover) and (pointer:fine)").matches) {
      stage.addEventListener("pointermove", function (e) {
        if (reduced.matches) return;
        var r = stage.getBoundingClientRect();
        var x = (e.clientX - r.left) / r.width - 0.5;
        var y = (e.clientY - r.top) / r.height - 0.5;
        stage.style.setProperty("--ry", x * 7 + "deg");
        stage.style.setProperty("--rx", -y * 7 + "deg");
        stage.style.setProperty("--dx", x * 9 + "px");
        stage.style.setProperty("--dy", y * 9 + "px");
      });
      stage.addEventListener("pointerleave", function () {
        ["--ry", "--rx", "--dx", "--dy"].forEach(function (k) {
          stage.style.removeProperty(k);
        });
      });
    }
  });

  var queued = false;
  function update() {
    var max = document.documentElement.scrollHeight - innerHeight;
    progress.style.transform =
      "scaleX(" + (max > 0 ? Math.min(1, scrollY / max) : 0) + ")";
    queued = false;
  }
  window.addEventListener(
    "scroll",
    function () {
      if (!queued) {
        queued = true;
        requestAnimationFrame(update);
      }
    },
    { passive: true }
  );
  window.addEventListener("resize", update);
  update();
})();
