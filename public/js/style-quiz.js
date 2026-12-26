(function () {
  var state = { mode: 'techpick', commit: '', shape: '', length: '', type: '', tone: '', design: '', scope: '', colors: [] };
  var STEP = 'q1';
  var TIER = {};
  var LUXE_WHEN = {};
  try {
    var tierEl = document.getElementById('sq-tier-data');
    if (tierEl) TIER = JSON.parse(tierEl.textContent);
    var ruleEl = document.getElementById('sq-tier-rule');
    if (ruleEl) LUXE_WHEN = JSON.parse(ruleEl.textContent);
  } catch (e) { TIER = {}; LUXE_WHEN = {}; }
  // The tier from the answers, by the rule the server orders with (tierFor in
  // src/lib/style-quiz-orders.ts): bold design is Luxe, the rest Classic.
  function currentTier() {
    return TIER[state.type === LUXE_WHEN.type && state.design === LUXE_WHEN.design ? 'luxe' : 'classic'];
  }

  function setHidden(n, v) { var el = document.querySelector('[data-sq-' + n + ']'); if (el) el.value = v; }
  function setAns(n, v) { var el = document.querySelector('[data-sq-ans-' + n + ']'); if (el) el.value = v; }

  function paneFor(s) { return document.querySelector('[data-sq-pane="' + s + '"]'); }
  function nextOf(s) {
    if (s === 'q1') return 'q2';
    if (s === 'q2') return 'sizes';
    if (s === 'sizes') return 'q3';
    if (s === 'q3') return state.type === 'solid' ? 'q4a' : 'q4b';
    if (s === 'q4a') return 'q6';
    if (s === 'q4b') return 'q5';
    if (s === 'q5') return 'q6';
    if (s === 'q6') return 'profile';
    if (s === 'profile') return 'cart';
    if (s === 'cart') return 'checkout';
    return s;
  }
  function prevOf(s) {
    if (s === 'q1') return 'q1';
    if (s === 'q2') return 'q1';
    if (s === 'sizes') return 'q2';
    if (s === 'q3') return 'sizes';
    if (s === 'q4a') return 'q3';
    if (s === 'q4b') return 'q3';
    if (s === 'q5') return 'q4b';
    if (s === 'q6') return state.type === 'solid' ? 'q4a' : 'q5';
    if (s === 'profile') return 'q6';
    if (s === 'cart') return 'profile';
    if (s === 'checkout') return 'cart';
    return s;
  }
  // Every pane in order; the progress bar is the current pane's place in this list.
  var STEPS = ['q1','q2','sizes','q3','q4a','q4b','q5','q6','profile','cart','checkout'];
  function updateProgress() {
    var fill = document.querySelector('[data-sq-fill]');
    var t = STEPS.length;
    var i = Math.max(0, STEPS.indexOf(STEP));
    fill.style.width = Math.round(i / t * 100) + '%';
  }
  function show(s) {
    STEP = s;
    document.querySelectorAll('[data-sq-pane]').forEach(function (p) {
      var on = p.dataset.sqPane === s;
      p.hidden = !on;
      p.classList.toggle('on', on);
    });
    updateProgress();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (s === 'profile') renderProfile();
    if (s === 'cart') renderCart();
  }
  function canNext() {
    if (STEP === 'q1') return !!state.shape;
    if (STEP === 'q2') return !!state.length;
    if (STEP === 'q3') return !!state.type;
    if (STEP === 'q4a') return !!state.tone;
    if (STEP === 'q4b') return !!state.design;
    if (STEP === 'q5') return !!state.scope;
    if (STEP === 'q6') return state.colors.length > 0;
    if (STEP === 'profile') return !!state.commit;
    return true;
  }
  function refreshNext() {
    var pane = paneFor(STEP);
    if (!pane) return;
    var btn = pane.querySelector('[data-sq-go="next"]');
    if (btn) btn.disabled = !canNext();
  }

  // Commit picker (handles profile pane)
  document.querySelectorAll('[data-sq-commit-pick]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.commit = b.dataset.sqCommitPick;
      setHidden('commit', state.commit);
      var pane = b.closest('[data-sq-pane]');
      pane.querySelectorAll('[data-sq-commit-pick]').forEach(function (c) { c.classList.remove('on'); });
      b.classList.add('on');
      refreshNext();
    });
  });

  // Quiz pills (single-select)
  document.querySelectorAll('[data-sq-q]').forEach(function (b) {
    b.addEventListener('click', function () {
      var key = b.dataset.sqQ;
      var val = b.dataset.sqVal;
      state[key] = val;
      setAns(key, val);
      var pane = b.closest('[data-sq-pane]');
      pane.querySelectorAll('[data-sq-q="' + key + '"]').forEach(function (c) { c.classList.remove('on'); var r = c.querySelector('.sq-radio'); if (r) r.classList.remove('on'); });
      b.classList.add('on');
      var r = b.querySelector('.sq-radio'); if (r) r.classList.add('on');
      refreshNext();
    });
  });

  // Color multi-select
  document.querySelectorAll('[data-sq-color]').forEach(function (b) {
    b.addEventListener('click', function () {
      var id = b.dataset.sqColor;
      var i = state.colors.indexOf(id);
      if (i >= 0) { state.colors.splice(i, 1); b.classList.remove('on'); }
      else { state.colors.push(id); b.classList.add('on'); }
      setAns('colors', state.colors.join(','));
      refreshNext();
    });
  });

  // Shipping
  document.querySelectorAll('[data-sq-ship]').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('[data-sq-ship]').forEach(function (c) { c.classList.remove('on'); var r = c.querySelector('.sq-radio'); if (r) r.classList.remove('on'); });
      b.classList.add('on'); var r = b.querySelector('.sq-radio'); if (r) r.classList.add('on');
      setHidden('shipping', b.dataset.sqShip);
      renderCart();
    });
  });

  // Nav
  document.querySelectorAll('[data-sq-go]').forEach(function (b) {
    b.addEventListener('click', function () {
      var dir = b.dataset.sqGo;
      if (dir === 'next' && canNext()) {
        var next = nextOf(STEP);
        show(next);
      } else if (dir === 'back') {
        var prev = prevOf(STEP);
        show(prev);
      }
    });
  });

  function profileName() {
    if (state.type === 'solid' && state.tone === 'bright') return 'Bold Solids';
    if (state.type === 'solid' && state.tone === 'neutral') return 'Soft Solids';
    if (state.type === 'design' && state.design === 'simple' && state.scope === 'all') return 'Simply Designed';
    if (state.type === 'design' && state.design === 'simple' && state.scope === 'accent') return 'Subtle Accents';
    if (state.type === 'design' && state.design === 'bold' && state.scope === 'all') return 'Full Expression';
    if (state.type === 'design' && state.design === 'bold' && state.scope === 'accent') return 'Statement Accents';
    return 'Your Style';
  }
  function renderProfile() {
    var nameEl = document.querySelector('[data-sq-profile-name]');
    var tagsEl = document.querySelector('[data-sq-profile-tags]');
    var swEl = document.querySelector('[data-sq-profile-swatches]');
    var textEl = document.querySelector('[data-sq-profile-text]');
    if (nameEl) nameEl.textContent = profileName();
    var tier = currentTier();
    var tierEl = document.querySelector('[data-sq-tier-label]');
    if (tierEl) tierEl.textContent = tier.label;
    ['p3', 'p6'].forEach(function (k) {
      var per = document.querySelector('[data-sq-per="' + k + '"]');
      var tot = document.querySelector('[data-sq-total="' + k + '"]');
      if (per) per.textContent = tier[k].perSet;
      if (tot) tot.textContent = tier[k].total;
    });
    var tags = [];
    tags.push('Shape · ' + state.shape);
    tags.push('Length · ' + state.length);
    if (state.type === 'solid') tags.push(state.tone === 'bright' ? 'Bright + bold' : 'Soft + neutral');
    else tags.push(state.design === 'simple' ? 'Simple + classy' : 'Bold + expressive');
    if (state.type === 'design') tags.push(state.scope === 'all' ? 'All nails' : 'Accent nails');
    if (tagsEl) tagsEl.innerHTML = tags.map(function (t) { return '<span class="sq-tag">' + t + '</span>'; }).join('');
    var swMap = {
      neutrals: ['#F1E4D2','#D7B998','#B89070'], pinks: ['#F8D2DA','#E59AA9','#C45260'],
      earth: ['#B89C70','#8C7A56','#6B6A3F'], pastels: ['#E2D6EE','#CFE7D6','#F4E1CB'],
      moody: ['#3B2C4C','#202B44','#1A1F1A'], bold: ['#F08672','#F2C84B','#3CA9B8']
    };
    var sw = [];
    state.colors.forEach(function (c) { (swMap[c] || []).forEach(function (h) { if (sw.indexOf(h) === -1) sw.push(h); }); });
    sw = sw.slice(0, 6);
    if (swEl) swEl.innerHTML = sw.map(function (h) { return '<span class="sq-swatch" style="background:' + h + ';"></span>'; }).join('');
    if (textEl) {
      var shape = state.shape === 'Not sure' ? 'a shape that flatters your hand' : state.shape.toLowerCase();
      var length = state.length === 'Not sure' ? 'your ideal length' : state.length.toLowerCase();
      var msg = 'Sets tailored to your shape, length, and color preferences.';
      if (state.type === 'solid' && state.tone === 'bright') msg = 'Your nail technician will pair ' + shape + ', ' + length + ' sets with vivid, saturated colors.';
      else if (state.type === 'solid' && state.tone === 'neutral') msg = 'Expect ' + shape + ', ' + length + ' sets in soft, understated colors: quiet, beautiful, easy to wear.';
      else if (state.type === 'design' && state.design === 'simple' && state.scope === 'all') msg = shape.charAt(0).toUpperCase() + shape.slice(1) + ' sets at ' + length + ' length with cohesive details across every nail.';
      else if (state.type === 'design' && state.design === 'simple' && state.scope === 'accent') msg = shape.charAt(0).toUpperCase() + shape.slice(1) + ' sets at ' + length + ' length, mostly solid, with a handful of accent nails carrying delicate detail.';
      else if (state.type === 'design' && state.design === 'bold' && state.scope === 'all') msg = shape.charAt(0).toUpperCase() + shape.slice(1) + ' sets at ' + length + ' length, fully decorated, with nail art across every finger.';
      else if (state.type === 'design' && state.design === 'bold' && state.scope === 'accent') msg = shape.charAt(0).toUpperCase() + shape.slice(1) + ' sets at ' + length + ' length with a few statement nails.';
      textEl.textContent = msg;
    }
  }
  function renderCart() {
    var nameEl = document.querySelector('[data-sq-cart-name]');
    var specsEl = document.querySelector('[data-sq-cart-specs]');
    var priceEl = document.querySelector('[data-sq-cart-price]');
    var subEl = document.querySelector('[data-sq-sum-sub]');
    var shipEl = document.querySelector('[data-sq-sum-ship]');
    var totalEl = document.querySelector('[data-sq-sum-total]');
    var period = state.commit === '3' ? '3 months' : '6 months';
    var tier = currentTier();
    var p = tier[state.commit === '6' ? 'p6' : 'p3'];
    var ship = document.querySelector('input[name="shipping"]').value === 'rush' ? 14.99 : 5.99;
    if (nameEl) nameEl.textContent = "Nail Tech's Pick: " + tier.name + ' (' + period + ')';
    if (specsEl) specsEl.textContent = state.shape + ' · ' + state.length + ' · ' + profileName() + ' · ' + state.colors.length + ' color preference' + (state.colors.length === 1 ? '' : 's');
    if (priceEl) priceEl.innerHTML = '$' + p.perSet + '<span>/set</span>';
    if (subEl) subEl.textContent = '$' + p.total.toFixed(2);
    if (shipEl) shipEl.textContent = '$' + ship.toFixed(2);
    if (totalEl) totalEl.textContent = '$' + (p.total + ship).toFixed(2);
  }

  // Place Order: sent with fetch, so the server answers {url} (Square's payment page)
  // or {error}, shown on the checkout step with every answer kept.
  var form = document.querySelector('[data-sq-form]');
  if (form) form.addEventListener('submit', function (e) {
    e.preventDefault();
    var errEl = document.querySelector('[data-sq-error]');
    var btn = document.querySelector('[data-sq-submit]');
    function showError(msg) {
      if (errEl) { errEl.textContent = msg; errEl.hidden = false; }
      if (btn) btn.disabled = false;
    }
    // The State box takes a code or a full name, by the server's own lookup (#us-states, from
    // src/lib/us-states.ts, same key rule as stateKey there); the code goes in the box before sending.
    var stateEl = document.querySelector('[data-sq-state]');
    var lookupEl = document.getElementById('us-states');
    var lookup = lookupEl ? JSON.parse(lookupEl.textContent) : {};
    var key = String(stateEl.value || '').trim().replace(/\s+/g, ' ').toUpperCase();
    if (!Object.prototype.hasOwnProperty.call(lookup, key)) { showError(stateEl.dataset.sqStateError); return; }
    stateEl.value = lookup[key];
    if (errEl) errEl.hidden = true;
    if (btn) btn.disabled = true;
    return fetch('/style-quiz/submit', { method: 'POST', body: new FormData(form), headers: { accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d && d.url) { window.location.href = d.url; return; }
        // requireAuth's 401 when the session ended: sign in on a new tab, so this page keeps every answer.
        if (d && d.error === 'auth_required') {
          showError('');
          if (errEl) errEl.innerHTML = 'Please <a href="/login?return_to=%2Fstyle-quiz" target="_blank" rel="noopener">sign in</a> to send your order.';
          return;
        }
        showError((d && d.error) || 'We could not open the payment page. Nothing has been charged. Please try again.');
      })
      .catch(function () { showError('We could not reach the payment page. Nothing has been charged. Please try again.'); });
  });
  show('q1');
})();
