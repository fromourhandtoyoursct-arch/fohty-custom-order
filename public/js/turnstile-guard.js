// Holds back a form whose Turnstile widget has no token yet and shows the form's
// [data-turnstile-error] in place (no reload, no scroll), so what was typed is kept.
// Loaded by turnstileWidget() in src/lib/turnstile.ts; a form's own submit handler
// runs first, and a submit it already stopped is left alone.
(function () {
  'use strict';
  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (e.defaultPrevented || !form || !form.querySelector || !form.querySelector('.cf-turnstile')) return;
    var err = form.querySelector('[data-turnstile-error]');
    var tok = form.querySelector('[name="cf-turnstile-response"]');
    if (tok && tok.value) {
      if (err) err.hidden = true;
      return;
    }
    e.preventDefault();
    if (err) err.hidden = false;
  });
})();
