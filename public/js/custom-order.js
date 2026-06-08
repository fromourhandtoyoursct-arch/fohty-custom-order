(function () {
  'use strict';

  var STEP = 1;
  var TOTAL = 4;
  var panes = document.querySelectorAll('[data-co-pane]');
  var labels = document.querySelectorAll('[data-co-label]');
  var fill = document.querySelector('[data-co-fill]');
  var nextBtn = document.querySelector('[data-co-next]');
  var submitBtn = document.querySelector('[data-co-submit]');
  var prevBtn = document.querySelector('[data-co-prev]');
  var shopLink = document.querySelector('[data-co-back-shop]');
  var formEl = document.querySelector('[data-co-form]');
  if (!panes.length || !nextBtn) return;

  function show(n) {
    STEP = n;
    panes.forEach(function (p) {
      var on = parseInt(p.dataset.coPane, 10) === n;
      p.hidden = !on;
    });
    labels.forEach(function (l) {
      var i = parseInt(l.dataset.coLabel, 10);
      l.classList.toggle('co-state-on', i === n);
      l.classList.toggle('co-state-done', i < n);
      l.classList.toggle('co-state-off', i > n);
    });
    if (fill) fill.style.width = Math.round(n / TOTAL * 100) + '%';
    if (n === 1) { if (prevBtn) prevBtn.hidden = true; if (shopLink) shopLink.hidden = false; }
    else { if (prevBtn) prevBtn.hidden = false; if (shopLink) shopLink.hidden = true; }
    if (n === TOTAL) { nextBtn.hidden = true; if (submitBtn) submitBtn.hidden = false; }
    else { nextBtn.hidden = false; if (submitBtn) submitBtn.hidden = true; }
  }

  function clearErrors(pane) {
    if (!pane) return;
    pane.querySelectorAll('.co-err').forEach(function (el) { el.classList.remove('co-err'); });
    var msg = pane.querySelector('[data-co-error]');
    if (msg) msg.hidden = true;
  }

  function validateStep(n) {
    var pane = document.querySelector('[data-co-pane="' + n + '"]');
    if (!pane) return true;
    clearErrors(pane);
    var bad = [];
    pane.querySelectorAll('[data-co-required]').forEach(function (el) {
      var v = String(el.value || '').trim();
      var emailOk = el.type !== 'email' || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);
      if (!v || !emailOk) {
        el.classList.add('co-err');
        bad.push(el);
      }
    });
    if (bad.length) {
      var msg = pane.querySelector('[data-co-error]');
      if (msg) msg.hidden = false;
      bad[0].focus({ preventScroll: true });
      return false;
    }
    return true;
  }

  nextBtn.addEventListener('click', function () {
    if (!validateStep(STEP)) return;
    if (STEP < TOTAL) show(STEP + 1);
  });
  if (prevBtn) prevBtn.addEventListener('click', function () {
    if (STEP > 1) show(STEP - 1);
  });
  if (formEl) {
    formEl.addEventListener('submit', function (e) {
      if (!validateStep(1)) { e.preventDefault(); show(1); }
    });
    formEl.addEventListener('input', function (e) {
      var el = e.target;
      if (el && el.classList && el.classList.contains('co-err')) {
        el.classList.remove('co-err');
      }
    });
  }

  // Conditional finger builder
  document.querySelectorAll('[data-uniformity]').forEach(function (input) {
    input.addEventListener('change', function () {
      var shouldShow = input.value === 'No, I want variety' && input.checked;
      var builder = document.querySelector('[data-co-finger]');
      if (builder) builder.hidden = !shouldShow;
    });
  });

  // File upload (client-side: capture names only)
  var fileInput = document.querySelector('[data-co-files]');
  var drop = document.querySelector('[data-co-drop]');
  var tags = document.querySelector('[data-co-photo-tags]');
  var hidden = document.querySelector('[data-co-photo-names]');
  var photoList = [];
  function renderPhotos() {
    if (!tags) return;
    tags.innerHTML = photoList.map(function (name, i) {
      var safe = name.replace(/[&<>"]/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
      });
      return '<span class="co-photo-tag">' + safe + '<button type="button" class="co-photo-rm" data-co-rm="' + i + '" aria-label="Remove">×</button></span>';
    }).join('');
    if (hidden) hidden.value = photoList.join('|');
  }
  function addFiles(files) {
    Array.from(files || []).forEach(function (f) { photoList.push(f.name); });
    renderPhotos();
  }
  if (fileInput) fileInput.addEventListener('change', function (e) { addFiles(e.target.files); });
  if (drop) {
    drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('on'); });
    drop.addEventListener('dragleave', function () { drop.classList.remove('on'); });
    drop.addEventListener('drop', function (e) {
      e.preventDefault();
      drop.classList.remove('on');
      addFiles(e.dataTransfer && e.dataTransfer.files);
    });
  }
  if (tags) {
    tags.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-co-rm]');
      if (!btn) return;
      var i = parseInt(btn.dataset.coRm, 10);
      photoList.splice(i, 1);
      renderPhotos();
    });
  }

  show(1);
})();
