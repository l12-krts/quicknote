// iOS only brings the keyboard up for a field focused during the tap itself.
// When the field comes later (a new note's title), a stand-in takes the focus
// now and the keyboard stays when the real field takes it over.
export function holdKeyboard() {
  const field = document.createElement('input');
  field.setAttribute('aria-hidden', 'true');
  field.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px;pointer-events:none;';
  document.body.append(field);
  field.focus({ preventScroll: true });
  field.addEventListener('blur', () => field.remove(), { once: true });
  setTimeout(() => field.remove(), 4000);
}
