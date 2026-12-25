// The color picker pop-up of /custom-order step 3 (#43), on the markup colorPicker() in
// src/routes/custom-order.tsx renders. Each finger's "Pick a color" button opens it at that finger's
// `color_<key>` value; "Use this color" or "Use on all fingers" writes the code to the field, fills the
// nail and renames the button "Change color". Close, Escape and the backdrop change nothing. The math
// is public/js/color-math.js (`coColor`), loaded first.
(function () {
  'use strict';

  var C = typeof coColor === 'undefined' ? null : coColor;
  var dlg = document.querySelector('[data-cp]');
  var scrim = document.querySelector('[data-cp-scrim]');
  if (!C || !dlg || !scrim) return;
  var fingerName = dlg.querySelector('[data-cp-finger]');
  var wheel = dlg.querySelector('[data-cp-wheel]');
  var marker = dlg.querySelector('[data-cp-marker]');
  var preview = dlg.querySelector('[data-cp-preview]');
  var codeEl = dlg.querySelector('[data-cp-code]');
  var range = dlg.querySelector('[data-cp-range]');
  var openers = document.querySelectorAll('[data-cp-open]');
  /** Where a finger with no color yet starts: the studio's sage, as in the approved mockup. */
  var START = '#7FB08F';
  /** How far one arrow key press moves the marker, as a share of the wheel's radius. */
  var STEP = 0.05;
  var state = C.hexToHsl(START);
  var opener = null;
  var dragging = false;

  function code() { return C.hslToHex(state.h, state.s, state.l); }

  // The wheel, the marker, the slider, the preview and the code all drawn from the one state.
  function render() {
    var c = code();
    var p = C.hsToWheel(state.h, state.s);
    marker.style.left = (50 + p.x * 50) + '%';
    marker.style.top = (50 - p.y * 50) + '%';
    marker.style.background = c;
    wheel.style.background = C.wheelBackground(state.l);
    wheel.setAttribute('aria-valuenow', String(Math.round(state.h)));
    wheel.setAttribute('aria-valuetext', c);
    range.value = String(state.l);
    range.style.background = C.rangeBackground(state.h, state.s);
    preview.style.background = c;
    codeEl.textContent = c;
  }

  function field(key) { return document.querySelector('[name="color_' + key + '"]'); }

  function apply(btn, c) {
    var key = btn.dataset.cpOpen;
    field(key).value = c;
    document.querySelector('[data-cp-nail="' + key + '"]').style.background = c;
    btn.textContent = 'Change color';
  }

  function open(btn) {
    opener = btn;
    state = C.hexToHsl(field(btn.dataset.cpOpen).value) || C.hexToHsl(START);
    fingerName.textContent = btn.dataset.cpName;
    render();
    scrim.hidden = false;
    dlg.hidden = false;
    wheel.focus();
  }

  function close() {
    dlg.hidden = true;
    scrim.hidden = true;
    dragging = false;
    if (opener) opener.focus();
    opener = null;
  }

  openers.forEach(function (btn) {
    btn.hidden = false;
    btn.addEventListener('click', function () { open(btn); });
  });

  function fromPointer(e) {
    var r = wheel.getBoundingClientRect();
    var x = (e.clientX - r.left) / r.width * 2 - 1;
    var y = 1 - (e.clientY - r.top) / r.height * 2;
    var hs = C.wheelToHs(x, y);
    state = { h: hs.h, s: hs.s, l: state.l };
    render();
  }
  // preventDefault and `touch-action: none` on .cp-wheel keep a drag from scrolling the page.
  wheel.addEventListener('pointerdown', function (e) {
    e.preventDefault();
    dragging = true;
    if (wheel.setPointerCapture) wheel.setPointerCapture(e.pointerId);
    wheel.focus();
    fromPointer(e);
  });
  wheel.addEventListener('pointermove', function (e) { if (dragging) fromPointer(e); });
  wheel.addEventListener('pointerup', function () { dragging = false; });
  wheel.addEventListener('pointercancel', function () { dragging = false; });

  var ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
  wheel.addEventListener('keydown', function (e) {
    var d = ARROWS[e.key];
    if (!d) return;
    e.preventDefault();
    var p = C.hsToWheel(state.h, state.s);
    var hs = C.wheelToHs(p.x + d[0] * STEP, p.y + d[1] * STEP);
    // At the centre a grey has no hue; keep the last one so the next press starts from it.
    state = { h: hs.s === 0 ? state.h : hs.h, s: hs.s, l: state.l };
    render();
  });

  range.addEventListener('input', function () {
    state = { h: state.h, s: state.s, l: parseFloat(range.value) };
    render();
  });

  dlg.querySelectorAll('[data-cp-quick]').forEach(function (b) {
    b.addEventListener('click', function () {
      state = C.hexToHsl(b.dataset.cpQuick);
      render();
    });
  });

  dlg.querySelector('[data-cp-use]').addEventListener('click', function () {
    apply(opener, code());
    close();
  });
  dlg.querySelector('[data-cp-all]').addEventListener('click', function () {
    var c = code();
    openers.forEach(function (btn) { apply(btn, c); });
    close();
  });
  dlg.querySelector('[data-cp-close]').addEventListener('click', close);
  scrim.addEventListener('click', close);

  // Escape closes; Tab and Shift+Tab go round the pop-up's own controls, so focus stays in it. On the document,
  // not the pop-up: a click on its note or code text drops focus to the body, where the keys still come.
  document.addEventListener('keydown', function (e) {
    if (dlg.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key !== 'Tab') return;
    var items = dlg.querySelectorAll('button, input, [tabindex="0"]');
    var first = items[0];
    var last = items[items.length - 1];
    var inside = dlg.contains(document.activeElement);
    if (e.shiftKey && (!inside || document.activeElement === first)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (!inside || document.activeElement === last)) { e.preventDefault(); first.focus(); }
  });
})();
