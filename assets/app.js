/* 0xksadev.github.io — small progressive-enhancement script.
   No dependencies, no network calls, no tracking. */

(function () {
  "use strict";

  /* Theme toggle (dark default, remembered per browser). */
  function initTheme() {
    var root = document.documentElement;
    var toggle = document.getElementById("theme-toggle");
    if (!toggle) return;

    toggle.addEventListener("click", function () {
      var next = root.getAttribute("data-theme") === "light" ? "dark" : "light";
      root.setAttribute("data-theme", next);
      try {
        localStorage.setItem("theme", next);
      } catch (e) {
        /* Storage can be blocked; theme still applies for this page view. */
      }
    });
  }

  /* Mobile navigation. */
  function initNav() {
    var toggle = document.getElementById("nav-toggle");
    var nav = document.getElementById("primary-nav");
    var header = document.getElementById("site-header");
    if (!toggle || !nav) return;

    function setOpen(open) {
      nav.classList.toggle("is-open", open);
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      toggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
    }

    toggle.addEventListener("click", function () {
      setOpen(!nav.classList.contains("is-open"));
    });
    nav.querySelectorAll("a").forEach(function (link) {
      link.addEventListener("click", function () { setOpen(false); });
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") setOpen(false);
    });
    document.addEventListener("click", function (event) {
      if (nav.classList.contains("is-open") && !header.contains(event.target)) setOpen(false);
    });
  }

  /* Write-up search + tag filter. Posts are static HTML; this only hides rows. */
  function initPostFilter() {
    var input = document.getElementById("post-search");
    var posts = Array.prototype.slice.call(document.querySelectorAll("#post-list .post"));
    var buttons = Array.prototype.slice.call(document.querySelectorAll(".tag-btn"));
    var empty = document.getElementById("empty-state");
    var reset = document.getElementById("reset-filter");
    var searchToggle = document.getElementById("search-toggle");
    if (!input || !posts.length) return;

    var activeTag = "all";

    function apply() {
      var query = input.value.trim().toLowerCase();
      var visible = 0;
      posts.forEach(function (post) {
        var tags = (post.getAttribute("data-tags") || "").split(" ");
        var tagOk = activeTag === "all" || tags.indexOf(activeTag) !== -1;
        var textOk = !query || post.textContent.toLowerCase().indexOf(query) !== -1;
        post.hidden = !(tagOk && textOk);
        if (!post.hidden) visible++;
      });
      empty.hidden = visible !== 0;
    }

    function setTag(tag) {
      activeTag = tag;
      buttons.forEach(function (btn) {
        var on = btn.getAttribute("data-tag") === tag;
        btn.classList.toggle("is-active", on);
        btn.setAttribute("aria-pressed", on ? "true" : "false");
      });
      apply();
    }

    buttons.forEach(function (btn) {
      btn.addEventListener("click", function () { setTag(btn.getAttribute("data-tag")); });
    });
    input.addEventListener("input", apply);
    reset.addEventListener("click", function () {
      input.value = "";
      setTag("all");
    });

    function focusSearch() {
      document.getElementById("writeups").scrollIntoView();
      input.focus({ preventScroll: true });
    }
    if (searchToggle) searchToggle.addEventListener("click", focusSearch);
    document.addEventListener("keydown", function (event) {
      var tag = (event.target.tagName || "").toLowerCase();
      if (event.key === "/" && tag !== "input" && tag !== "textarea") {
        event.preventDefault();
        focusSearch();
      }
    });

    setTag("all");
  }

  /* Highlight the nav link for the section currently in view. */
  function initScrollSpy() {
    if (!("IntersectionObserver" in window)) return;
    var links = Array.prototype.slice.call(document.querySelectorAll("#primary-nav a[href^='#']"));
    var map = {};
    links.forEach(function (link) {
      var section = document.getElementById(link.getAttribute("href").slice(1));
      if (section) map[section.id] = link;
    });

    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          links.forEach(function (link) { link.classList.remove("is-active"); });
          map[entry.target.id].classList.add("is-active");
        });
      },
      { rootMargin: "-35% 0px -55% 0px", threshold: 0 }
    );
    Object.keys(map).forEach(function (id) { observer.observe(document.getElementById(id)); });
  }

  function initYear() {
    var el = document.getElementById("year");
    if (el) el.textContent = String(new Date().getFullYear());
  }

  function init() {
    initTheme();
    initNav();
    initPostFilter();
    initScrollSpy();
    initYear();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
