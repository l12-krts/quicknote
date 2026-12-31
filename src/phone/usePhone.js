// Whether the page is on a phone (or as narrow as one), and how much of the
// screen the keyboard leaves it.
import { useEffect, useLayoutEffect, useState } from 'react';
import { isTauri } from '../lib/backend.js';

// Also a phone on its side: low, and used by touch.
const PHONE = '(max-width: 720px), (max-height: 500px) and (pointer: coarse)';

export function usePhone() {
  const [query] = useState(() => (isTauri ? null : window.matchMedia(PHONE)));
  const [phone, setPhone] = useState(Boolean(query?.matches));
  useEffect(() => {
    const onChange = () => setPhone(query.matches);
    query?.addEventListener('change', onChange);
    return () => query?.removeEventListener('change', onChange);
  }, [query]);
  // The page's styles, also for what is outside of the workspace.
  useLayoutEffect(() => {
    if (phone) document.documentElement.dataset.phone = '';
    else delete document.documentElement.dataset.phone;
  }, [phone]);
  return phone;
}

// iOS puts the keyboard over the page and scrolls it: the app is kept in the
// part that can be seen (--seen-top, --seen-height), so what sits at its
// bottom is right above the keyboard. Elsewhere the page itself gets smaller,
// and this only repeats its size. [data-keyboard] says that it's up.
export function useSeenArea() {
  useLayoutEffect(() => {
    const seen = window.visualViewport;
    if (!seen) return undefined;
    const { style, dataset } = document.documentElement;
    let full = { width: 0, height: 0 }; // the most there was, this way up
    const place = () => {
      // Pinched to zoom: that's the user looking closer, not a keyboard.
      if (seen.scale > 1.01) return;
      style.setProperty('--seen-top', `${seen.offsetTop}px`);
      style.setProperty('--seen-height', `${seen.height}px`);
      full = { width: seen.width, height: seen.width === full.width ? Math.max(full.height, seen.height) : seen.height };
      if (seen.height < full.height * 0.78) dataset.keyboard = '';
      else delete dataset.keyboard;
    };
    place();
    seen.addEventListener('resize', place);
    seen.addEventListener('scroll', place);
    return () => {
      seen.removeEventListener('resize', place);
      seen.removeEventListener('scroll', place);
      style.removeProperty('--seen-top');
      style.removeProperty('--seen-height');
      delete dataset.keyboard;
    };
  }, []);
}
