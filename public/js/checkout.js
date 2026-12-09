(function () {
  'use strict';

  var panes = document.querySelectorAll('[data-step-pane]');
  var labels = document.querySelectorAll('[data-step-label]');
  if (!panes.length) return;

  var shipInput = document.querySelector('[data-ship-method-input]');
  var shipCards = document.querySelectorAll('[data-ship-choose]');
  var sideSubtotalEl = document.querySelector('[data-side-subtotal]');
  var sideShippingEl = document.querySelector('[data-side-shipping]');
  var sideTotalEl = document.querySelector('[data-side-total]');
  var payBtn = document.querySelector('[data-pay-btn]');

  // Prices come from the cards' data-ship-cents, which the server renders from
  // SHIPPING_*_CENTS in src/lib/checkout.ts: no copy of them here.
  var SHIPPING = {};
  shipCards.forEach(function (card) {
    var cents = parseInt(card.dataset.shipCents, 10);
    if (cents >= 0) SHIPPING[card.dataset.shipChoose] = cents;
  });
  var subtotalCents = sideSubtotalEl ? parseInt(sideSubtotalEl.dataset.sideSubtotal, 10) || 0 : 0;
  var currentShip = 'standard';

  function fmt(cents) {
    var dollars = (cents / 100);
    return '$' + dollars.toFixed(2);
  }
  function updateTotals() {
    var shipCents = currentShip in SHIPPING ? SHIPPING[currentShip] : SHIPPING.standard;
    // No price on the cards: keep the server-rendered totals rather than show $NaN.
    if (shipCents === undefined) return;
    if (sideShippingEl) sideShippingEl.textContent = fmt(shipCents);
    if (sideTotalEl) sideTotalEl.textContent = fmt(subtotalCents + shipCents);
    if (payBtn) {
      payBtn.textContent = 'Pay ' + fmt(subtotalCents + shipCents) + ' on Square →';
    }
  }
  function chooseShip(method) {
    currentShip = method === 'rush' ? 'rush' : 'standard';
    if (shipInput) shipInput.value = currentShip;
    shipCards.forEach(function (card) {
      var on = card.dataset.shipChoose === currentShip;
      card.classList.toggle('on', on);
      card.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    updateTotals();
  }
  shipCards.forEach(function (card) {
    card.addEventListener('click', function () { chooseShip(card.dataset.shipChoose); });
    card.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); chooseShip(card.dataset.shipChoose); }
    });
  });
  if (shipCards.length) chooseShip('standard');

  function show(step) {
    var s = String(step);
    panes.forEach(function (p) {
      var on = p.dataset.stepPane === s;
      p.hidden = !on;
      p.classList.toggle('on', on);
    });
    labels.forEach(function (l) {
      var n = parseInt(l.dataset.stepLabel, 10);
      var cur = parseInt(s, 10);
      l.classList.toggle('on', n === cur);
      l.classList.toggle('done', n < cur);
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  document.querySelectorAll('[data-step-next]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var form = btn.closest('form');
      if (!form) return;
      var pane = btn.closest('[data-step-pane]');
      var invalid = false;
      pane.querySelectorAll('input[required]').forEach(function (el) {
        if (!el.reportValidity()) invalid = true;
      });
      if (invalid) return;
      show(btn.dataset.stepNext);
    });
  });
  document.querySelectorAll('[data-step-prev]').forEach(function (btn) {
    btn.addEventListener('click', function () { show(btn.dataset.stepPrev); });
  });

  // If the server sent us back with ?error=..., open the relevant step and highlight the field.
  var errBanner = document.querySelector('[data-co-error-banner]');
  if (errBanner) {
    var initialStep = errBanner.dataset.initialStep || '1';
    show(initialStep);
    var field = errBanner.dataset.errorField;
    if (field) {
      var input = document.querySelector('input[name="' + field + '"]');
      if (input) {
        input.classList.add('co-err');
        try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); }
        input.addEventListener('input', function once() {
          input.classList.remove('co-err');
          input.removeEventListener('input', once);
        });
      }
    }
  }
})();
