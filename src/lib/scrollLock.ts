// Radix (Dialog / DropdownMenu / Popover) and our own full-screen modals lock
// scrolling through styles and a `data-scroll-locked` attribute on <body>. In
// rare unmount races a lock stays behind after the overlay closes and freezes
// the page. This removes such locks. It runs only when a lock is set or an
// overlay comes or goes, and costs next to nothing while no lock is set.

const OPEN_OVERLAY = [
  '[data-state="open"][role="dialog"]',
  '[data-state="open"][role="alertdialog"]',
  '[data-state="open"][role="menu"]',
  '[data-state="open"][data-radix-menu-content]',
  '[data-state="open"][data-radix-popper-content-wrapper]',
  '[data-state="open"][data-radix-popover-content]',
  '[aria-modal="true"]',
].map((selector) => `${selector}:not(button)`).join(',');

const roots = () => [document.body, document.documentElement];

const isLocked = () => roots().some((el) =>
  el.style.overflow === 'hidden' || el.style.pointerEvents === 'none' || el.hasAttribute('data-scroll-locked'));

function overlayOpen() {
  if (document.querySelector('[data-fullscreen-modal="true"]')) return true;
  return [...document.querySelectorAll(OPEN_OVERLAY)].some((el) => {
    const { width, height } = el.getBoundingClientRect();
    return width > 0 && height > 0;
  });
}

function releaseIfStale() {
  if (!isLocked() || overlayOpen()) return;
  for (const el of roots()) {
    el.style.removeProperty('pointer-events');
    el.style.removeProperty('overflow');
    el.style.removeProperty('margin-right'); // scrollbar compensation
    el.removeAttribute('data-scroll-locked');
  }
}

export function releaseStaleScrollLocks() {
  let timer = 0;
  // Overlays animate out, so look once things have settled.
  const check = () => {
    if (!isLocked()) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(releaseIfStale, 250);
  };
  // Overlays are mounted directly in <body>, so its own children are enough.
  const observer = new MutationObserver(check);
  const attributes = { attributes: true, attributeFilter: ['style', 'data-scroll-locked'] };
  observer.observe(document.body, { ...attributes, childList: true });
  observer.observe(document.documentElement, attributes);
  // A reader who meets a frozen page tries to scroll or tap it.
  for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    window.addEventListener(event, check, { passive: true, capture: true });
  }
}
