/* 0xksadev.github.io - small progressive-enhancement script.
   No dependencies, no network calls, no tracking. */

(function () {
  "use strict";

  /* Site-wide social links.
     Twitter/X is hidden while empty. To enable it, set e.g.
     twitter: "https://x.com/yourhandle" and redeploy. */
  var SITE_CONFIG = {
    linkedin: "https://www.linkedin.com/in/kevinsahala/",
    twitter: ""
  };

  function applySocialLinks() {
    var links = document.querySelectorAll("[data-social]");
    links.forEach(function (link) {
      var key = link.getAttribute("data-social");
      if (key === "linkedin" && SITE_CONFIG.linkedin) {
        link.href = SITE_CONFIG.linkedin;
      }
      if (key === "twitter") {
        if (SITE_CONFIG.twitter) {
          link.href = SITE_CONFIG.twitter;
          link.hidden = false;
        } else {
          link.hidden = true;
          link.setAttribute("aria-hidden", "true");
          link.tabIndex = -1;
        }
      }
    });
  }

  /* Theme toggle (dark default, remembered per browser). */
  function initTheme() {
    var root = document.documentElement;
    var toggle = document.getElementById("theme-toggle");

    function currentTheme() {
      return root.getAttribute("data-theme") === "light" ? "light" : "dark";
    }

    function persist(theme) {
      try {
        localStorage.setItem("theme", theme);
      } catch (e) {
        /* Storage can be blocked; theme still applies for this page view. */
      }
    }

    if (toggle) {
      toggle.addEventListener("click", function () {
        var next = currentTheme() === "dark" ? "light" : "dark";
        root.setAttribute("data-theme", next);
        persist(next);
        toggle.setAttribute("aria-label", next === "dark" ? "Switch to light theme" : "Switch to dark theme");
      });
    }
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
      link.addEventListener("click", function () {
        setOpen(false);
      });
    });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") setOpen(false);
    });

    document.addEventListener("click", function (event) {
      if (!nav.classList.contains("is-open")) return;
      if (!header.contains(event.target)) setOpen(false);
    });

    window.addEventListener("resize", function () {
      if (window.innerWidth > 820) setOpen(false);
    });
  }

  /* Header border on scroll. */
  function initScrollHeader() {
    var header = document.getElementById("site-header");
    if (!header) return;
    function update() {
      header.classList.toggle("scrolled", window.scrollY > 8);
    }
    update();
    window.addEventListener("scroll", update, { passive: true });
  }

  /* Reveal-on-scroll (content stays visible if JS fails). */
  function initReveal() {
    var items = document.querySelectorAll(".reveal");
    if (!items.length) return;

    var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion || !("IntersectionObserver" in window)) {
      items.forEach(function (el) { el.classList.add("is-visible"); });
      return;
    }

    document.documentElement.classList.add("js");

    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: "0px 0px -40px 0px" }
    );

    items.forEach(function (el) { observer.observe(el); });
  }

  /* Highlight the nav link for the section currently in view. */
  function initScrollSpy() {
    if (!("IntersectionObserver" in window)) return;
    var nav = document.getElementById("primary-nav");
    if (!nav) return;
    var links = Array.prototype.slice.call(nav.querySelectorAll("a[href^='#']"));
    var map = {};
    links.forEach(function (link) {
      var id = link.getAttribute("href").slice(1);
      var section = document.getElementById(id);
      if (section) map[id] = link;
    });
    var sections = Object.keys(map).map(function (id) { return document.getElementById(id); }).filter(Boolean);
    if (!sections.length) return;

    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          links.forEach(function (link) { link.classList.remove("is-active"); });
          var active = map[entry.target.id];
          if (active) active.classList.add("is-active");
        });
      },
      { rootMargin: "-35% 0px -55% 0px", threshold: 0 }
    );
    sections.forEach(function (section) { observer.observe(section); });
  }

  function initYear() {
    var el = document.getElementById("year");
    if (el) el.textContent = String(new Date().getFullYear());
  }

  function init() {
    applySocialLinks();
    initTheme();
    initNav();
    initScrollHeader();
    initReveal();
    initScrollSpy();
    initYear();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
