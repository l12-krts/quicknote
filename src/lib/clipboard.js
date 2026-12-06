// Putting several formats on the clipboard at once ({ 'text/plain': …,
// 'text/html': … }), so each app that takes the paste picks the one it reads.
//
// A `copy` event fired by execCommand('copy') comes first: it can set any
// type, synchronously, and works in every webview Quicknote runs in
// (WebKitGTK only lets the async Clipboard API write plain text, or nothing).
// The Clipboard API is the fallback.

// execCommand('copy') only fires the event while something is selected
// (WebKit), so a hidden field holds a selection for it; focus goes back to
// where it was.
function copyWithEvent(data) {
  let wrote = false;
  const onCopy = (event) => {
    if (!event.clipboardData) return;
    for (const [type, value] of Object.entries(data)) event.clipboardData.setData(type, value);
    event.preventDefault();
    event.stopImmediatePropagation();
    wrote = true;
  };
  const active = document.activeElement;
  const holder = document.createElement('textarea');
  holder.value = data['text/plain'] || ' ';
  holder.readOnly = true;
  holder.setAttribute('aria-hidden', 'true');
  holder.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;';
  document.body.append(holder);
  holder.select();
  document.addEventListener('copy', onCopy, true);
  try {
    document.execCommand('copy');
  } catch {
    // Not allowed here: the Clipboard API may be.
  } finally {
    document.removeEventListener('copy', onCopy, true);
    holder.remove();
    if (active instanceof HTMLElement && active !== document.body) active.focus({ preventScroll: true });
  }
  return wrote;
}

async function copyWithApi(data) {
  const clipboard = navigator.clipboard;
  if (clipboard?.write && typeof ClipboardItem !== 'undefined') {
    try {
      const items = Object.fromEntries(Object.entries(data).map(([type, value]) => [type, new Blob([value], { type })]));
      await clipboard.write([new ClipboardItem(items)]);
      return true;
    } catch {
      // Some types refused: plain text below at least.
    }
  }
  if (clipboard?.writeText && data['text/plain'] != null) {
    try {
      await clipboard.writeText(data['text/plain']);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

// Whether the clipboard took it. Call from the click (or key press) that
// asked for it: both ways need that user activation.
export async function writeClipboard(data) {
  return copyWithEvent(data) || copyWithApi(data);
}
