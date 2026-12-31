// A piece's own style (lib/interface.js, normalizeStyle) as CSS. Colors are a
// theme color's name, which follows the theme, or a hex value.
const COLOR_VARS = {
  bg: '--bg', surface: '--surface', surface2: '--surface-2', text: '--text', textSoft: '--text-soft', muted: '--muted',
  border: '--border', accent: '--accent', accentSoft: '--accent-soft', danger: '--danger'
};
const FONTS = { ui: 'var(--font-ui)', note: 'var(--font-editor)', mono: 'var(--font-mono)' };
const ALIGN = { start: 'flex-start', center: 'center', end: 'flex-end' };

export const colorCss = (value) => (value && COLOR_VARS[value] ? `var(${COLOR_VARS[value]})` : value || undefined);

export function styleCss(style) {
  if (!style) return {};
  const css = {};
  if (style.background) css.background = colorCss(style.background);
  if (style.color) css.color = colorCss(style.color);
  if (style.borderWidth || style.borderColor) css.border = `${style.borderWidth ?? 1}px solid ${colorCss(style.borderColor || 'border')}`;
  if (style.borderWidth === 0) css.border = '0';
  if (style.radius != null) css.borderRadius = style.radius;
  if (style.padding != null) css.padding = style.padding;
  if (style.gap != null) css.gap = style.gap;
  if (style.size) css.fontSize = style.size;
  if (style.weight) css.fontWeight = style.weight;
  if (style.opacity != null) css.opacity = style.opacity;
  if (style.font) css.fontFamily = FONTS[style.font];
  if (style.shadow) css.boxShadow = style.shadow === 'none' ? 'none' : `var(--shadow-${style.shadow})`;
  if (style.align) {
    css.textAlign = style.align;
    css['--align'] = ALIGN[style.align];
  }
  return css;
}
