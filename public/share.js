import { icon } from './icons.js';
import { copyText } from './match-links.js';

export function createShare(menu, getInfo, notify) {
  const anchor = () => document.querySelector('[data-action="share"]');
  const savedLabels = { 'copy-match': 'Copy match link', 'copy-score': 'Copy live score' };
  const savedIcons = { 'copy-match': 'link', 'copy-score': 'copy' };
  function position() {
    if (menu.hidden || !anchor()) return;
    const rect = anchor().getBoundingClientRect();
    const edge = 12;
    const left = Math.max(edge, Math.min(innerWidth - menu.offsetWidth - edge, rect.right - menu.offsetWidth));
    const below = rect.bottom + 8;
    const top = below + menu.offsetHeight > innerHeight - edge ? Math.max(edge, rect.top - menu.offsetHeight - 8) : below;
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
  }
  function close(restore = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    anchor()?.setAttribute('aria-expanded', 'false');
    if (restore) anchor()?.focus();
  }
  async function system() {
    const info = getInfo();
    if (!info) return;
    try { await navigator.share({ title: info.title, text: info.text, url: info.url }); }
    catch (error) { if (error.name !== 'AbortError') notify('Sharing is unavailable in this browser.'); }
  }
  function open() {
    const info = getInfo();
    if (!info) return;
    if (!menu.hidden) return close(true);
    if (navigator.share && matchMedia('(pointer: coarse)').matches) return system();
    menu.innerHTML = '<button data-share="copy-match">' + icon('link') + '<span>Copy match link</span></button>' +
      '<button data-share="copy-score">' + icon('copy') + '<span>Copy live score</span></button>' +
      '<a target="_blank" rel="noopener noreferrer" href="https://wa.me/?text=' + encodeURIComponent(info.snapshot) +
      '">' + icon('external') + 'WhatsApp</a><a target="_blank" rel="noopener noreferrer" href="https://twitter.com/intent/tweet?text=' +
      encodeURIComponent(info.text) + '&amp;url=' + encodeURIComponent(info.url) + '">' + icon('external') + 'X (Twitter)</a>' +
      (navigator.share ? '<button data-share="system">' + icon('share') + 'More options…</button>' : '');
    menu.hidden = false;
    anchor()?.setAttribute('aria-expanded', 'true');
    position();
    menu.querySelector('button')?.focus({ preventScroll: true });
  }
  menu.addEventListener('click', async event => {
    const button = event.target.closest('[data-share]');
    const action = button?.dataset.share;
    if (action === 'system') return system();
    if (!savedLabels[action]) return;
    const info = getInfo();
    if (!info) return;
    try { await copyText(action === 'copy-score' ? info.snapshot : info.url); }
    catch { notify('Clipboard access is unavailable.'); return; }
    button.innerHTML = icon('check') + '<span>Copied</span>';
    notify('Copied');
    setTimeout(() => { button.innerHTML = icon(savedIcons[action]) + '<span>' + savedLabels[action] + '</span>'; }, 2000);
  });
  document.addEventListener('click', event => {
    if (!event.target.closest('#match-share,[data-action="share"]')) close();
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') close(true); });
  window.addEventListener('resize', position);
  window.addEventListener('scroll', position, { passive: true });
  return { open, position, get expanded() { return !menu.hidden; } };
}
