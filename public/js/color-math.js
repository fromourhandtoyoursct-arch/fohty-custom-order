// Color math for the custom order color picker (#43), used by public/js/color-picker.js.
// A color is a wheel position (hue 0 to 360, saturation 0 to 100) and a lightness (0 black,
// 50 the pure color, 100 white), that is HSL, and its `#RRGGBB` code. The wheel draws hue 0 (red)
// at the right going counterclockwise, as `conic-gradient(from 90deg, red, #f0f, ...)` in
// public/global.css does, with saturation 0 at the centre and 100 at the rim. A classic script:
// `coColor` is a page global, loaded before color-picker.js.
var coColor = (function () {
  'use strict';

  function hex2(n) {
    var v = Math.round(n * 255);
    return (v < 16 ? '0' : '') + v.toString(16).toUpperCase();
  }

  /** Hue, saturation and lightness to an uppercase `#RRGGBB` code. */
  function hslToHex(h, s, l) {
    var sat = s / 100;
    var lit = l / 100;
    var c = (1 - Math.abs(2 * lit - 1)) * sat;
    var hp = (((h % 360) + 360) % 360) / 60;
    var x = c * (1 - Math.abs((hp % 2) - 1));
    var rgb = hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
    var m = lit - c / 2;
    return '#' + hex2(rgb[0] + m) + hex2(rgb[1] + m) + hex2(rgb[2] + m);
  }

  /** A `#RRGGBB` code (any case) to { h, s, l }; null for anything else. A grey has hue 0. */
  function hexToHsl(code) {
    var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(code));
    if (!m) return null;
    var r = parseInt(m[1], 16) / 255;
    var g = parseInt(m[2], 16) / 255;
    var b = parseInt(m[3], 16) / 255;
    var max = Math.max(r, g, b);
    var min = Math.min(r, g, b);
    var d = max - min;
    var l = (max + min) / 2;
    var s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
    var h = 0;
    if (d !== 0) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h = (h * 60 + 360) % 360;
    }
    return { h: h, s: s * 100, l: l * 100 };
  }

  /** A point on the wheel (x, y from -1 to 1 from the centre, y up) to { h, s }; a point past the rim is on the rim. */
  function wheelToHs(x, y) {
    var r = Math.min(1, Math.sqrt(x * x + y * y));
    var h = r === 0 ? 0 : (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
    return { h: h, s: r * 100 };
  }

  /** Hue and saturation to the wheel point { x, y } wheelToHs reads. */
  function hsToWheel(h, s) {
    var a = h * Math.PI / 180;
    return { x: s / 100 * Math.cos(a), y: s / 100 * Math.sin(a) };
  }

  /** The wheel drawn at lightness l, so each point shows the color it picks. */
  function wheelBackground(l) {
    var ring = [0, 300, 240, 180, 120, 60, 0].map(function (h) { return hslToHex(h, 100, l); });
    return 'radial-gradient(circle closest-side, ' + hslToHex(0, 0, l) + ', transparent), conic-gradient(from 90deg, ' + ring.join(', ') + ')';
  }

  /** The "Lighter or darker" slider's track for hue h and saturation s: black, the pure color, white. */
  function rangeBackground(h, s) {
    return 'linear-gradient(90deg, #000000, ' + hslToHex(h, s, 50) + ', #FFFFFF)';
  }

  return {
    hslToHex: hslToHex, hexToHsl: hexToHsl, wheelToHs: wheelToHs, hsToWheel: hsToWheel,
    wheelBackground: wheelBackground, rangeBackground: rangeBackground,
  };
})();
