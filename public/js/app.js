import { TreeView } from './treeView.js'

import * as api from './api.js'
import * as db from './db.js'
import * as fileStore from './fileStore.js'
import { loadScript } from './lazyLoad.js'
import { icon, hydrateIcons } from './icons.js'
import { fileKind } from './fileKinds.js'
import { BrowserView } from './browserView.js'

const PHONE = window.matchMedia('(max-width: 768px)')

function parentFolder(path) {
  return path.slice(0, path.lastIndexOf('/')) || '/'
}

function joinPath(folder, name) {
  return folder === '/' ? `/${name}` : `${folder}/${name}`
}

class PDriveApp {
  constructor() {
    this.activeFilePath = null
    this.activeEditor = null
    this.ctxTarget = null
    this.isOnline = false
    this._syncing = false
    this._syncRetryTimer = null
    fileStore.configure({ isOnline: () => this.isOnline })
    this.pendingOpenPath = null
    this._deepLinkOpened = false
    this.favorites = new Set()
    this.currentFolder = this.folderFromHash() || '/'
    this.filesReady = false
    this._savedSnapshot = null
    this._route = window.location.hash

    this.initDOM()
    this.initPWA()
    this.initConnectivityTracking()
    this.initDeepLinks()
    this.loadFavorites()
    this.showFolderTitle()
    this.renderHomeView()
    if (this.isLooperRoute()) this.openLooper()
    this.initAuth()
  }

  // ----- DOM Setup --------------------------------------------------
  initDOM() {
    hydrateIcons(document)
    this.appEl = document.getElementById('app')
    this.loginModal = document.getElementById('loginModal')
    this.loginInput = document.getElementById('loginInput')
    this.loginSubmit = document.getElementById('loginSubmit')
    this.loginError = document.getElementById('loginError')
    this.loginRemember = document.getElementById('loginRemember')

    this.serverModal = document.getElementById('serverModal')
    this.serverUrlInput = document.getElementById('serverUrlInput')
    this.serverSubmit = document.getElementById('serverSubmit')
    this.discoverBtn = document.getElementById('discoverBtn')
    this.discoverStatus = document.getElementById('discoverStatus')

    this.actionModal = document.getElementById('actionModal')
    this.actionTitle = document.getElementById('actionModalTitle')
    this.actionBody = document.getElementById('actionModalBody')
    this.actionFooter = document.getElementById('actionModalFooter')

    this.confirmModal = document.getElementById('confirmModal')
    this.confirmTitle = document.getElementById('confirmTitle')
    this.confirmMsg = document.getElementById('confirmMsg')
    this.confirmCancel = document.getElementById('confirmCancel')
    this.confirmOk = document.getElementById('confirmOk')

    this.sidebar = document.getElementById('sidebar')
    this.treeContainer = document.getElementById('treeContainer')
    this.editorContainer = document.getElementById('editorContainer')
    this.breadcrumbPath = document.getElementById('breadcrumbPath')
    this.toastEl = document.getElementById('toast')
    this.contextMenu = document.getElementById('contextMenu')

    this.fileDeleteBtn = document.getElementById('fileDeleteBtn')
    this.fileOfflineBtn = document.getElementById('fileOfflineBtn')
    this.fileCopyLinkBtn = document.getElementById('fileCopyLinkBtn')
    this.fileFavBtn = document.getElementById('fileFavBtn')
    this.newMenu = document.getElementById('newMenu')
    this.fileMenu = document.getElementById('fileMenu')
    this.browser = new BrowserView(this.editorContainer, {
      list: path => fileStore.listFiles(path),
      starred: () => [...this.favorites].sort((a, b) =>
        this.fileNameFromPath(a).localeCompare(this.fileNameFromPath(b))),
      isReady: () => this.filesReady,
      isOnline: () => this.isOnline,
      openFile: path => this.openFile(path),
      openFolder: path => this.showFolder(path),
      menu: (node, x, y) => this.showContextMenu(node, x, y),
      create: button => this.openMenuFrom(this.newMenu, button),
    })
    this.statusIndicator = document.getElementById('statusIndicator')

    document.getElementById('toggleMobileDrawer').addEventListener('click', () => {
      this.sidebar.classList.toggle('open')
    })

    document.getElementById('scrim').addEventListener('click', () => this.sidebar.classList.remove('open'))

    document.getElementById('backBtn').addEventListener('click', () => {
      this.showFolder(this.appEl.dataset.view === 'browse' ? parentFolder(this.currentFolder) : this.currentFolder)
    })
    this.breadcrumbPath.addEventListener('click', e => {
      const crumb = e.target.closest('[data-folder]')
      if (crumb) this.showFolder(crumb.dataset.folder)
    })
    document.querySelectorAll('[data-nav-files]').forEach(btn =>
      btn.addEventListener('click', () => this.showFolder('/')))
    document.querySelectorAll('[data-nav-looper]').forEach(btn =>
      btn.addEventListener('click', () => this.openLooper()))
    document.querySelectorAll('[data-new-menu]').forEach(btn =>
      btn.addEventListener('click', () => this.openMenuFrom(this.newMenu, btn)))
    document.getElementById('fileMenuBtn').addEventListener('click', e =>
      this.openMenuFrom(this.fileMenu, e.currentTarget))
    for (const menu of [this.newMenu, this.fileMenu]) {
      menu.addEventListener('click', () => this.hideMenus())
    }

    const themeSelect = document.getElementById('themeSelect')
    themeSelect.value = window.pdriveTheme.choice()
    themeSelect.addEventListener('change', () => window.pdriveTheme.set(themeSelect.value))
    new MutationObserver(() => this.updateThemeColor())
      .observe(document.documentElement, { attributeFilter: ['data-theme'] })

    document.getElementById('openServerSettingsBtn').addEventListener('click', () => {
      this.openServerSettings()
    })

    document.getElementById('brandHomeBtn').addEventListener('click', () => {
      this.showFolder('/')
    })

    document.getElementById('openLooperBtn').addEventListener('click', () => this.openLooper())
    document.getElementById('loginLooperBtn').addEventListener('click', () => {
      this.loginModal.classList.add('hidden')
      this.openLooper()
    })

    document.getElementById('lockAppBtn').addEventListener('click', () => {
      this.logout()
    })

    document.getElementById('closeServerModal').addEventListener('click', () => {
      this.serverModal.classList.add('hidden')
    })

    this.discoverBtn.addEventListener('click', () => this.handleDiscover())

    document.getElementById('closeActionModal').addEventListener('click', () => {
      this.actionModal.classList.add('hidden')
    })

    document.getElementById('treeNewFileBtn').addEventListener('click', () => this.showNewFileModal())
    document.getElementById('treeNewFolderBtn').addEventListener('click', () => this.showNewFolderModal())
    document.getElementById('treeUploadBtn').addEventListener('click', () => this.pickUploadFolder())
    document.getElementById('treeRefreshBtn').addEventListener('click', () => this.loadTree())
    document.getElementById('hiddenFileInput').addEventListener('change', e => this.handleFileUpload(e))

    this.fileDeleteBtn.addEventListener('click', () => this.showDeleteModal())
    this.fileOfflineBtn.addEventListener('click', () => this.toggleActiveFileOffline())
    this.fileCopyLinkBtn.addEventListener('click', () => this.copyFileLink(this.activeFilePath))
    this.fileFavBtn.addEventListener('click', () => this.toggleFavorite(this.activeFilePath))
    document.getElementById('loginRemember').addEventListener('change', (e) => {
      document.getElementById('pinFieldGroup').classList.toggle('hidden', !e.target.checked)
    })

    this.contextMenu.querySelectorAll('.ctx-item').forEach(btn => {
      btn.addEventListener('click', e => {
        const action = e.currentTarget.getAttribute('data-action')
        this.hideMenus()
        this.handleContextAction(action)
      })
    })
    // Close menus when tapping/clicking anywhere outside them.
    // Uses pointerdown so it fires even when other handlers stop propagation
    // of the subsequent click event (e.g. tree node clicks).
    document.addEventListener('pointerdown', e => {
      if (!e.target.closest('.context-menu')) this.hideMenus()
    })
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') this.hideMenus()
    })

    // Enter triggers the primary button of whichever modal is open, so the
    // little dialogs (rename, new file/folder, delete, connect, …) are
    // keyboard-friendly.
    document.addEventListener('keydown', e => this._handleModalEnter(e))

    this.treeView = new TreeView(this.treeContainer, {
      onSelectFile: filePath => this.openFile(filePath),
      // On a phone the tree is a drawer, so folders just expand inside it.
      onSelectFolder: path => {
        if (PHONE.matches) return false
        this.showFolder(path)
        return true
      },
      onContextMenu: (node, x, y) => this.showContextMenu(node, x, y),
      onMove: (path, newPath, isDir) => this.handleTreeMove(path, newPath, isDir),
      fetchChildren: async dirPath => {
        const data = await fileStore.listFiles(dirPath)
        const node = this.treeView.getNodeByPath(this.treeView.treeData, dirPath)
        if (node) {
          node.children = data.files.map(f => ({
            name: f.name,
            path: f.path,
            isDirectory: f.isDirectory,
            size: f.size,
            offline: f.offline,
            pendingAction: f.pendingAction,
            children: f.isDirectory ? [] : null,
          }))
        }
      },
    })

    // Keyboard shortcuts
    window.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault()
        this.saveActiveFile()
      }
    })
  }

  initPWA() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js')
        .then(() => {})
        .catch(() => {})
    }
  }

  // ----- Deep Links --------------------------------------------------
  // Every document gets a stable URL. Two forms:
  //   /d/<path>  — manifest-less page: Firefox offers "Add to Home screen"
  //                (a URL shortcut) instead of "Install", so home-screen
  //                shortcuts keep the exact URL and open the right document.
  //   #/file/<path> — plain in-app route (browser nav, back/forward).
  initDeepLinks() {
    this.pendingOpenPath = this.routeFromURL()?.path || null
    window.addEventListener('hashchange', async () => {
      if (!(await this.okToLeave())) {
        history.pushState(null, '', this._route || window.location.pathname)
        return
      }
      this._route = window.location.hash
      if (this.isLooperRoute()) return this.openLooper()
      const route = this.parseRoute()
      if (!route) return this.showFolder(this.folderFromHash() || '/')
      if (route.path !== this.activeFilePath) this.openFile(route.path)
    })
  }

  folderFromHash() {
    const hash = window.location.hash
    if (!hash.startsWith('#/folder/')) return null
    try {
      return hash.slice('#/folder'.length).split('/').map(s => decodeURIComponent(s)).join('/')
    } catch {
      return null
    }
  }

  routeFromURL() {
    const path = window.location.pathname
    if (path.startsWith('/d/')) {
      const raw = decodeURIComponent(path.slice('/d/'.length))
      if (!raw) return null
      return { type: 'file', path: raw }
    }
    return this.parseRoute()
  }

  parseRoute() {
    const hash = window.location.hash || ''
    if (!hash.startsWith('#/file/')) return null
    const raw = hash.slice('#/file/'.length)
    if (!raw) return null
    try {
      const path = raw.split('/').map(s => decodeURIComponent(s)).join('/')
      return { type: 'file', path }
    } catch {
      return null
    }
  }

  encodeRoutePath(filePath) {
    return String(filePath).split('/').map(s => encodeURIComponent(s)).join('/')
  }

  setRoute(filePath) {
    this.navigate('#/file/' + this.encodeRoutePath(filePath))
  }

  // Adds a history entry so the browser's back button moves around the app.
  navigate(hash, { replace = false } = {}) {
    // Stay on a /d/ deep link untouched: rewriting it would re-introduce the
    // manifest and break the URL-preserving "Add to Home screen" shortcut.
    if (window.location.pathname.startsWith('/d/')) return
    this._route = hash
    if (window.location.hash === hash) return
    const url = hash || window.location.pathname
    if (replace) history.replaceState(null, '', url)
    else history.pushState(null, '', url)
  }

  clearRoute() {
    this._route = ''
    history.replaceState(null, '',
      window.location.pathname.startsWith('/d/') ? '/' : window.location.pathname)
  }

  async maybeOpenDeepLink() {
    if (!this.pendingOpenPath || this._deepLinkOpened) return
    this._deepLinkOpened = true
    const path = this.pendingOpenPath
    this.pendingOpenPath = null
    if (!this.isOnline) {
      const cached = await fileStore.readCached(path)
      if (!cached) {
        this.showToast('This document is not available offline')
        return
      }
    }
    this.openFile(path)
  }

  async copyFileLink(filePath) {
    if (!filePath) return
    const url = window.location.origin + '/d/' + encodeURIComponent(filePath)
    try {
      await navigator.clipboard.writeText(url)
      this.showToast('Link copied')
    } catch {
      try {
        const ta = document.createElement('textarea')
        ta.value = url
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        document.execCommand('copy')
        document.body.removeChild(ta)
        this.showToast('Link copied')
      } catch {
        this.showToast('Could not copy link')
      }
    }
  }

  // Save a file to the browser's downloads, working online or from the
  // offline cache. Uses a blob URL since the download route needs the auth
  // header, which a plain navigation can't send.
  async downloadNode(filePath) {
    if (!filePath) return
    try {
      const response = await fileStore.downloadFile(filePath)
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filePath.split('/').pop() || 'download'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      setTimeout(() => URL.revokeObjectURL(url), 10000)
      this.showToast('Downloading…')
    } catch (err) {
      this.showToast('Download failed: ' + err.message)
    }
  }

  // ----- Favorites ---------------------------------------------------
  loadFavorites() {
    this.favorites = new Set()
    try {
      const raw = localStorage.getItem('pdrive_favorites')
      if (raw) {
        const arr = JSON.parse(raw)
        if (Array.isArray(arr)) {
          for (const p of arr) {
            if (typeof p === 'string' && p) this.favorites.add(p)
          }
        }
      }
    } catch { /* ignore */ }
  }

  saveFavorites() {
    try {
      localStorage.setItem('pdrive_favorites', JSON.stringify([...this.favorites]))
    } catch { /* ignore */ }
  }

  isFavorited(filePath) {
    return this.favorites.has(filePath)
  }

  toggleFavorite(filePath) {
    if (!filePath) return
    if (this.favorites.has(filePath)) {
      this.favorites.delete(filePath)
      this.showToast('Removed from favorites')
    } else {
      this.favorites.add(filePath)
      this.showToast('Added to favorites')
    }
    this.saveFavorites()
    this.updateFavBtn()
    if (!this.activeFilePath) this.renderHomeView()
  }

  // Drop favorites for a deleted file/directory (and anything nested in it).
  removeFavoriteForPath(path, isDir) {
    let removed = false
    if (isDir) {
      const prefix = path.endsWith('/') ? path : path + '/'
      for (const p of [...this.favorites]) {
        if (p === path || p.startsWith(prefix)) {
          this.favorites.delete(p)
          removed = true
        }
      }
    } else if (this.favorites.has(path)) {
      this.favorites.delete(path)
      removed = true
    }
    if (removed) {
      this.saveFavorites()
      if (!this.activeFilePath) this.renderHomeView()
    }
  }

  // Rewrite favorites when a file/directory is renamed or moved.
  moveFavoritePath(oldPath, newPath, isDir) {
    const prefix = oldPath.endsWith('/') ? oldPath : oldPath + '/'
    let changed = false
    const updated = new Set()
    for (const p of this.favorites) {
      if (isDir && (p === oldPath || p.startsWith(prefix))) {
        updated.add(newPath + p.slice(oldPath.length))
        changed = true
      } else if (!isDir && p === oldPath) {
        updated.add(newPath)
        changed = true
      } else {
        updated.add(p)
      }
    }
    if (changed) {
      this.favorites = updated
      this.saveFavorites()
    }
  }

  updateFavBtn() {
    if (!this.fileFavBtn) return
    const fav = !!this.activeFilePath && this.isFavorited(this.activeFilePath)
    this.fileFavBtn.classList.toggle('is-starred', fav)
    this.fileFavBtn.title = fav ? 'Remove star' : 'Star this file'
    this.fileFavBtn.setAttribute('aria-label', this.fileFavBtn.title)
  }

  fileNameFromPath(filePath) {
    return String(filePath).split('/').filter(Boolean).pop() || filePath
  }

  // ----- Folder browser ---------------------------------------------
  // Redraws the open folder. Does nothing while a file or the looper is open.
  renderHomeView() {
    if (this.looperOpen || this.activeFilePath) return
    this.browser.render(this.currentFolder)
  }

  async showFolder(path, { replace = false } = {}) {
    if (this.isDirty() && !(await this.okToLeave())) return
    this.closeLooper()
    this.closeEditor()
    this.currentFolder = path
    this.navigate(path === '/' ? '' : '#/folder' + this.encodeRoutePath(path), { replace })
    this.sidebar.classList.remove('open')
    this.showFolderTitle()
    this.treeView.activePath = path
    this.treeView.refreshActiveHighlight()
    this.renderHomeView()
  }

  // Back to the folder the last file was in, for when that file has gone.
  showHome() {
    this._savedSnapshot = null
    this.showFolder(this.currentFolder, { replace: true })
  }

  // Lets the outgoing editor drop its document-level listeners and timers.
  closeEditor() {
    if (this.activeEditor && typeof this.activeEditor.destroy === 'function') {
      try { this.activeEditor.destroy() } catch { /* ignore */ }
    }
    this.activeEditor = null
    this.activeFilePath = null
    this._savedSnapshot = null
    this.setFileActionsEnabled(false)
    this.updateFavBtn()
  }

  setFileActionsEnabled(enabled) {
    for (const btn of [this.fileDeleteBtn, this.fileOfflineBtn, this.fileCopyLinkBtn, this.fileFavBtn]) {
      btn.disabled = !enabled
    }
  }

  // ----- Unsaved changes ---------------------------------------------
  // Covers the editors whose content can be compared: text, notes and sheets.
  editorSnapshot() {
    const textarea = this.editorContainer.querySelector('#mdTextarea, #codeArea')
    if (textarea) return textarea.value
    const editor = this.activeEditor
    return editor && typeof editor.serialize === 'function' ? editor.serialize() : null
  }

  isDirty() {
    return this._savedSnapshot !== null && this.editorSnapshot() !== this._savedSnapshot
  }

  async okToLeave() {
    if (!this.isDirty()) return true
    const leave = await this.showConfirmAsync(
      'Leave without saving?',
      `Your changes to "${this.fileNameFromPath(this.activeFilePath)}" haven't been saved.`,
      'Leave',
      'Keep editing',
    )
    if (leave) this._savedSnapshot = null
    return leave
  }

  // ----- Top bar -----------------------------------------------------
  // `folders` are the paths of the ancestors to link to.
  setTopbar({ view, kind, title, folders = [] }) {
    this.appEl.dataset.view = view
    this.appEl.className = `app-container k-${kind}`
    const crumbs = folders.map(path => {
      const name = path === '/' ? 'Files' : this.fileNameFromPath(path)
      return `<button class="crumb" data-folder="${this.escapeHTML(path).replace(/"/g, '&quot;')}">${this.escapeHTML(name)}</button>`
    })
    this.breadcrumbPath.innerHTML = `
      <h1>${this.escapeHTML(title)}</h1>
      ${crumbs.length ? `<div class="crumbs">${crumbs.join('<span class="crumb-sep">/</span>')}</div>` : ''}`
    document.getElementById('backBtn').classList.toggle('hidden', view !== 'file' && !folders.length)
    document.title = title === 'Files' ? 'PDrive' : `${title} - PDrive`
    this.updateThemeColor()
  }

  // Match the phone's status bar to the coloured top bar.
  updateThemeColor() {
    const color = getComputedStyle(this.appEl).getPropertyValue('--bar').trim()
    document.querySelector('meta[name="theme-color"]').content = color
  }

  ancestors(path) {
    const folders = []
    for (let p = path; p !== '/';) {
      p = parentFolder(p)
      folders.unshift(p)
    }
    return folders
  }

  showFolderTitle() {
    const path = this.currentFolder
    this.setTopbar({
      view: 'browse',
      kind: 'folder',
      title: path === '/' ? 'Files' : this.fileNameFromPath(path),
      folders: this.ancestors(path),
    })
  }

  updateBreadcrumb(filePath) {
    this.currentFolder = parentFolder(filePath)
    this.setTopbar({
      view: 'file',
      kind: fileKind(filePath),
      title: this.fileNameFromPath(filePath),
      folders: this.ancestors(filePath),
    })
  }

  initConnectivityTracking() {
    window.addEventListener('online', () => this.checkConnectivityAndSync())
    window.addEventListener('offline', () => {
      this.isOnline = false
      this.updateStatusIndicator()
      this.loadOfflineTree()
      this.startSyncRetry()
    })
  }

  async checkConnectivityAndSync() {
    this.isOnline = await api.checkConnectivity()
    this.updateStatusIndicator()
    if (this.isOnline) {
      await this.syncOfflineChanges()
      await this.loadTree()
      this.maybeOpenDeepLink()
      this.stopSyncRetry()
    } else {
      this.loadOfflineTree()
      this.maybeOpenDeepLink()
      if (!this.activeFilePath) this.renderHomeView()
      this.startSyncRetry()
    }
  }

  // Run once we're authenticated and the server is reachable.
  async syncAndReload() {
    this.isOnline = true
    this.updateStatusIndicator()
    // Render the file tree first so the UI isn't blank while offline
    // changes sync in the background.
    await this.loadTree()
    this.maybeOpenDeepLink()
    if (!this.activeFilePath) this.renderHomeView()
    this.syncOfflineChanges()
      .then(() => this.loadTree())
      .catch(() => {})
  }

  // Keep retrying in the background when the server is unreachable so
  // offline edits aren't stuck until the next network transition.
  startSyncRetry() {
    if (this._syncRetryTimer) return
    this._syncRetryTimer = setInterval(async () => {
      this.isOnline = await api.checkConnectivity()
      this.updateStatusIndicator()
      if (this.isOnline) {
        await this.syncOfflineChanges()
        await this.loadTree()
        this.stopSyncRetry()
      }
    }, 30000)
  }

  stopSyncRetry() {
    if (this._syncRetryTimer) {
      clearInterval(this._syncRetryTimer)
      this._syncRetryTimer = null
    }
  }

  updateStatusIndicator() {
    this.statusIndicator.dataset.online = this.isOnline
    this.statusIndicator.querySelector('.status-label').textContent = this.isOnline ? 'Connected' : 'Offline'
    document.getElementById('offlinePill').classList.toggle('hidden', this.isOnline || !this.filesReady)
  }

  // ----- Auth Flow --------------------------------------------------
  // Offline-first startup: render cached content immediately, then probe the
  // server in the background and upgrade to online mode if it responds.
  async initAuth() {
    // Populate _serverUrl from storage first so the saved-password key
    // ('pdrive_pass_' + serverUrl) resolves to the same location it was saved.
    api.loadServerUrl()
    const saved = this.getSavedPassword()

    // Render the offline tree from cache immediately — never block startup on
    // the network. The connectivity probe runs in parallel with the IndexedDB
    // read (skipped entirely when the OS already reports offline).
    const probe = navigator.onLine === false
      ? Promise.resolve(false)
      : api.checkConnectivity(1500)
    const offlineFiles = await db.getAllOfflineFiles()
    const hasOfflineFiles = offlineFiles.length > 0
    if (hasOfflineFiles) {
      this.isOnline = false
      this.updateStatusIndicator()
      await this.loadOfflineTree()
    }

    const connected = await probe
    if (!connected) return this.finishOfflineStartup(hasOfflineFiles)

    // Server reachable — upgrade to online mode.
    this.isOnline = true
    this.updateStatusIndicator()
    try {
      // Auto-login with a saved (non-PIN) password so the unlock popup only
      // appears when nothing is remembered (or the password is PIN-protected).
      if (!api.getToken() && saved && !saved.pin) {
        try { await api.login(saved.data) } catch { /* handled below */ }
      }

      // Verify the token actually works. Tokens live only in server memory, so
      // a server restart invalidates every token. Without this check
      // listFiles() would 401 and the tree would silently stay empty.
      if (api.getToken()) {
        try {
          await api.listFiles('/')
          await this.syncAndReload()
          return
        } catch {
          // On 401 apiPost() clears the token. If it's still set, the server
          // became unreachable mid-flight — drop back to offline.
          if (api.getToken()) return this.finishOfflineStartup(hasOfflineFiles)
          // Token was invalidated — fall through and re-login below.
        }
      }

      // Token missing or invalidated (e.g. server restart). Re-authenticate
      // with the saved password before resorting to the login screen.
      if (saved && !saved.pin) {
        await api.login(saved.data)
        await this.syncAndReload()
        return
      }
    } catch { /* wrong password or unreachable — fall through */ }

    this.showLogin()
  }

  finishOfflineStartup(hasOfflineFiles) {
    this.isOnline = false
    this.updateStatusIndicator()
    this.filesReady = true
    this.updateStatusIndicator()
    if (this.looperOpen) return
    if (hasOfflineFiles) {
      this.maybeOpenDeepLink()
      if (!this.activeFilePath) this.renderHomeView()
    } else if (api.loadServerUrl()) {
      this.showLogin()
    } else {
      this.openServerSettings()
    }
  }

  openServerSettings() {
    this.serverUrlInput.value = api.getServerUrl() || 'http://'
    this.serverModal.classList.remove('hidden')
    this.serverUrlInput.focus()
    this.serverUrlInput.select()

    this.serverSubmit.onclick = () => {
      const url = this.serverUrlInput.value.trim()
      if (!url) return
      api.setServerUrl(url)
      this.serverModal.classList.add('hidden')
      api.loadToken()
      if (!api.getToken()) {
        this.showLogin()
      } else {
        this.syncAndReload()
      }
    }
  }

  async handleDiscover() {
    this.discoverBtn.disabled = true
    this.discoverStatus.textContent = 'Searching for PDrive server on the network...'
    this.discoverStatus.classList.remove('hidden')

    try {
      const servers = await api.discoverServers()
      if (servers.length > 0) {
        this.serverUrlInput.value = servers[0]
        this.discoverStatus.textContent = `Found server at ${servers[0]}`
        if (servers.length > 1) {
          this.discoverStatus.textContent += ` (+ ${servers.length - 1} more)`
        }
      } else {
        this.discoverStatus.textContent = 'No PDrive server found on the network'
      }
    } catch (err) {
      this.discoverStatus.textContent = 'Discovery failed: ' + err.message
    } finally {
      this.discoverBtn.disabled = false
    }
  }

  // ----- Password Save / Encrypt helpers ----------------------------
  getSavedPassword() {
    const candidates = [
      'pdrive_pass_' + api.getServerUrl(),
      'pdrive_pass_' + api.getServerUrl().replace(/\/+$/, ''),
      'pdrive_pass_',
    ].filter((v, i, a) => v && a.indexOf(v) === i)
    for (const key of candidates) {
      const raw = localStorage.getItem(key)
      if (!raw) continue
      try {
        const data = JSON.parse(raw)
        if (data.pin) return { pin: true, data: data }
        return { pin: false, data: atob(data) }
      } catch {
        // Legacy: raw base64 without JSON wrapper
        return { pin: false, data: atob(raw) }
      }
    }
    return null
  }

  clearSavedPassword() {
    const url = api.getServerUrl()
    localStorage.removeItem('pdrive_pass_' + url)
    localStorage.removeItem('pdrive_pass_' + url.replace(/\/+$/, ''))
    localStorage.removeItem('pdrive_pass_')
  }

  async savePassword(password, pin = null) {
    const key = 'pdrive_pass_' + api.getServerUrl()
    if (pin) {
      const encrypted = await this.encryptWithPin(password, pin)
      localStorage.setItem(key, JSON.stringify(encrypted))
    } else {
      localStorage.setItem(key, btoa(password))
    }
  }

  async encryptWithPin(password, pin) {
    const encoder = new TextEncoder()
    const salt = crypto.getRandomValues(new Uint8Array(16))
    const keyMaterial = await crypto.subtle.importKey(
      'raw', encoder.encode(pin), 'PBKDF2', false, ['deriveKey']
    )
    const key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt']
    )
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      encoder.encode(password)
    )
    return {
      salt: Array.from(salt).map(b => b.toString(16).padStart(2, '0')).join(''),
      iv: Array.from(iv).map(b => b.toString(16).padStart(2, '0')).join(''),
      data: Array.from(new Uint8Array(ciphertext)).map(b => b.toString(16).padStart(2, '0')).join(''),
    }
  }

  async decryptWithPin(encrypted, pin) {
    const encoder = new TextEncoder()
    const salt = new Uint8Array(encrypted.salt.match(/.{2}/g).map(b => parseInt(b, 16)))
    const iv = new Uint8Array(encrypted.iv.match(/.{2}/g).map(b => parseInt(b, 16)))
    const data = new Uint8Array(encrypted.data.match(/.{2}/g).map(b => parseInt(b, 16)))
    const keyMaterial = await crypto.subtle.importKey(
      'raw', encoder.encode(pin), 'PBKDF2', false, ['deriveKey']
    )
    const key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    )
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data)
    return new TextDecoder().decode(plaintext)
  }

  showLogin() {
    // Logging in needs the server, but recording doesn't.
    document.getElementById('loginLooperBtn').classList.toggle('hidden', this.isOnline)
    const saved = this.getSavedPassword()
    const pwForm = document.getElementById('loginPasswordForm')
    const pinUnlock = document.getElementById('loginPinUnlock')

    this.loginError.classList.add('hidden')

    if (saved) {
      // Saved password exists
      if (saved.pin) {
        // PIN-protected — show PIN unlock
        pwForm.classList.add('hidden')
        pinUnlock.classList.remove('hidden')
        document.getElementById('loginPinUnlockInput').value = ''
        document.getElementById('loginPinUnlockInput').focus()
        this.loginModal.classList.remove('hidden')

        this.loginSubmit.onclick = async () => {
          const pin = document.getElementById('loginPinUnlockInput').value.trim()
          if (!pin) return
          try {
            const password = await this.decryptWithPin(saved.data, pin)
            await api.login(password)
            this.loginModal.classList.add('hidden')
            await this.syncAndReload()
          } catch (err) {
            this.loginError.textContent = err.message || 'Wrong PIN or login failed'
            this.loginError.classList.remove('hidden')
          }
        }
        document.getElementById('loginForgetBtn').onclick = () => {
          this.clearSavedPassword()
          this.showLogin()
        }
      } else {
        // No PIN — auto-fill, let user edit and re-submit
        pwForm.classList.remove('hidden')
        pinUnlock.classList.add('hidden')
        document.getElementById('loginInput').value = saved.data
        document.getElementById('loginRemember').checked = true
        document.getElementById('pinFieldGroup').classList.add('hidden')
        this.loginModal.classList.remove('hidden')
        this.loginInput.focus()
        this.loginInput.select()

        this.loginSubmit.onclick = async () => {
          const pw = document.getElementById('loginInput').value.trim()
          if (!pw) return
          try {
            await api.login(pw)
            const remember = document.getElementById('loginRemember').checked
            if (remember) {
              const pin = document.getElementById('loginPinInput').value.trim()
              await this.savePassword(pw, pin || null)
            } else {
              this.clearSavedPassword()
            }
            this.loginModal.classList.add('hidden')
            await this.syncAndReload()
          } catch (err) {
            this.loginError.textContent = err.message || 'Login failed'
            this.loginError.classList.remove('hidden')
          }
        }
      }
    } else {
      // No saved password — show normal form
      pwForm.classList.remove('hidden')
      pinUnlock.classList.add('hidden')
      this.loginInput.value = ''
      this.loginRemember.checked = false
      document.getElementById('pinFieldGroup').classList.add('hidden')
      this.loginModal.classList.remove('hidden')
      this.loginInput.focus()

      this.loginSubmit.onclick = async () => {
        const pw = this.loginInput.value.trim()
        if (!pw) return
        try {
          await api.login(pw)
          const remember = this.loginRemember.checked
          if (remember) {
            const pin = document.getElementById('loginPinInput').value.trim()
            await this.savePassword(pw, pin || null)
          }
          this.loginModal.classList.add('hidden')
          await this.syncAndReload()
        } catch (err) {
          this.loginError.textContent = err.message || 'Login failed'
          this.loginError.classList.remove('hidden')
        }
      }
    }

  }

  logout() {
    this.stopSyncRetry()
    api.setToken('')
    this.closeLooper()
    this.closeEditor()
    this.currentFolder = '/'
    this.clearRoute()
    this.showFolderTitle()
    this.editorContainer.innerHTML = ''
    this.showLogin()
  }

  // ----- File Tree --------------------------------------------------
  async loadTree() {
    try {
      const data = await fileStore.listFiles('/')
      const rootNode = {
        path: '/',
        name: 'Root',
        isDirectory: true,
        children: (data.files || []).map(f => ({
          name: f.name,
          path: f.path,
          isDirectory: f.isDirectory,
          size: f.size,
          offline: f.offline,
          pendingAction: f.pendingAction,
          children: f.isDirectory ? [] : null,
        })),
      }
      this.treeView.offline = false
      // Remember where the tree was scrolled before we replace its contents.
      const scrollTop = this.treeView.container.scrollTop
      this.treeView.setTreeData(rootNode)
      this.filesReady = true
      this.renderHomeView()
      // A fresh listing has no subfolders yet, so refill the ones left open.
      const open = [...this.treeView.expandedPaths].filter(p => p !== '/').sort((a, b) => a.length - b.length)
      for (const path of open) {
        if (this.treeView.getNodeByPath(this.treeView.treeData, path)) await this.treeView.fetchChildren(path)
      }
      if (open.length) this.treeView.render()
      // The first render above happened while open folders were still empty, so
      // a saved offset could be clamped short. Restore it now the tree is whole.
      this.treeView.container.scrollTop = scrollTop
    } catch (err) {
      this.showToast('Error loading tree: ' + err.message)
    }
  }

  async loadOfflineTree() {
    const rootNode = { path: '/', name: 'Root', isDirectory: true, children: await this._offlineChildren('/') }
    this.treeView.offline = true
    this.treeView.setTreeData(rootNode)
    if (rootNode.children.length) this.filesReady = true
    this.updateStatusIndicator()
    this.renderHomeView()
  }

  async _offlineChildren(path) {
    const { files } = await fileStore.listFiles(path)
    for (const entry of files) {
      if (entry.isDirectory) {
        entry.children = await this._offlineChildren(entry.path)
      }
    }
    return files
  }

  // ----- Looper ------------------------------------------------------
  isLooperRoute() {
    return window.location.hash === '#/looper'
  }

  async openLooper() {
    this.sidebar.classList.remove('open')
    if (this.looperOpen) return
    if (this.isDirty() && !(await this.okToLeave())) return
    this.closeEditor()
    this.looperOpen = true
    this.setTopbar({ view: 'looper', kind: 'audio', title: 'Looper' })
    this.editorContainer.innerHTML = ''
    this.navigate('#/looper')
    const { LooperPage } = await import('./looper/looperPage.js')
    if (!this.looperOpen) return
    this.activeEditor = new LooperPage(this.editorContainer, {
      toast: msg => this.showToast(msg),
      confirm: (title, msg, okLabel) => this.showConfirmAsync(title, msg, okLabel, 'Cancel'),
      connect: () => this.connectForLooper(),
      onUploaded: () => this.checkConnectivityAndSync().catch(() => {}),
    })
  }

  closeLooper() {
    if (!this.looperOpen) return
    this.looperOpen = false
    this.closeEditor()
  }

  // The looper works without ever logging in, so reaching the server for an
  // upload may be the first time this session needs a token.
  async connectForLooper() {
    this.isOnline = await api.checkConnectivity()
    this.updateStatusIndicator()
    if (!this.isOnline) return 'offline'
    api.loadToken()
    if (api.getToken()) {
      try {
        await api.listFiles('/')
        return 'ok'
      } catch {
        // apiPost clears the token on a 401. If it's still set, the server went away.
        if (api.getToken()) return 'offline'
      }
    }
    const saved = this.getSavedPassword()
    if (saved && !saved.pin) {
      try {
        await api.login(saved.data)
        return 'ok'
      } catch { /* fall through to the login screen */ }
    }
    this.showLogin()
    return 'login'
  }

  // ----- Open / Edit Files ------------------------------------------
  async openFile(filePath) {
    if (this.isDirty() && !(await this.okToLeave())) return
    this.closeLooper()
    this.closeEditor()
    this.activeFilePath = filePath
    this.updateBreadcrumb(filePath)
    this.setRoute(filePath)
    this.setFileActionsEnabled(true)
    this.updateFavBtn()
    this.sidebar.classList.remove('open')
    this.treeView.activePath = filePath
    this.treeView.refreshActiveHighlight()
    // Set offline button label
    fileStore.isMarkedOffline(filePath).then(offline => {
      this.setOfflineLabel(this.fileOfflineBtn, offline)
    })
    this.editorContainer.innerHTML = '<p class="browser-empty">Loading…</p>'

    try {
      const ext = filePath.split('.').pop().toLowerCase()

      if (fileKind(filePath) === 'audio') {
        // Audio goes straight to the download route: it's usually over the
        // read route's 12 MB limit, and <audio> can't use its base64 anyway.
        const { AudioViewer } = await import('./editors/audioViewer.js')
        if (this.activeFilePath !== filePath) return
        const viewer = new AudioViewer(this.editorContainer)
        this.activeEditor = viewer
        await viewer.render(filePath)
        return
      }

      let fileData
      try {
        fileData = await fileStore.readFile(filePath)
      } catch (err) {
        if (this.activeFilePath !== filePath) return
        if (!this.isOnline) {
          alert(err.message)
          this.showHome()
          return
        }
        throw err
      }

      // Another page may have been opened while this one loaded.
      if (this.activeFilePath !== filePath) return

      const content = fileData.content

      if (fileData.type === 'too_large' || fileData.size > 12 * 1024 * 1024) {
        this.editorContainer.innerHTML = `
          <div class="browser-empty">
            <p>This file is ${(fileData.size / 1024 / 1024).toFixed(1)} MB, which is too large to open here. The limit is 12 MB.</p>
          </div>`
        return
      }

      // Editors (and their heavy dependencies — CSV grids, pdf.js glue, the
      // image editor) are imported on demand so launch doesn't pay for the
      // whole suite. The service worker precaches them, so they load offline.
      if (fileData.type === 'image') {
        const { ImageViewer } = await import('./editors/imageViewer.js')
        if (this.activeFilePath !== filePath) return
        const viewer = new ImageViewer(this.editorContainer, (base64Data, encoding) => this.saveFile(base64Data, encoding || 'base64'))
        viewer.render(content, fileData.mime, filePath.split('/').pop())
        this.activeEditor = viewer
      } else if (ext === 'csv') {
        const { CSVEditor } = await import('./editors/csvEditor.js')
        if (this.activeFilePath !== filePath) return
        const csvEd = new CSVEditor(
          this.editorContainer,
          csv => this.saveFile(csv),
          msg => this.showToast(msg),
          {
            filePath,
            // Chart images are written beside the CSV, not to the open file.
            writeFile: (path, data, encoding) => this.saveFileAs(path, data, encoding),
          },
        )
        csvEd.render(content)
        this.activeEditor = csvEd
      } else if (ext === 'md') {
        const { MarkdownEditor } = await import('./editors/markdownEditor.js')
        if (this.activeFilePath !== filePath) return
        const mdEd = new MarkdownEditor(this.editorContainer, md => this.saveFile(md), msg => this.showToast(msg))
        mdEd.render(content)
        this.activeEditor = mdEd
      } else if (ext === 'pdf') {
        const { PDFViewer } = await import('./editors/pdfViewer.js')
        if (this.activeFilePath !== filePath) return
        const viewer = new PDFViewer(
          this.editorContainer,
          (base64Data, encoding) => this.saveFile(base64Data, encoding || 'base64'),
          msg => this.showToast(msg)
        )
        viewer.render(filePath, content)
        this.activeEditor = viewer
      } else if (ext === 'docx') {
        const { DocxViewer } = await import('./editors/docxViewer.js')
        if (this.activeFilePath !== filePath) return
        const viewer = new DocxViewer(this.editorContainer, null)
        viewer.render(filePath, content)
        this.activeEditor = viewer
      } else {
        const { TextEditor } = await import('./editors/textEditor.js')
        if (this.activeFilePath !== filePath) return
        const textEd = new TextEditor(this.editorContainer, text => this.saveFile(text))
        textEd.render(content)
        this.activeEditor = textEd
      }
      this._savedSnapshot = this.editorSnapshot()
    } catch (err) {
      if (this.activeFilePath !== filePath) return
      alert('Failed to read file: ' + err.message)
      this.showHome()
    }
  }

  async saveFile(content, encoding) {
    if (!this.activeFilePath) return
    try {
      const path = this.activeFilePath
      const snapshot = this.editorSnapshot()
      const { queued } = await fileStore.writeFile(path, content, encoding)
      if (this.activeFilePath === path) this._savedSnapshot = snapshot
      if (queued) {
        this.showToast('Saved offline (will sync when connected)')
        this.loadOfflineTree()
      } else {
        this.showToast('File saved!')
      }
    } catch (err) {
      alert('Save failed: ' + err.message)
    }
  }

  // Write a file other than the one being edited (used by the CSV editor for
  // generated chart images). The tree is only refreshed the first time a given
  // path is written so repeated chart updates don't churn the explorer.
  async saveFileAs(path, content, encoding) {
    const result = await fileStore.writeFile(path, content, encoding)
    this._writtenSidecars = this._writtenSidecars || new Set()
    if (!this._writtenSidecars.has(path)) {
      this._writtenSidecars.add(path)
      if (this.isOnline) this.loadTree().catch(() => {})
    }
    return result
  }

  saveActiveFile() {
    if (!this.activeEditor || !this.activeEditor.save) return
    this.activeEditor.save()
  }

  // ----- Context Menu -----------------------------------------------
  async showContextMenu(node, x, y) {
    this.ctxTarget = node
    for (const id of ['ctxFav', 'ctxCopyLink', 'ctxDownload', 'ctxOffline']) {
      document.getElementById(id).classList.toggle('hidden', node.isDirectory)
    }
    if (!node.isDirectory) {
      this.setOfflineLabel(document.getElementById('ctxOffline'), await fileStore.isMarkedOffline(node.path))
      document.getElementById('ctxFav').querySelector('span').textContent =
        this.isFavorited(node.path) ? 'Remove star' : 'Star'
    }
    this.openMenu(this.contextMenu, x, y)
  }

  setOfflineLabel(button, offline) {
    button.querySelector('span').textContent = offline ? 'Remove offline copy' : 'Keep offline'
  }

  // On phones the stylesheet turns every menu into a bottom sheet.
  openMenu(menu, x, y) {
    this.hideMenus()
    menu.classList.remove('hidden')
    menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8))}px`
    menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8))}px`
  }

  openMenuFrom(menu, button) {
    const box = button.getBoundingClientRect()
    this.openMenu(menu, box.left, box.bottom + 6)
  }

  hideMenus() {
    for (const menu of [this.contextMenu, this.newMenu, this.fileMenu]) menu.classList.add('hidden')
  }

  // ----- Modal keyboard handling -------------------------------------
  // The topmost open modal (`.modal-overlay` without `.hidden`).
  _openModal() {
    const open = document.querySelectorAll('.modal-overlay:not(.hidden)')
    return open.length ? open[open.length - 1] : null
  }

  // Map Enter to the modal's primary button. Textareas keep their newlines, and
  // buttons/selects are left to the browser's own Enter behaviour.
  _handleModalEnter(e) {
    if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return
    if (e.defaultPrevented) return
    const tag = e.target && e.target.tagName
    if (tag === 'TEXTAREA' || tag === 'BUTTON' || tag === 'SELECT') return
    const modal = this._openModal()
    if (!modal) return
    const primary = modal.querySelector('.modal-footer .btn-primary, .modal-footer .btn-danger')
    if (!primary || primary.disabled || primary.classList.contains('hidden')) return
    e.preventDefault()
    primary.click()
  }

  // ----- Move --------------------------------------------------------
  showMoveModal(node) {
    if (!this.isOnline) {
      this.showToast("You can't move things while offline")
      return
    }
    const from = parentFolder(node.path)
    let current = from
    const show = async path => {
      current = path
      let files
      try {
        files = (await api.listFiles(path)).files
      } catch (err) {
        this.showToast(`Couldn't load folders: ${err.message}`)
        return
      }
      if (current !== path) return
      const folders = files.filter(f => f.isDirectory && f.path !== node.path)
      this.actionBody.innerHTML = `
        <div class="picker-path">
          <button class="icon-btn" data-up aria-label="Up one folder" ${path === '/' ? 'disabled' : ''}>${icon('up')}</button>
          <strong>${path === '/' ? 'Files' : this.escapeHTML(this.fileNameFromPath(path))}</strong>
        </div>
        <div class="picker-list">${folders.map((f, i) =>
          `<button data-index="${i}">${icon('folder')}<span>${this.escapeHTML(f.name)}</span></button>`).join('')
          || '<p class="hint">No folders in here.</p>'}</div>`
      this.actionBody.querySelector('[data-up]').onclick = () => show(parentFolder(path))
      this.actionBody.querySelectorAll('[data-index]').forEach(btn => {
        btn.onclick = () => show(folders[Number(btn.dataset.index)].path)
      })
      this.actionFooter.innerHTML = `<button class="btn btn-primary" ${path === from ? 'disabled' : ''}>Move here</button>`
      this.actionFooter.firstElementChild.onclick = () => {
        if (files.some(f => f.name === node.name)) {
          this.showToast(`There's already a "${node.name}" in that folder`)
          return
        }
        this.actionModal.classList.add('hidden')
        this.handleTreeMove(node.path, joinPath(path, node.name), node.isDirectory)
      }
    }
    this.actionTitle.textContent = `Move "${node.name}"`
    this.actionBody.innerHTML = '<p class="hint">Loading…</p>'
    this.actionFooter.innerHTML = ''
    this.actionModal.classList.remove('hidden')
    show(from)
  }

  // Keep the open folder valid when it, or a folder above it, moves or goes.
  // Pass null as newPath when it was deleted.
  followFolder(oldPath, newPath) {
    if (this.currentFolder !== oldPath && !this.currentFolder.startsWith(oldPath + '/')) return
    const folder = newPath ? newPath + this.currentFolder.slice(oldPath.length) : parentFolder(oldPath)
    if (this.activeFilePath || this.looperOpen) this.currentFolder = folder
    else this.showFolder(folder, { replace: true })
  }

  async handleContextAction(action) {
    if (!this.ctxTarget) return
    const node = this.ctxTarget
    const isDir = node.isDirectory

    if (action === 'open') {
      if (isDir) {
        const treeNode = this.treeView.getNodeByPath(this.treeView.treeData, node.path)
        if (treeNode) {
          this.treeView.expandedPaths.add(node.path)
          if (this.treeView.fetchChildren) await this.treeView.fetchChildren(node.path)
          this.treeView.activePath = node.path
          this.treeView.render()
        }
      } else {
        this.openFile(node.path)
      }
    } else if (action === 'newfile' || action === 'newfolder' || action === 'upload') {
      // Create inside the right-clicked folder, or its parent when a file was
      // the target.
      const folder = isDir ? node.path : parentFolder(node.path)
      if (action === 'newfile') this.showNewFileModal(folder)
      else if (action === 'newfolder') this.showNewFolderModal(folder)
      else this.pickUploadFolder(folder)
    } else if (action === 'looper') {
      this.openLooper()
    } else if (action === 'rename') {
      this.showPrompt('Rename', node.name, async newName => {
        if (!newName || newName === node.name) return
        const parentDir = node.path.substring(0, node.path.lastIndexOf('/')) || '/'
        const newPath = parentDir === '/' ? `/${newName}` : `${parentDir}/${newName}`
        try {
          await api.moveItem(node.path, newPath)
          this.moveFavoritePath(node.path, newPath, isDir)
          if (isDir) this.followFolder(node.path, newPath)
          if (this.activeFilePath === node.path) {
            this.activeFilePath = newPath
            this.updateBreadcrumb(newPath)
            this.setRoute(newPath)
            this.updateFavBtn()
          }
          await this.loadTree()
        } catch (err) {
          alert('Rename failed: ' + err.message)
        }
      })
    } else if (action === 'move') {
      this.showMoveModal(node)
    } else if (action === 'duplicate') {
      await this.duplicateItem(node)
    } else if (action === 'delete') {
      this.showConfirm('Delete', `Delete "${node.name}"?`, async () => {
        try {
          const { queued } = await fileStore.deleteFile(node.path, isDir)
          if (queued) {
            this.showToast('Delete queued (will sync when connected)')
          }
          this.removeFavoriteForPath(node.path, isDir)
          if (isDir) this.followFolder(node.path, null)
          if (this.activeFilePath === node.path) this.showHome()
          if (this.isOnline) {
            await this.loadTree()
          } else {
            await this.loadOfflineTree()
          }
        } catch (err) {
          alert('Delete failed: ' + err.message)
        }
      })
    } else if (action === 'fav') {
      if (!isDir) this.toggleFavorite(node.path)
    } else if (action === 'copylink') {
      if (!isDir) this.copyFileLink(node.path)
    } else if (action === 'download') {
      if (!isDir) await this.downloadNode(node.path)
    } else if (action === 'offline') {
      try {
        const alreadyOffline = await fileStore.isMarkedOffline(node.path)
        if (alreadyOffline) {
          await fileStore.unmarkOffline(node.path)
          this.showToast('Removed from offline')
        } else {
          if (!this.isOnline) {
            alert('Cannot mark files for offline while offline — connect to the server first')
            return
          }
          try {
            await fileStore.markOffline(node.path)
            this.showToast('Marked for offline')
          } catch (err) {
            this.showToast(err.message)
          }
        }
        if (this.isOnline) {
          await this.loadTree()
        } else {
          await this.loadOfflineTree()
        }
      } catch (err) {
        alert('Failed to toggle offline: ' + err.message)
      }
    }
  }

  // ----- Duplicate --------------------------------------------------
  // "notes.md" → "notes copy.md" → "notes copy 2.md" (folders keep their whole
  // name since they have no extension to preserve).
  uniqueCopyName(name, taken, isDir) {
    const dot = isDir ? -1 : name.lastIndexOf('.')
    const base = dot > 0 ? name.slice(0, dot) : name
    const ext = dot > 0 ? name.slice(dot) : ''
    let candidate = `${base} copy${ext}`
    let n = 2
    while (taken.has(candidate)) {
      candidate = `${base} copy ${n}${ext}`
      n++
    }
    return candidate
  }

  async duplicateItem(node) {
    if (!this.isOnline) {
      alert('Cannot duplicate while offline — connect to the server first')
      return
    }
    const parentDir = node.path.substring(0, node.path.lastIndexOf('/')) || '/'
    try {
      const { files } = await api.listFiles(parentDir)
      const taken = new Set((files || []).map(f => f.name))
      const newName = this.uniqueCopyName(node.name, taken, node.isDirectory)
      const newPath = parentDir === '/' ? `/${newName}` : `${parentDir}/${newName}`
      await api.copyItem(node.path, newPath)
      this.showToast(`Duplicated as "${newName}"`)
      await this.loadTree()
      // Keep the containing folder open so the copy is visible right away.
      if (parentDir !== '/') {
        this.treeView.expandedPaths.add(parentDir)
        if (this.treeView.fetchChildren) {
          try { await this.treeView.fetchChildren(parentDir) } catch { /* ignore */ }
        }
        this.treeView.render()
      }
    } catch (err) {
      alert('Duplicate failed: ' + err.message)
    }
  }

  async handleTreeMove(oldPath, newPath, isDir) {
    if (!this.isOnline) {
      alert('Cannot move while offline — connect to the server first')
      return
    }
    this.hideMenus()
    try {
      await api.moveItem(oldPath, newPath)
      this.showToast('Item moved')
      this.moveFavoritePath(oldPath, newPath, isDir)
      if (isDir) this.followFolder(oldPath, newPath)
      if (this.activeFilePath === oldPath) {
        this.activeFilePath = newPath
        this.updateBreadcrumb(newPath)
        this.setRoute(newPath)
        this.updateFavBtn()
      }
      await this.loadTree()
      // Expand the destination folder so the moved item is visible.
      const destDir = newPath.substring(0, newPath.lastIndexOf('/')) || '/'
      this.treeView.expandedPaths.add(destDir)
      const destNode = this.treeView.getNodeByPath(this.treeView.treeData, destDir)
      if (destNode && !(destNode.children && destNode.children.length)) {
        if (this.treeView.fetchChildren) await this.treeView.fetchChildren(destDir)
      }
      this.treeView.render()
    } catch (err) {
      alert('Move failed: ' + err.message)
    }
  }

  // ----- File Operation Modals --------------------------------------
  // New things start in the open folder (or a given folder). The path stays editable.
  newItemPrefix(folder = this.currentFolder) {
    if (folder === '/') return ''
    return this.escapeHTML(folder.slice(1) + '/').replace(/"/g, '&quot;')
  }

  focusAtEnd(input) {
    if (!input) return
    input.focus()
    input.setSelectionRange(input.value.length, input.value.length)
  }

  showNewFileModal(baseFolder = this.currentFolder) {
    this.actionTitle.textContent = 'New file'
    this.actionBody.innerHTML = `
      <div class="input-group">
        <label for="newFileInput">Name</label>
        <input type="text" id="newFileInput" value="${this.newItemPrefix(baseFolder)}" placeholder="ideas.md" autocapitalize="off" />
      </div>
      <div class="input-group">
        <label for="newFileTypeSelect">Type</label>
        <select id="newFileTypeSelect" class="form-input">
          <option value="custom">Use the ending I type</option>
          <option value="md">Note (.md)</option>
          <option value="csv">Spreadsheet (.csv)</option>
          <option value="pdf">PDF (.pdf)</option>
          <option value="image">Image (.png)</option>
        </select>
      </div>`
    this.actionFooter.innerHTML = `<button class="btn btn-primary" id="confirmNewFileBtn">Create file</button>`
    this.actionModal.classList.remove('hidden')

    const fileInput = document.getElementById('newFileInput');
    const typeSelect = document.getElementById('newFileTypeSelect');

    typeSelect.addEventListener('change', () => {
      let val = fileInput.value.trim();
      if (!val) return;
      if (typeSelect.value === 'pdf') {
        if (!val.toLowerCase().endsWith('.pdf')) {
          val = val.replace(/\.[^/.]+$/, '') + '.pdf';
          if (!val.endsWith('.pdf')) val += '.pdf';
          fileInput.value = val;
        }
      } else if (typeSelect.value === 'image') {
        if (!val.toLowerCase().endsWith('.png') && !val.toLowerCase().endsWith('.jpg') && !val.toLowerCase().endsWith('.jpeg')) {
          val = val.replace(/\.[^/.]+$/, '') + '.png';
          if (!val.endsWith('.png')) val += '.png';
          fileInput.value = val;
        }
      }
    });

    document.getElementById('confirmNewFileBtn').onclick = async () => {
      let name = fileInput.value.trim()
      if (!name || name.endsWith('/')) return
      const preset = typeSelect.value;
      if ((preset === 'md' || preset === 'csv') && !name.toLowerCase().endsWith(`.${preset}`)) name += `.${preset}`;
      if (preset === 'pdf' && !name.toLowerCase().endsWith('.pdf')) name += '.pdf';
      if (preset === 'image' && !name.toLowerCase().endsWith('.png') && !name.toLowerCase().endsWith('.jpg') && !name.toLowerCase().endsWith('.jpeg')) name += '.png';

      const target = name.startsWith('/') ? name : '/' + name
      try {
        let content = '';
        let encoding = '';
        if (preset === 'pdf') {
          if (!window.PDFLib) { await loadScript('/lib/pdf-lib.min.js'); }
          const { PDFDocument } = window.PDFLib;
          const doc = await PDFDocument.create();
          doc.addPage([612, 792]);
          const pdfBytes = await doc.save();
          let binary = '';
          const bytes = new Uint8Array(pdfBytes);
          for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
          content = btoa(binary);
          encoding = 'base64';
        } else if (preset === 'image') {
          const canvas = document.createElement('canvas');
          canvas.width = 800;
          canvas.height = 600;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, 800, 600);
          content = canvas.toDataURL('image/png').split(',')[1];
          encoding = 'base64';
        }

        await fileStore.writeFile(target, content, encoding)
        this.actionModal.classList.add('hidden')
        this.showToast(this.isOnline ? 'File created' : 'File created offline (will sync when connected)')
        if (this.isOnline) await this.loadTree()
        else await this.loadOfflineTree()
        this.openFile(target)
      } catch (e) { alert('Failed: ' + e.message) }
    }
    setTimeout(() => this.focusAtEnd(fileInput), 100)
  }

  showNewFolderModal(baseFolder = this.currentFolder) {
    this.actionTitle.textContent = 'New folder'
    this.actionBody.innerHTML = `
      <div class="input-group">
        <label for="newFolderInput">Name</label>
        <input type="text" id="newFolderInput" value="${this.newItemPrefix(baseFolder)}" placeholder="Projects" />
      </div>`
    this.actionFooter.innerHTML = `<button class="btn btn-primary" id="confirmNewFolderBtn">Create folder</button>`
    this.actionModal.classList.remove('hidden')
    document.getElementById('confirmNewFolderBtn').onclick = async () => {
      const name = document.getElementById('newFolderInput').value.trim()
      if (!name) return
      const target = name.startsWith('/') ? name : '/' + name
      try {
        const { queued } = await fileStore.createFolder(target)
        this.actionModal.classList.add('hidden')
        this.showToast(queued ? 'Folder created offline (will sync when connected)' : 'Folder created')
        if (this.isOnline) await this.loadTree()
        else await this.loadOfflineTree()
      } catch (e) { alert('Failed: ' + e.message) }
    }
    setTimeout(() => this.focusAtEnd(document.getElementById('newFolderInput')), 100)
  }

  // Remember which folder a picked file should land in, then open the picker.
  pickUploadFolder(folder = this.currentFolder) {
    this._uploadFolder = folder
    document.getElementById('hiddenFileInput').click()
  }

  async handleFileUpload(event) {
    const file = event.target.files[0]
    const folder = this._uploadFolder || this.currentFolder
    this._uploadFolder = null
    if (!file) return
    const targetPath = joinPath(folder, file.name)
    try {
      this.showToast(`Uploading ${file.name}...`)
      await api.uploadFile(targetPath, file, pct => {
        this.showToast(`Uploading ${file.name}... ${Math.round(pct * 100)}%`)
      })
      this.showToast('Upload complete!')
      await this.loadTree()
    } catch (err) {
      alert('Upload failed: ' + err.message)
    }
    event.target.value = ''
  }

  showDeleteModal() {
    if (!this.activeFilePath) return
    this.showConfirm('Delete File', `Delete "${this.activeFilePath}"?`, async () => {
      try {
        await fileStore.deleteFile(this.activeFilePath, false)
        this.showToast('File deleted')
        this.removeFavoriteForPath(this.activeFilePath, false)
        this.showHome()
        await this.loadTree()
      } catch (e) { alert('Delete failed: ' + e.message) }
    })
  }

  async toggleActiveFileOffline() {
    if (!this.activeFilePath) return
    const path = this.activeFilePath
    try {
      const alreadyOffline = await fileStore.isMarkedOffline(path)
      if (alreadyOffline) {
        await fileStore.unmarkOffline(path)
        this.showToast('Removed from offline')
        this.setOfflineLabel(this.fileOfflineBtn, false)
      } else {
        if (!this.isOnline) {
          alert('Cannot mark files for offline while offline — connect to the server first')
          return
        }
        try {
          await fileStore.markOffline(path)
          this.showToast('Marked for offline')
          this.setOfflineLabel(this.fileOfflineBtn, true)
        } catch (err) {
          this.showToast(err.message)
        }
      }
      if (this.isOnline) {
        await this.loadTree()
      } else {
        await this.loadOfflineTree()
      }
    } catch (err) {
      alert('Failed to toggle offline: ' + err.message)
    }
  }

  showPrompt(title, defaultVal, callback) {
    document.getElementById('promptModalTitle').textContent = title
    const input = document.getElementById('promptInput')
    input.value = defaultVal || ''
    document.getElementById('promptModal').classList.remove('hidden')
    input.focus()

    const finish = () => {
      document.getElementById('promptModal').classList.add('hidden')
      callback(input.value.trim())
    }
    document.getElementById('promptOk').onclick = finish
    document.getElementById('promptCancel').onclick = () => {
      document.getElementById('promptModal').classList.add('hidden')
    }
  }

  showConfirm(title, msg, callback) {
    this.confirmTitle.textContent = title
    this.confirmMsg.textContent = msg
    this.confirmModal.classList.remove('hidden')

    this.confirmOk.onclick = () => {
      this.confirmModal.classList.add('hidden')
      callback()
    }
    this.confirmCancel.onclick = () => {
      this.confirmModal.classList.add('hidden')
    }
  }

  async syncOfflineChanges() {
    if (this._syncing) return
    this._syncing = true
    try {
      const pending = await db.getPendingActions()
      if (pending.length > 0) {
        this.showToast(`Uploading ${pending.length} offline file change(s)...`)

        for (const action of pending) {
          try {
            if (action.type === 'create' || action.type === 'update') {
              // Check for conflicts on update
              if (action.type === 'update') {
                try {
                  const serverData = await fileStore.readFile(action.path, { fromServer: true })
                  const cached = await db.getCachedFile(action.path)
                  if (cached && serverData.mtime > cached.serverMtime) {
                    // Server has changes — conflict
                    const resolution = await this.showConflictModal(action.path)
                    if (resolution === 'keep') {
                      // Save as copy
                      const conflictedPath = action.path.replace(/(\.\w+)?$/, '.conflicted$1')
                      await fileStore.writeFile(conflictedPath, action.content, action.encoding)
                      this.showToast(`Saved as ${conflictedPath}`)
                    }
                    // If 'accept', just update local cache with server version
                    if (cached) {
                      await db.cacheFile(action.path, serverData.content, serverData.mtime, {
                        mime: serverData.mime || 'text/plain',
                        contentType: serverData.type || 'text',
                      })
                    }
                    await db.removePendingAction(action.id)
                    continue
                  }
                } catch {
                  // Server file doesn't exist or error — still try to write
                }
              }
              await fileStore.writeFile(action.path, action.content || '', action.encoding)
              // The push succeeded — mark the cache synced so it's not overwritten.
              const cached = await db.getCachedFile(action.path)
              if (cached && cached.offline) {
                // Record the server's mtime so the next reconcile doesn't treat
                // this upload as a fresh server-side modification.
                let mtime
                try { mtime = (await fileStore.readFile(action.path, { fromServer: true })).mtime } catch { /* keep existing */ }
                await db.markSynced(action.path, mtime)
              }
            } else if (action.type === 'mkdir') {
              await api.createFolder(action.path)
            } else if (action.type === 'delete') {
              try {
                // Check if server has modifications
                const serverData = await fileStore.readFile(action.path, { fromServer: true })
                const cached = await db.getCachedFile(action.path)
                if (cached && serverData.mtime > cached.serverMtime) {
                  const resolution = await this.showConflictModal(action.path, true)
                  if (resolution === 'keep') {
                    await api.deleteItem(action.path, false)
                  }
                  // If 'accept', don't delete — server version wins
                  if (cached) {
                    await db.cacheFile(action.path, serverData.content, serverData.mtime, {
                      mime: serverData.mime || 'text/plain',
                      contentType: serverData.type || 'text',
                    })
                  }
                  await db.removePendingAction(action.id)
                  continue
                }
              } catch {
                // File doesn't exist on server — delete is a no-op
              }
              await api.deleteItem(action.path, false)
            }
            await db.removePendingAction(action.id)
          } catch (err) {
            this.showToast(`Sync failed for ${action.path}: ${err.message}`)
          }
        }

        this.showToast('Offline file changes uploaded')
      }

      // Reconcile the offline cache against the server (deleted / modified files).
      await this.reconcileOfflineCache()
    } finally {
      this._syncing = false
    }
  }

  async reconcileOfflineCache() {
    const offlineFiles = await db.getAllOfflineFiles()
    if (offlineFiles.length === 0) return

    const manifest = {}
    for (const f of offlineFiles) manifest[f.path] = f.serverMtime || 0

    let result
    try {
      result = await api.syncFiles(manifest)
    } catch (err) {
      return
    }

    const pending = await db.getPendingActions()
    const pendingPaths = new Set(pending.map(a => a.path))

    // Files deleted on the server while cached offline — ask the user.
    for (const path of result.deleted || []) {
      if (pendingPaths.has(path)) continue
      const cached = await db.getCachedFile(path)
      if (!cached) continue
      const remove = await this.showConfirmAsync(
        'Deleted on Server',
        `"${path}" was deleted on the server.\n\nRemove it from this device?`,
        'Remove',
        'Keep'
      )
      if (remove) {
        await db.unmarkOffline(path)
        this.removeFavoriteForPath(path, false)
        if (this.activeFilePath === path) {
          this.showHome()
        }
        this.showToast('Removed from device')
      }
    }

    // Files modified on the server — silent refresh unless local edits exist.
    for (const m of result.modified || []) {
      const cached = await db.getCachedFile(m.path)
      if (!cached || !cached.offline) continue
      if (m.size > db.MAX_OFFLINE_SIZE) continue

      if (cached.synced) {
        // No local edits — silently update the cache to the server version.
        try {
          const data = await fileStore.readFile(m.path, { fromServer: true })
          if (data.type === 'too_large') continue
          await db.cacheFile(m.path, data.content, data.mtime, {
            mime: data.mime || 'text/plain',
            contentType: data.type || 'text',
            size: m.size,
          })
        } catch { /* skip */ }
      } else {
        // Local edits exist — prompt for conflict resolution.
        const resolution = await this.showConflictModal(m.path)
        if (resolution === 'keep') {
          const conflictedPath = m.path.replace(/(\.\w+)?$/, '.conflicted$1')
          try {
            await fileStore.writeFile(conflictedPath, cached.content)
            this.showToast(`Saved as ${conflictedPath}`)
          } catch { /* ignore */ }
        }
        try {
          const data = await fileStore.readFile(m.path, { fromServer: true })
          if (data.type !== 'too_large') {
            await db.cacheFile(m.path, data.content, data.mtime, {
              mime: data.mime || 'text/plain',
              contentType: data.type || 'text',
              size: m.size,
            })
          }
        } catch { /* skip */ }
        for (const a of pending) {
          if (a.path === m.path) await db.removePendingAction(a.id)
        }
      }
    }
  }

  showConfirmAsync(title, msg, okLabel, cancelLabel) {
    return new Promise((resolve) => {
      this.confirmTitle.textContent = title
      this.confirmMsg.textContent = msg
      this.confirmOk.textContent = okLabel || 'OK'
      this.confirmCancel.textContent = cancelLabel || 'Cancel'
      const btn3 = document.getElementById('confirmThird')
      if (btn3) btn3.style.display = 'none'
      this.confirmOk.onclick = () => {
        this.confirmModal.classList.add('hidden')
        resolve(true)
      }
      this.confirmCancel.onclick = () => {
        this.confirmModal.classList.add('hidden')
        resolve(false)
      }
      this.confirmModal.classList.remove('hidden')
    })
  }

  showConflictModal(filePath, isDelete = false) {
    return new Promise((resolve) => {
      const msg = isDelete
        ? `"${filePath}" was modified on both your device and the server.\n\nKeep your delete, or accept the server version?`
        : `"${filePath}" was modified on both your device and the server.\n\nKeep your changes as a copy, or accept the server version?`

      this.showConfirm3(
        'Sync Conflict',
        msg,
        isDelete ? 'Delete Anyway' : 'Keep Mine as Copy',
        'Accept Server Version',
        (choice) => resolve(choice),
      )
    })
  }

  showConfirm3(title, msg, btn1Label, btn2Label, callback) {
    this.confirmTitle.textContent = title
    this.confirmMsg.textContent = msg
    this.confirmOk.textContent = btn1Label
    this.confirmOk.style.display = 'inline-block'

    // Create or show third button
    let btn3 = document.getElementById('confirmThird')
    if (!btn3) {
      btn3 = document.createElement('button')
      btn3.id = 'confirmThird'
      btn3.className = 'btn btn-outline'
      this.confirmModal.querySelector('.modal-footer').appendChild(btn3)
    }
    btn3.textContent = btn2Label
    btn3.style.display = 'inline-block'

    this.confirmCancel.textContent = 'Cancel'
    this.confirmModal.classList.remove('hidden')

    this.confirmOk.onclick = () => {
      this.confirmModal.classList.add('hidden')
      callback('keep')
    }
    btn3.onclick = () => {
      this.confirmModal.classList.add('hidden')
      callback('accept')
    }
    this.confirmCancel.onclick = () => {
      this.confirmModal.classList.add('hidden')
      callback('accept')
    }
  }

  // ----- Toast ------------------------------------------------------
  showToast(message) {
    this.toastEl.textContent = message
    this.toastEl.classList.remove('hidden')
    clearTimeout(this._toastTimer)
    this._toastTimer = setTimeout(() => {
      this.toastEl.classList.add('hidden')
    }, 3000)
  }

  escapeHTML(str) {
    if (!str) return ''
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.app = new PDriveApp()
})
