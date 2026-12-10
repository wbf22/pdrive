// Loaded as a plain script in <head> so the page never flashes the wrong theme.
// Sets data-theme on <html> to 'light' or 'dark'; the choice itself can be 'system'.
(function () {
  const KEY = 'pdrive_theme'
  const system = window.matchMedia('(prefers-color-scheme: dark)')

  function choice() {
    return localStorage.getItem(KEY) || 'system'
  }

  function apply() {
    const picked = choice()
    const dark = picked === 'dark' || (picked === 'system' && system.matches)
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }

  system.addEventListener('change', apply)
  window.pdriveTheme = {
    choice,
    set(value) {
      localStorage.setItem(KEY, value)
      apply()
    },
  }
  apply()
})()
