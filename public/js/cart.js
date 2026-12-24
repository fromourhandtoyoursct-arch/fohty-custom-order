(function () {
  'use strict';

  // "This is a gift" on the bag (src/routes/cart.tsx giftForm): the fields are in the page for
  // scripts off; here they are hidden while the box is unticked and shown when it is ticked.
  var box = document.querySelector('[data-cart-gift-box]');
  var fields = document.querySelector('[data-cart-gift-fields]');
  if (!box || !fields) return;
  // style, not the hidden attribute: .gift-inline-form .gift-section sets display: flex.
  function sync() { fields.style.display = box.checked ? '' : 'none'; }
  box.addEventListener('change', sync);
  sync();
})();
