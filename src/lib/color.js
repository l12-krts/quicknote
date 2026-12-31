// Colors for the color picker and the theme editor: hex, hue/saturation/
// value, and how well one reads on another. Pure, so Node can test it.

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

// '#abc', 'abc' or '#aabbcc' (any alpha dropped) → '#aabbcc', or null.
export function cleanHex(value) {
  const match = /^\s*#?([0-9a-f]{3,8})\s*$/i.exec(String(value ?? ''));
  if (!match) return null;
  const digits = match[1].toLowerCase();
  if (digits.length === 3 || digits.length === 4) return `#${[...digits.slice(0, 3)].map((d) => d + d).join('')}`;
  return digits.length === 6 || digits.length === 8 ? `#${digits.slice(0, 6)}` : null;
}

export function hexToRgb(hex) {
  const value = parseInt((cleanHex(hex) || '#000000').slice(1), 16);
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
}

export const rgbToHex = ({ r, g, b }) => `#${[r, g, b].map((n) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0')).join('')}`;

// h in degrees, s and v from 0 to 1.
export function hexToHsv(hex) {
  const { r, g, b } = hexToRgb(hex);
  const max = Math.max(r, g, b);
  const span = max - Math.min(r, g, b);
  let h = 0;
  if (span) {
    if (max === r) h = ((g - b) / span) % 6;
    else if (max === g) h = (b - r) / span + 2;
    else h = (r - g) / span + 4;
  }
  return { h: (h * 60 + 360) % 360, s: max ? span / max : 0, v: max / 255 };
}

export function hsvToHex({ h, s, v }) {
  const channel = (n) => {
    const k = (n + h / 60) % 6;
    return 255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return rgbToHex({ r: channel(5), g: channel(3), b: channel(1) });
}

function luminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  const [x, y, z] = [r, g, b].map((n) => {
    const c = n / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * x + 0.7152 * y + 0.0722 * z;
}

// The WCAG contrast ratio, 1 to 21 (4.5 is comfortable for text).
export function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}
