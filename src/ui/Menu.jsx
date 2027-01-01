// Context menus and dropdowns. A menu opens at a point (right-click) or under
// an element, grows from that spot, and is fully keyboard driven: arrows (and
// j/k with vim keys) move, Enter picks, Esc closes, typing jumps to an item.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Keys from './Keys.jsx';

let openMenuSetter = null;

// On a phone a menu is a sheet at the bottom of the screen (phone.css): it
// has no place to keep to, and closing it doesn't bring the keyboard back.
const isSheet = () => 'phone' in document.documentElement.dataset;

// The last menu closed by pressing outside it. Pressing a dropdown's button
// while its menu is open closes the menu on pointerdown; the click that
// follows must not open it again, so the button works as a toggle.
let lastDismiss = null; // { x, y, target, time }

function reopensDismissed(anchor, options) {
  if (!lastDismiss || Date.now() - lastDismiss.time > 600) return false;
  const { x, y, target } = lastDismiss;
  lastDismiss = null;
  if (options.trigger) return options.trigger.contains(target);
  if (!('width' in anchor)) return false;
  return x >= anchor.left && x <= anchor.right && y >= anchor.top && y <= anchor.bottom;
}

// showMenu({ x, y } | DOMRect, items, { align, keyboard, minWidth, trigger }) — items:
// { label, labelStyle, icon, shortcut, danger, disabled, checked, run } or 'separator'.
export function showMenu(anchor, items, options = {}) {
  if (reopensDismissed(anchor, options)) return;
  openMenuSetter?.({ anchor, items, options, key: Date.now() });
}

export function closeMenu() {
  openMenuSetter?.(null);
}

function MenuSurface({ menu, onClose }) {
  const ref = useRef(null);
  const [position, setPosition] = useState(null);
  const actionable = menu.items.map((item, index) => (item && item !== 'separator' && !item.heading && !item.disabled ? index : -1)).filter((i) => i >= 0);
  const [active, setActive] = useState(menu.options.keyboard ? actionable[0] ?? -1 : -1);
  const restoreFocus = useRef(document.activeElement);

  useLayoutEffect(() => {
    const el = ref.current;
    const { anchor, options } = menu;
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    let x;
    let y;
    let originX = 'left';
    let originY = 'top';
    if ('width' in anchor) {
      x = options.align === 'end' ? anchor.right - width : anchor.left;
      y = anchor.bottom + 4;
      if (y + height > window.innerHeight - 8) {
        y = anchor.top - height - 4;
        originY = 'bottom';
      }
      if (options.align === 'end') originX = 'right';
    } else {
      ({ x, y } = anchor);
      if (x + width > window.innerWidth - 8) {
        x -= width;
        originX = 'right';
      }
      if (y + height > window.innerHeight - 8) {
        y = Math.max(8, y - height);
        originY = 'bottom';
      }
    }
    setPosition({ x: Math.max(8, x), y: Math.max(8, y), origin: `${originX} ${originY}` });
    el.focus({ preventScroll: true });
  }, [menu]);

  useEffect(() => {
    const onPointer = (event) => {
      if (ref.current?.contains(event.target)) return;
      // It closes on the click: closed any sooner, that click would go to
      // what is under it.
      if (event.target.className === 'menu-backdrop') return;
      lastDismiss = { x: event.clientX, y: event.clientY, target: event.target, time: Date.now() };
      onClose();
    };
    const onBlur = () => onClose();
    // The keyboard going away resizes the page too.
    const { innerWidth } = window;
    const onResize = () => (!isSheet() || window.innerWidth !== innerWidth) && onClose();
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onResize);
    };
  }, [onClose]);

  const run = (item) => {
    onClose();
    if (!isSheet() && restoreFocus.current?.isConnected) restoreFocus.current.focus?.({ preventScroll: true });
    item.run?.();
  };

  const onKeyDown = (event) => {
    const step = (dir) => {
      event.preventDefault();
      const at = actionable.indexOf(active);
      const next = at === -1 ? (dir > 0 ? 0 : actionable.length - 1) : (at + dir + actionable.length) % actionable.length;
      setActive(actionable[next]);
    };
    const vim = document.documentElement.dataset.vim === 'on';
    if (event.key === 'ArrowDown' || (vim && event.key === 'j')) step(1);
    else if (event.key === 'ArrowUp' || (vim && event.key === 'k')) step(-1);
    else if (event.key === 'Home') setActive(actionable[0]);
    else if (event.key === 'End') setActive(actionable[actionable.length - 1]);
    else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (active >= 0) run(menu.items[active]);
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      restoreFocus.current?.focus?.({ preventScroll: true });
    } else if (event.key.length === 1) {
      const letter = event.key.toLowerCase();
      const match = actionable.find((i) => menu.items[i].label.toLowerCase().startsWith(letter) && i !== active)
        ?? actionable.find((i) => menu.items[i].label.toLowerCase().startsWith(letter));
      if (match != null) setActive(match);
    }
  };

  return (
    <div
      ref={ref}
      className="menu"
      role="menu"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
      style={{
        ...(position ? { left: position.x, top: position.y, transformOrigin: position.origin } : { left: -9999, top: -9999 }),
        ...(menu.options.minWidth ? { minWidth: menu.options.minWidth } : null)
      }}
    >
      {menu.items.map((item, index) => {
        if (!item) return null;
        if (item === 'separator') return <div key={`sep-${index}`} className="menu-separator" role="separator" />;
        if (item.heading) return <div key={`h-${index}`} className="menu-heading">{item.heading}</div>;
        const Icon = item.icon;
        return (
          <button
            key={`${item.label}-${index}`}
            type="button"
            role={item.checked != null ? 'menuitemradio' : 'menuitem'}
            aria-checked={item.checked != null ? item.checked : undefined}
            className={`menu-item${index === active ? ' is-active' : ''}${item.danger ? ' is-danger' : ''}`}
            disabled={item.disabled}
            onPointerMove={() => !item.disabled && setActive(index)}
            onPointerLeave={() => setActive(-1)}
            onClick={() => run(item)}
          >
            <span className="menu-icon">{Icon ? <Icon /> : item.checked ? <span className="menu-check" /> : null}</span>
            <span className="menu-label" style={item.labelStyle}>{item.label}</span>
            {Icon && item.checked && <span className="menu-check is-trailing" aria-hidden="true" />}
            {item.shortcut && <Keys spec={item.shortcut} small className="menu-shortcut" />}
          </button>
        );
      })}
    </div>
  );
}

export function MenuHost() {
  const [menu, setMenu] = useState(null);
  useEffect(() => {
    openMenuSetter = setMenu;
    return () => {
      openMenuSetter = null;
    };
  }, []);
  if (!menu) return null;
  return createPortal(
    <>
      {isSheet() && <div className="menu-backdrop" onClick={() => setMenu(null)} />}
      <MenuSurface key={menu.key} menu={menu} onClose={() => setMenu(null)} />
    </>,
    document.body
  );
}
