// The app's icon set: 24px line icons, drawn inline so they work offline and
// look the same on every device.
const PATHS = {
  'folder': '<path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  'folder-plus': '<path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10.500v5M9.500 13h5"/>',
  'tree': '<path d="M5 4v13a2 2 0 0 0 2 2h3M5 10h5"/><rect x="12" y="7.500" width="8" height="5" rx="1"/><rect x="12" y="16" width="8" height="5" rx="1"/>',
  'sheet': '<rect x="4" y="4" width="16" height="16" rx="1.500"/><path d="M4 9.500h16M4 14.700h16M10 4v16"/>',
  'note': '<path d="M5 6h14M5 10.500h14M5 15h9"/>',
  'image': '<rect x="3.500" y="5" width="17" height="14" rx="1.500"/><circle cx="8.500" cy="9.500" r="1.500"/><path d="m4 17 5-4.500 3.500 3L16 12l4.500 4"/>',
  'pdf': '<path d="M6 20V4h9l3 3v13z"/><path d="M9 11h6M9 15h6"/>',
  'doc': '<path d="m4 7 3 10 3-8h4l3 8 3-10"/>',
  'audio': '<path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 10.500v3"/>',
  'code': '<path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.500 6l-3 12"/>',
  'file': '<path d="M6 20V4h8l4 4v12z"/><path d="M14 4v4h4"/>',
  'looper': '<path d="M17 3.500 20 6.500l-3 3"/><path d="M4 11.500v-1a4 4 0 0 1 4-4h12"/><path d="m7 20.500-3-3 3-3"/><path d="M20 12.500v1a4 4 0 0 1-4 4H4"/>',
  'plus': '<path d="M12 5v14M5 12h14"/>',
  'minus': '<path d="M5 12h14"/>',
  'close': '<path d="m6 6 12 12M18 6 6 18"/>',
  'check': '<path d="m5 12.500 4.500 4.500L19 7.500"/>',
  'back': '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  'left': '<path d="m15 5-7 7 7 7"/>',
  'right': '<path d="m9 5 7 7-7 7"/>',
  'up': '<path d="M12 19V5M6 11l6-6 6 6"/>',
  'down': '<path d="M12 5v14M6 13l6 6 6-6"/>',
  'more': '<circle cx="12" cy="5.500" r="1.200"/><circle cx="12" cy="12" r="1.200"/><circle cx="12" cy="18.500" r="1.200"/>',
  'star': '<path d="m12 3.500 2.600 5.400 5.900.8-4.300 4.100 1 5.900-5.200-2.800-5.200 2.800 1-5.900L3.500 9.700l5.900-.8z"/>',
  'link': '<path d="M10 14a4 4 0 0 0 5.700 0l3-3A4 4 0 0 0 13 5.300l-1 1"/><path d="M14 10a4 4 0 0 0-5.700 0l-3 3A4 4 0 0 0 11 18.700l1-1"/>',
  'upload': '<path d="M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  'download': '<path d="M12 4v12M7 11l5 5 5-5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  'device': '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>',
  'trash': '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>',
  'refresh': '<path d="M20 5v5h-5"/><path d="M19.500 10a8 8 0 1 0 .5 4"/>',
  'lock': '<rect x="5" y="11" width="14" height="9" rx="1.500"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  'settings': '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  'edit': '<path d="m4 20 1-4.500L16 4.500 19.500 8 8.500 19z"/><path d="m13.500 7 3.500 3.500"/>',
  'copy': '<rect x="8" y="8" width="12" height="12" rx="1.500"/><path d="M16 8V4H4v12h4"/>',
  'paste': '<rect x="5" y="5" width="14" height="16" rx="1.500"/><path d="M9 3h6v4H9zM12 11v6M9 14h6"/>',
  'move': '<path d="M3 7a2 2 0 0 1 2-2h4l2 2.500h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M8 13.300h7M12.500 10.800l2.500 2.500-2.500 2.500"/>',
  'undo': '<path d="M8 5 4 9l4 4"/><path d="M4 9h10a5.500 5.500 0 0 1 0 11h-4"/>',
  'redo': '<path d="m16 5 4 4-4 4"/><path d="M20 9H10a5.500 5.500 0 0 0 0 11h4"/>',
  'expand': '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  'shrink': '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
  'rotate': '<path d="M15 4h5v5"/><path d="M20 9a8.500 8.500 0 1 0 .5 4"/>',
  'play': '<path d="M8 5v14l11-7z" fill="currentColor"/>',
  'stop': '<rect x="6" y="6" width="12" height="12" rx="1" fill="currentColor"/>',
  'bell': '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.500 2h-15zM10 21h4"/>',
  'bell-off': '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.500 2h-15zM10 21h4M4 4l16 16"/>',
  'select': '<path d="m6 4 12 8-5.500 1.200L10 19z"/>',
  'marquee': '<path d="M4 8V4h4M11 4h3M17 4h3v4M20 11v3M20 17v3h-4M13 20h-3M7 20H4v-4M4 13v-2"/>',
  'hand': '<path d="M8 13V6.500a1.500 1.500 0 0 1 3 0V11V5a1.500 1.500 0 0 1 3 0v6V6.500a1.500 1.500 0 0 1 3 0V15a6 6 0 0 1-11 3.300L3.800 14a1.500 1.500 0 0 1 2.500-1.600z"/>',
  'fill': '<path d="m5 12 7-7 7 7-6 6a2 2 0 0 1-2.800 0z"/><path d="M5.500 12h13M9 2l3 3M20.500 16.500c1 1.500 1 3-.2 3s-1.200-1.500.2-3z"/>',
  'text': '<path d="M5 7V5h14v2M12 5v14M9 19h6"/>',
  'rect': '<rect x="4" y="6" width="16" height="12" rx="1"/>',
  'line': '<path d="M5 19 19 5"/>',
  'list': '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.500" cy="6" r=".8"/><circle cx="4.500" cy="12" r=".8"/><circle cx="4.500" cy="18" r=".8"/>',
  'quote': '<path d="M5 5v14M10 8h10M10 12h10M10 16h6"/>',
  'chart': '<path d="M4 4v16h16"/><path d="m7.500 15 4-5 3 2.500L20 6"/>',
  'pie': '<path d="M12 3.500V12h8.500A8.500 8.500 0 1 1 12 3.500z"/><path d="M15.500 4.200a8.500 8.500 0 0 1 4.300 4.300h-4.300z"/>',
  'page-plus': '<path d="M6 20V4h12v16z"/><path d="M12 9v6M9 12h6"/>',
  'page-minus': '<path d="M6 20V4h12v16z"/><path d="M9 12h6"/>',
}

export function icon(name) {
  return `<svg class="icon icon-${name}" viewBox="0 0 24 24" aria-hidden="true">${PATHS[name]}</svg>`
}

// Fills <i data-icon="name"></i> placeholders in static HTML.
export function hydrateIcons(root) {
  root.querySelectorAll('i[data-icon]').forEach(el => {
    el.outerHTML = icon(el.dataset.icon)
  })
}
