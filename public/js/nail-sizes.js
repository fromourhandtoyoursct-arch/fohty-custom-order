// Nail size fields (#40), on /custom-order, /style-quiz and the account Settings "My nail sizes" card,
// as sizePills in src/lib/nail-sizes.ts and sizeBox and sizeFields in src/views/nail-sizes.ts render
// them: "I know my sizes" shows the size box in place of the 24-nails line; the "different hands"
// checkbox shows the right hand's row and the two hand labels.
(function () {
  'use strict';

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
})();
