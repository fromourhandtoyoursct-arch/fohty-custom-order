// The State box reader shared by public/js/checkout.js, public/js/style-quiz.js and
// public/js/custom-order.js: a typed US state code or full name, any case, to its 2-letter code by the
// server's own lookup (#us-states, printed with this script by stateLookupTag in src/views/us-states.ts
// from src/lib/us-states.ts, same key rule as stateKey there); '' for anything else.
var usStateLookup = null;
function usStateCode(typed) {
  if (!usStateLookup) {
    var data = document.getElementById('us-states');
    usStateLookup = data ? JSON.parse(data.textContent) : {};
  }
  var key = String(typed || '').trim().replace(/\s+/g, ' ').toUpperCase();
  return Object.prototype.hasOwnProperty.call(usStateLookup, key) ? usStateLookup[key] : '';
}
