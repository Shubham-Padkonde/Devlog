// Respect native editing, IMEs, browser shortcuts and the active modal.
export function available(e, single = false) {
  if (e.defaultPrevented || e.isComposing || e.repeat || e.altKey ||
      e.target.isContentEditable || e.target.closest?.('input,textarea,select,dialog,[role="textbox"],[role="combobox"]') ||
      document.querySelector('dialog[open], .menu-open')) return false;
  return !single || !(e.ctrlKey || e.metaKey || document.querySelector('[data-shortcuts="off"]'));
}
