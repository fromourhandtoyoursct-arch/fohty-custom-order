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
    var stateMsg = pane.querySelector('[data-co-state-error]');
    if (stateMsg) stateMsg.hidden = true;
  }

  function validateStep(n) {
    var pane = document.querySelector('[data-co-pane="' + n + '"]');
    if (!pane) return true;
    clearErrors(pane);
    var bad = [];
    var badState = false;
    pane.querySelectorAll('[data-co-required]').forEach(function (el) {
      var v = String(el.value || '').trim();
      // The State box takes a code or a full name (usStateCode, public/js/us-states.js); the code goes in the box on Next.
      if ('coState' in el.dataset) {
        var code = usStateCode(v);
        if (code) { el.value = code; return; }
        el.classList.add('co-err');
        bad.push(el);
        badState = true;
        return;
      }
      var emailOk = el.type !== 'email' || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);
      if (!v || !emailOk) {
        el.classList.add('co-err');
        bad.push(el);
      }
    });
    if (bad.length) {
      // The state's own message (the server's STATE_ERROR) beside its box; the general one for the rest.
      var stateMsg = pane.querySelector('[data-co-state-error]');
      if (stateMsg) stateMsg.hidden = !badState;
      var msg = pane.querySelector('[data-co-error]');
      if (msg) msg.hidden = bad.length === 1 && badState;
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

  // File upload: the chosen files are kept in the named input, so the images are sent
  // and attached to the studio email (#49).
  var upload = document.querySelector('[data-co-files]');
  var drop = document.querySelector('[data-co-drop]');
  var tags = document.querySelector('[data-co-photo-tags]');
  var skipped = document.querySelector('[data-co-photo-skipped]');
  var accept = upload ? upload.accept.split(',') : [];
  var maxPhotos = upload ? parseInt(upload.dataset.coMax, 10) : 0;
  var maxBytes = upload ? parseInt(upload.dataset.coMaxBytes, 10) : 0;
  var maxTotal = upload ? parseInt(upload.dataset.coMaxTotal, 10) : 0;
  var MAX_SIDE = 2000;
  var photoList = [];
  var pending = 0;
  function totalBytes() {
    return photoList.reduce(function (sum, f) { return sum + f.size; }, 0);
  }
  // Each photo this browser can draw becomes a JPEG, right way up, with its longest side
  // at most MAX_SIDE, and is used only when smaller than the file it came from. A HEIC
  // drawn here (Safari, so iPhones) is then a JPEG every browser can show. A photo it
  // cannot read is sent as it is; the limits below count the result.
  function shrink(f) {
    if (!typeOk(f) || typeof createImageBitmap !== 'function') return Promise.resolve(f);
    return createImageBitmap(f, { imageOrientation: 'from-image' }).then(function (bmp) {
      var scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(bmp.width * scale);
      canvas.height = Math.round(bmp.height * scale);
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff'; // a PNG's see-through parts stay white, not black, in the JPEG
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      if (bmp.close) bmp.close();
      return new Promise(function (resolve) {
        canvas.toBlob(function (blob) {
          resolve(blob && blob.size < f.size ? new File([blob], f.name.replace(/\.[^.]*$/, '') + '.jpg', { type: 'image/jpeg' }) : f);
        }, 'image/jpeg', 0.85);
      });
    }).catch(function () { return f; });
  }
  // The server's own check (src/lib/order-photos.ts pickPhotos): the MIME type, or the extension when there is none or only application/octet-stream.
  function typeOk(f) {
    return f.type && f.type !== 'application/octet-stream' ? accept.indexOf(f.type) >= 0 : accept.indexOf('.' + (f.name.split('.').pop() || '').toLowerCase()) >= 0;
  }
  function allowed(f) {
    return typeOk(f) && f.size > 0 && f.size <= maxBytes;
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
  }
  // Submit waits while a pick is converted, so the form never goes without it.
  function addFiles(files) {
    pending++;
    if (submitBtn) submitBtn.disabled = true;
    return Promise.all(Array.from(files || []).map(shrink)).then(function (ready) {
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
  if (upload) upload.addEventListener('change', function (e) { return addFiles(e.target.files); });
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
