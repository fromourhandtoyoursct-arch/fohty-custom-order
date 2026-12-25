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

  // Nail sizes: "I know my sizes" shows the size box in place of the 24-nails line; the
  // "different hands" checkbox shows the right hand's row and the two hand labels.
  var sizeBox = document.querySelector('[data-sz-box]');
  var allLine = document.querySelector('[data-sz-all]');
  var rightRow = document.querySelector('[data-sz-right]');
  var leftLabel = document.querySelector('[data-sz-hand]');
  var differ = document.querySelector('[data-sz-differ]');
  document.querySelectorAll('[data-sz-mode]').forEach(function (input) {
    input.addEventListener('change', function () {
      if (!input.checked) return;
      var known = input.value === 'known';
      if (sizeBox) sizeBox.hidden = !known;
      if (allLine) allLine.hidden = known;
    });
  });
  if (differ) differ.addEventListener('change', function () {
    if (rightRow) rightRow.hidden = !differ.checked;
    if (leftLabel) leftLabel.hidden = !differ.checked;
  });

  // File upload. With [data-co-upload] (the ORDER_PHOTOS bucket is bound) the chosen
  // files are kept in the named input so the images are sent; otherwise names only.
  var fileInput = document.querySelector('[data-co-files]');
  var drop = document.querySelector('[data-co-drop]');
  var tags = document.querySelector('[data-co-photo-tags]');
  var hidden = document.querySelector('[data-co-photo-names]');
  var skipped = document.querySelector('[data-co-photo-skipped]');
  var upload = fileInput && fileInput.hasAttribute('data-co-upload') ? fileInput : null;
  var accept = upload ? upload.accept.split(',') : [];
  var maxPhotos = upload ? parseInt(upload.dataset.coMax, 10) : Infinity;
  var maxBytes = upload ? parseInt(upload.dataset.coMaxBytes, 10) : Infinity;
  var maxTotal = upload ? parseInt(upload.dataset.coMaxTotal, 10) : Infinity;
  var photoList = [];
  var pending = 0;
  function totalBytes() {
    return photoList.reduce(function (sum, f) { return sum + f.size; }, 0);
  }
  // A HEIC becomes a JPEG where this browser can draw it (Safari, so iPhones), since only
  // Safari can show a HEIC on the orders page; elsewhere it is sent as it is.
  function toJpeg(f) {
    var heic = /^image\/hei[cf]$/.test(f.type) || (!f.type && /\.hei[cf]$/i.test(f.name));
    if (!upload || !heic || typeof createImageBitmap !== 'function') return Promise.resolve(f);
    return createImageBitmap(f).then(function (bmp) {
      var canvas = document.createElement('canvas');
      canvas.width = bmp.width;
      canvas.height = bmp.height;
      canvas.getContext('2d').drawImage(bmp, 0, 0);
      return new Promise(function (resolve) {
        canvas.toBlob(function (blob) {
          resolve(blob ? new File([blob], f.name.replace(/\.hei[cf]$/i, '') + '.jpg', { type: 'image/jpeg' }) : f);
        }, 'image/jpeg', 0.9);
      });
    }).catch(function () { return f; });
  }
  // The server's own check (src/lib/order-photos.ts photoType): the MIME type, or the extension when there is none.
  function allowed(f) {
    if (!upload) return true;
    var ok = f.type ? accept.indexOf(f.type) >= 0 : accept.indexOf('.' + (f.name.split('.').pop() || '').toLowerCase()) >= 0;
    return ok && f.size > 0 && f.size <= maxBytes;
  }
  function syncUpload() {
    if (!upload) return;
    try {
      var dt = new DataTransfer();
      photoList.forEach(function (f) { dt.items.add(f); });
      upload.files = dt.files;
    } catch (e) { /* no DataTransfer: the input keeps its last pick */ }
  }
  function renderPhotos() {
    syncUpload();
    if (!tags) return;
    tags.innerHTML = photoList.map(function (f, i) {
      var safe = f.name.replace(/[&<>"]/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
      });
      return '<span class="co-photo-tag">' + safe + '<button type="button" class="co-photo-rm" data-co-rm="' + i + '" aria-label="Remove">×</button></span>';
    }).join('');
    if (hidden) hidden.value = photoList.map(function (f) { return f.name; }).join('|');
  }
  // Submit waits while a pick is converted, so the form never goes without it.
  function addFiles(files) {
    pending++;
    if (submitBtn) submitBtn.disabled = true;
    return Promise.all(Array.from(files || []).map(toJpeg)).then(function (ready) {
      var left = false;
      ready.forEach(function (f) {
        if (allowed(f) && photoList.length < maxPhotos && totalBytes() + f.size <= maxTotal) photoList.push(f);
        else left = true;
      });
      if (skipped) skipped.hidden = !left;
      renderPhotos();
    }).then(function () {
      pending--;
      if (submitBtn && pending === 0) submitBtn.disabled = false;
    });
  }
  if (fileInput) fileInput.addEventListener('change', function (e) { return addFiles(e.target.files); });
  if (drop) {
    drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('on'); });
    drop.addEventListener('dragleave', function () { drop.classList.remove('on'); });
    drop.addEventListener('drop', function (e) {
      e.preventDefault();
      drop.classList.remove('on');
      return addFiles(e.dataTransfer && e.dataTransfer.files);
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
