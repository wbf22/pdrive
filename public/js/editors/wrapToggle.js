/**
 * The Wrap button shared by the text and notes editors. Each remembers its own
 * choice on this device, because code usually reads best unwrapped and notes wrapped.
 */
export function wrapButton() {
  return '<button class="btn btn-sm wrap-btn" title="Wrap long lines">Wrap</button>';
}

export function initWrapToggle({ wrapper, textarea, key, initial, onChange }) {
  const button = wrapper.querySelector('.wrap-btn');
  let on = initial;
  try {
    const saved = localStorage.getItem(key);
    if (saved) on = saved === 'on';
  } catch {}

  const apply = () => {
    // Stay at about the same place in the file as its height changes.
    const place = textarea.scrollTop / (textarea.scrollHeight || 1);
    wrapper.classList.toggle('no-wrap', !on);
    button.setAttribute('aria-pressed', on);
    textarea.scrollTop = place * textarea.scrollHeight;
    if (on) textarea.scrollLeft = 0;
    onChange?.(on);
  };

  button.addEventListener('click', () => {
    on = !on;
    try { localStorage.setItem(key, on ? 'on' : 'off'); } catch {}
    apply();
  });
  apply();
}
