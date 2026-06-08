(function () {
  'use strict';

  // ---------- Pricing commitment toggle (3 / 6 months) ----------
  var btns = document.querySelectorAll('.subs-toggle-btn');
  var ctaLinks = document.querySelectorAll('[data-subs-cta]');
  var pathLinks = document.querySelectorAll('[data-subs-path]');
  var currentMonths = '3';
  var currentPlan = '';

  function updatePathLinks() {
    var qs = '';
    if (currentPlan) {
      qs = '?plan=' + encodeURIComponent(currentPlan) + '&months=' + encodeURIComponent(currentMonths);
    }
    pathLinks.forEach(function (a) {
      var kind = a.dataset.subsPath;
      var base = kind === 'hands-off' ? '/style-quiz' : '/custom-order';
      a.href = base + qs;
    });
  }

  function setCommit(months) {
    currentMonths = String(months);
    btns.forEach(function (b) {
      var on = b.dataset.commit === currentMonths;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('[data-pricing]').forEach(function (card) {
      card.querySelectorAll('[data-price-' + currentMonths + ']').forEach(function (el) { el.hidden = false; });
      var other = currentMonths === '3' ? '6' : '3';
      card.querySelectorAll('[data-price-' + other + ']').forEach(function (el) { el.hidden = true; });
    });
    updatePathLinks();
  }
  btns.forEach(function (b) {
    b.addEventListener('click', function () { setCommit(b.dataset.commit); });
  });
  if (btns.length) setCommit('3');

  // ---------- Choose Classic / Choose Luxe: select plan + scroll to paths ----------
  ctaLinks.forEach(function (a) {
    a.addEventListener('click', function (e) {
      e.preventDefault();
      currentPlan = a.dataset.plan || '';
      updatePathLinks();
      ctaLinks.forEach(function (other) { other.classList.toggle('on', other === a); });
      var target = document.getElementById('choose-experience');
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  // Shipping selection happens at checkout, not on the subscriptions page —
  // the cards in #shipping are informational only.

  // ---------- Gift cards: click to expand inline form (mutually exclusive) ----------
  var giftCards = document.querySelectorAll('[data-gift-card]');
  giftCards.forEach(function (card) {
    var trigger = card.querySelector('[data-gift-toggle]');
    var form = card.querySelector('[data-gift-form]');
    if (!trigger || !form) return;
    trigger.setAttribute('role', 'button');
    trigger.setAttribute('tabindex', '0');
    trigger.setAttribute('aria-expanded', 'false');
    function open() {
      giftCards.forEach(function (other) {
        if (other === card) return;
        var otherForm = other.querySelector('[data-gift-form]');
        var otherTrigger = other.querySelector('[data-gift-toggle]');
        if (otherForm) otherForm.hidden = true;
        if (otherTrigger) otherTrigger.setAttribute('aria-expanded', 'false');
        other.classList.remove('open');
      });
      form.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      card.classList.add('open');
    }
    function close() {
      form.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      card.classList.remove('open');
    }
    trigger.addEventListener('click', function (e) {
      e.preventDefault();
      if (form.hidden) open(); else close();
    });
    trigger.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (form.hidden) open(); else close(); }
    });
  });
})();
