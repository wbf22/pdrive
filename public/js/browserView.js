// The main file browser: starred files at the top level, then the folders and
// files of whichever folder is open.
import { icon } from './icons.js'
import { fileKind, sheetIcon } from './fileKinds.js'

function escapeHTML(text) {
  return String(text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

// Lets a long name wrap before its extension rather than inside it.
function wrappableName(name) {
  return escapeHTML(name).replace(/\.(?=[^.]*$)/, '<wbr>.')
}

function baseName(path) {
  return path.split('/').pop()
}

function parentName(path) {
  return path.split('/').slice(-2, -1)[0] || 'Files'
}

function formatSize(bytes) {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const step = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  const value = bytes / 1024 ** step
  return `${value < 10 && step > 0 ? value.toFixed(1) : Math.round(value)} ${units[step]}`
}

function formatDate(ms) {
  if (!ms) return ''
  const date = new Date(ms)
  const now = new Date()
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  }
  const options = { day: 'numeric', month: 'short' }
  if (date.getFullYear() !== now.getFullYear()) options.year = 'numeric'
  return date.toLocaleDateString([], options)
}

export class BrowserView {
  // hooks: list(path), starred() => paths, isReady(), isOnline(),
  // openFile(path), openFolder(path), menu(node, x, y), create(button)
  constructor(container, hooks) {
    this.container = container
    this.hooks = hooks
    this.request = 0
  }

  async render(path) {
    const request = ++this.request
    let root = this.container.querySelector('.browser')
    if (!root || root.dataset.path !== path) {
      this.container.innerHTML = '<div class="browser"></div>'
      root = this.container.firstElementChild
      root.dataset.path = path
      root.addEventListener('click', event => this.handleClick(event))
      root.addEventListener('contextmenu', event => this.handleContextMenu(event))
    }
    let files = []
    let error = null
    try {
      files = (await this.hooks.list(path)).files || []
    } catch (err) {
      error = err
    }
    // Something else may have taken over the page while the list loaded.
    if (request !== this.request || !root.isConnected) return
    if (!this.hooks.isReady() && files.length === 0) {
      root.innerHTML = '<p class="browser-empty">Loading…</p>'
      return
    }
    // Refreshing the folder currently shown (e.g. after creating, deleting or
    // renaming something) shouldn't lose the reader's place. A different
    // folder gets a fresh element above, so this only kicks in on a re-render.
    const scrollTop = root.scrollTop
    root.innerHTML = this.html(path, files, error)
    root.scrollTop = scrollTop
  }

  html(path, files, error) {
    const starred = path === '/' ? this.hooks.starred() : []
    const folders = files.filter(file => file.isDirectory)
    const documents = files.filter(file => !file.isDirectory)
    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    folders.sort(byName)
    documents.sort(byName)
    let html = ''
    if (starred.length) {
      html += `<section><h2>Starred</h2><div class="starred">${starred.map(file => this.starredHTML(file)).join('')}</div></section>`
    }
    if (folders.length) {
      html += `<section><h2>Folders</h2><div class="folders">${folders.map(folder => this.folderHTML(folder)).join('')}</div></section>`
    }
    if (documents.length) {
      html += `<section><h2>Files</h2><ul class="files">${documents.map(file => this.fileHTML(file)).join('')}</ul></section>`
    }
    if (error) {
      html += `<div class="browser-empty"><p>Couldn't load this folder: ${escapeHTML(error.message)}</p><button class="btn" data-retry>Try again</button></div>`
    } else if (!files.length) {
      html += this.hooks.isOnline()
        ? `<div class="browser-empty"><p>This folder is empty.</p><button class="btn btn-primary" data-create>${icon('plus')}Add something</button></div>`
        : `<div class="browser-empty"><p>Nothing from this folder is kept offline. New files you add here will sync when you reconnect.</p><button class="btn btn-primary" data-create>${icon('plus')}Add something</button></div>`
    }
    return html
  }

  item(node) {
    return `data-path="${escapeHTML(node.path)}" data-name="${escapeHTML(node.name)}" data-dir="${Boolean(node.isDirectory)}"`
  }

  moreButton(name) {
    return `<button class="more-btn" data-more aria-label="Options for ${escapeHTML(name)}">${icon('more')}</button>`
  }

  starredHTML(path) {
    const name = baseName(path)
    const kind = fileKind(name)
    return `
      <div class="starred-item k-${kind}" ${this.item({ path, name })}>
        <button class="starred-open" data-open>
          ${icon(kind)}
          <span class="starred-name">${wrappableName(name)}</span>
          <span class="starred-folder">${escapeHTML(parentName(path))}</span>
        </button>
        ${this.moreButton(name)}
      </div>`
  }

  folderHTML(folder) {
    return `
      <div class="folder-item" ${this.item(folder)}>
        <button class="folder-open" data-open><span>${escapeHTML(folder.name)}</span></button>
        ${this.moreButton(folder.name)}
      </div>`
  }

  fileHTML(file) {
    let badge = ''
    if (file.pendingAction) badge = '<span class="file-badge pending">Waiting to sync</span>'
    else if (file.offline) badge = '<span class="file-badge">Offline</span>'
    return `
      <li class="file-item" ${this.item(file)}>
        <button class="file-open" data-open>
          ${sheetIcon(file.name)}
          <span class="file-name">${escapeHTML(file.name)}</span>
          ${badge}
          <span class="file-date">${formatDate(file.mtime)}</span>
          <span class="file-size">${formatSize(file.size)}</span>
        </button>
        ${this.moreButton(file.name)}
      </li>`
  }

  nodeFrom(target) {
    const el = target.closest('[data-path][data-name]')
    return el && { path: el.dataset.path, name: el.dataset.name, isDirectory: el.dataset.dir === 'true' }
  }

  handleClick(event) {
    const create = event.target.closest('[data-create]')
    if (create) return this.hooks.create(create)
    if (event.target.closest('[data-retry]')) return this.render(event.currentTarget.dataset.path)
    const node = this.nodeFrom(event.target)
    if (!node) return
    const more = event.target.closest('[data-more]')
    if (more) {
      const box = more.getBoundingClientRect()
      this.hooks.menu(node, box.right, box.bottom)
    } else if (event.target.closest('[data-open]')) {
      if (node.isDirectory) this.hooks.openFolder(node.path)
      else this.hooks.openFile(node.path)
    }
  }

  handleContextMenu(event) {
    const node = this.nodeFrom(event.target)
    if (!node) return
    event.preventDefault()
    this.hooks.menu(node, event.clientX, event.clientY)
  }
}
