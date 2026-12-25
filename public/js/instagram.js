// "Show more" on the homepage Instagram section (#33, src/views/components/instagram-feed.tsx).
// The button is a plain link to the next page (/instagram?t=..&id=.., after the last tile shown); with this script it reads
// that page's tiles into the grid here, and moves to the page after or goes away when none are left.
// A failed read follows the link instead, so the visitor still gets the posts.
(function () {
  'use strict';
  var link = document.querySelector('[data-ig-more]');
  var grid = document.querySelector('[data-ig-grid]');
  if (!link || !grid) return;
  var busy = false;
  link.addEventListener('click', function (e) {
    e.preventDefault();
    if (busy) return;
    busy = true;
    var href = link.href;
    // Returned so a test can wait on it; a browser ignores it.
    return fetch(href, { headers: { Accept: 'text/html' } })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.text();
      })
      .then(function (text) {
        var doc = new DOMParser().parseFromString(text, 'text/html');
        grid.append.apply(grid, Array.from(doc.querySelectorAll('[data-ig-grid] > .ig-tile')));
        var next = doc.querySelector('[data-ig-more]');
        if (next) link.setAttribute('href', next.getAttribute('href'));
        else link.parentNode.remove();
        busy = false;
      })
      .catch(function () { window.location.href = href; });
  });
})();
