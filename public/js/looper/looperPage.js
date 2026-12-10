// The looper screen: song list, loop recording, full song and upload.
import * as api from '../api.js'
import { icon } from '../icons.js'
import * as store from './looperStore.js'
import { LooperEngine } from './looperEngine.js'
import { beatDuration, decodeWav, encodeWav, expandArrangement, framesForBeats, songDurationBeats } from './audioUtils.js'
import { COUNT_BEATS, MAX_DELAY_MS, TimingCheck } from './timingCheck.js'
import { safeName, targetConflicts, targetFolder, uploadSong } from './looperUpload.js'

const MIN_TEMPO = 30
const MAX_TEMPO = 300
const MAX_REPEATS = 99
const MAX_LOOP_BEATS = 512
const ONCE_KEY = 'pdrive_looper_overdub_once'
const DELAY_KEY = 'pdrive_looper_delay'
const NUDGE_KEY = 'pdrive_looper_latency_nudge' // from before the delay could be measured
const FOLDER_KEY = 'pdrive_looper_last_folder'
const DEFAULT_FOLDER = '/Looper'
const STATUS_LABELS = {
  empty: 'Nothing recorded',
  new: 'Not uploaded',
  changed: 'Changed since upload',
  uploaded: 'Uploaded',
}

function escapeHTML(text) {
  return String(text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function newId() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

function formatTime(seconds) {
  const total = Math.round(seconds)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

function newLoop(number) {
  return { id: newId(), number, beats: null, repeats: 1, layers: [], nextLayer: 1 }
}

function savedDelay() {
  const saved = localStorage.getItem(DELAY_KEY)
  return saved === null ? null : Number(saved)
}

export class LooperPage {
  // hooks: toast(msg), confirm(title, msg, okLabel) => Promise<bool>,
  // connect() => Promise<'ok'|'offline'|'login'>, onUploaded()
  constructor(container, hooks) {
    this.container = container
    this.hooks = hooks
    this.view = 'list'
    this.song = null
    this.loopIndex = 0
    this.lastPhase = null
    this.saves = Promise.resolve()
    this.uploading = false
    this.picker = null
    this.engine = new LooperEngine({
      overdubOnce: localStorage.getItem(ONCE_KEY) !== 'off',
      delayMs: savedDelay(),
      latencyNudgeMs: Number(localStorage.getItem(NUDGE_KEY)) || 0,
      onLayer: layer => this.handleLayer(layer),
      onTransportEnd: () => this.renderControls(),
    })
    this.timing = new TimingCheck(this.engine)
    this.onClick = event => this.handleClick(event)
    this.onChange = event => this.handleChange(event)
    this.onSubmit = event => this.handleSubmit(event)
    this.onVisibility = () => this.handleVisibility()
    this.container.addEventListener('click', this.onClick)
    this.container.addEventListener('change', this.onChange)
    this.container.addEventListener('submit', this.onSubmit)
    document.addEventListener('visibilitychange', this.onVisibility)
    this.frame = requestAnimationFrame(() => this.animate())
    this.showList()
  }

  destroy() {
    cancelAnimationFrame(this.frame)
    this.frame = null
    this.container.removeEventListener('click', this.onClick)
    this.container.removeEventListener('change', this.onChange)
    this.container.removeEventListener('submit', this.onSubmit)
    document.removeEventListener('visibilitychange', this.onVisibility)
    this.releaseWakeLock()
    this.timing.stop()
    this.engine.destroy()
  }

  get loop() {
    return this.song.loops[this.loopIndex]
  }

  get locked() {
    return this.song.loops.some(loop => loop.beats)
  }

  // ----- Wake lock: a locked phone would cut off a take ------------------
  async acquireWakeLock() {
    if (this.wakeLock || !navigator.wakeLock) return
    try {
      this.wakeLock = await navigator.wakeLock.request('screen')
      this.wakeLock.addEventListener('release', () => { this.wakeLock = null })
    } catch { /* not allowed right now; recording still works */ }
  }

  releaseWakeLock() {
    if (this.wakeLock) this.wakeLock.release().catch(() => {})
    this.wakeLock = null
  }

  handleVisibility() {
    if (document.visibilityState !== 'visible' || this.view === 'list') return
    this.acquireWakeLock()
    if (this.engine.ctx && this.engine.ctx.state === 'suspended') this.engine.ctx.resume().catch(() => {})
  }

  // ----- Song list ---------------------------------------------------
  async showList() {
    this.engine.stop()
    await this.saves
    this.releaseWakeLock()
    this.view = 'list'
    this.song = null
    const songs = await store.listSongs()
    const rows = await Promise.all(songs.map(async song => {
      const status = store.uploadStatus(song, await store.getSyncState(song.id))
      const recorded = song.loops.filter(loop => loop.beats).length
      return `
        <div class="looper-song-row">
          <button class="looper-song-open" data-action="open-song" data-id="${song.id}">
            <span class="looper-song-name">${escapeHTML(song.name)}</span>
            <span class="looper-muted">${song.tempo} BPM · ${song.beatsPerMeasure}/${song.beatUnit} · ${recorded} loop${recorded === 1 ? '' : 's'}</span>
            <span class="looper-status looper-status-${status}">${STATUS_LABELS[status]}</span>
          </button>
          <button class="btn btn-outline looper-icon-btn" data-action="delete-song" data-id="${song.id}" title="Delete from this device" aria-label="Delete ${escapeHTML(song.name)} from this device">${icon('trash')}</button>
        </div>`
    }))
    this.container.innerHTML = `
      <div class="looper">
        <form class="looper-new-song" data-form="new-song">
          <input class="form-input" id="looperSongName" placeholder="New song name" maxlength="80" aria-label="New song name" />
          <button class="btn btn-primary" type="submit">Create</button>
        </form>
        <div class="looper-song-list">
          ${rows.join('') || '<p class="looper-muted looper-empty">No songs yet. Songs stay on this device until you upload them.</p>'}
        </div>
        <div class="looper-delay-row">
          <span class="looper-muted">Recordings landing late against the click?</span>
          ${this.timingButton()}
        </div>
      </div>`
  }

  async createSong() {
    const input = this.container.querySelector('#looperSongName')
    const name = input.value.trim()
    if (!name) {
      input.focus()
      return
    }
    const songs = await store.listSongs()
    if (songs.some(song => song.name.toLowerCase() === name.toLowerCase())) {
      this.hooks.toast('You already have a song with that name')
      return
    }
    const song = {
      id: newId(),
      name,
      tempo: 120,
      beatsPerMeasure: 4,
      beatUnit: 4,
      createdAt: Date.now(),
      loops: [newLoop(1)],
      nextLoop: 2,
    }
    await store.saveSong(song)
    store.requestPersistence()
    await this.openSong(song.id)
  }

  async openSong(id) {
    const song = await store.getSong(id)
    if (!song) return this.showList()
    this.container.innerHTML = '<div class="looper"><p class="looper-muted looper-empty">Loading…</p></div>'
    for (const loop of song.loops) {
      for (const layer of loop.layers) {
        const blob = await store.getAudio(layer.id)
        if (!blob) continue
        const { samples, sampleRate } = decodeWav(await blob.arrayBuffer())
        this.engine.setLayer(loop.id, layer.id, samples, sampleRate)
      }
    }
    this.song = song
    this.loopIndex = song.loops.length - 1
    this.engine.setMeter(song.tempo, song.beatsPerMeasure)
    this.showLoop()
  }

  async deleteSong(id) {
    const song = await store.getSong(id)
    if (!song) return
    const state = await store.getSyncState(id)
    const status = store.uploadStatus(song, state)
    const warning = status === 'uploaded'
      ? `The copy on the server stays in ${state.target}.`
      : 'Its latest recordings have not been uploaded and will be lost.'
    const ok = await this.hooks.confirm('Delete from this device?', `"${song.name}" will be removed from this device. ${warning}`, 'Delete')
    if (!ok) return
    await store.deleteSong(id)
    this.showList()
  }

  // ----- Loop view ---------------------------------------------------
  showLoop() {
    this.view = 'loop'
    this.lastPhase = null
    this.acquireWakeLock()
    const { song } = this
    const beatOptions = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
      .map(n => `<option value="${n}" ${n === song.beatsPerMeasure ? 'selected' : ''}>${n}</option>`).join('')
    const unitOptions = [2, 4, 8, 16]
      .map(n => `<option value="${n}" ${n === song.beatUnit ? 'selected' : ''}>${n}</option>`).join('')
    this.container.innerHTML = `
      <div class="looper">
        <div class="looper-header">
          <button class="btn btn-outline" data-action="back-to-list" data-nav>‹ Songs</button>
          <span class="looper-song-title">${escapeHTML(song.name)}</span>
          <button class="btn btn-outline" data-action="show-song" data-nav>Full song ›</button>
        </div>
        <div class="looper-settings">
          <div class="looper-tempo">
            <button class="btn btn-outline looper-icon-btn" data-action="tempo-down" data-meter aria-label="Slower">−</button>
            <label class="looper-tempo-value">
              <input type="number" id="looperTempo" class="form-input" min="${MIN_TEMPO}" max="${MAX_TEMPO}" value="${song.tempo}" data-meter aria-label="Tempo in BPM" />
              <span class="looper-muted">BPM</span>
            </label>
            <button class="btn btn-outline looper-icon-btn" data-action="tempo-up" data-meter aria-label="Faster">+</button>
          </div>
          <div class="looper-meter">
            <select id="looperBeats" class="form-input" data-meter aria-label="Beats per measure">${beatOptions}</select>
            <span>/</span>
            <select id="looperUnit" class="form-input" data-meter aria-label="Beat unit">${unitOptions}</select>
          </div>
          <button class="btn btn-outline looper-click-toggle" data-action="toggle-click"></button>
          ${this.timingButton()}
        </div>
        <p class="looper-muted looper-lock-note hidden" id="looperLockNote">Tempo and time signature are set once a song has audio.</p>
        <div class="looper-tabs" id="looperTabs"></div>
        <div class="looper-stage">
          <div class="looper-readout" id="looperReadout" aria-live="polite"></div>
          <div class="looper-beats" id="looperBeatDots"></div>
          <canvas class="looper-wave" id="looperWave"></canvas>
          <div class="looper-length hidden" id="looperLength">
            <p class="looper-muted" id="looperLengthText" role="status"></p>
            <div class="looper-length-buttons">
              <button class="btn btn-outline" data-action="length-bar-down" aria-label="Shorten the loop by one bar">− Bar</button>
              <button class="btn btn-outline" data-action="length-beat-down" aria-label="Shorten the loop by one beat">− Beat</button>
              <button class="btn btn-outline" data-action="length-beat-up" aria-label="Lengthen the loop by one beat">+ Beat</button>
              <button class="btn btn-outline" data-action="length-bar-up" aria-label="Lengthen the loop by one bar">+ Bar</button>
            </div>
          </div>
        </div>
        <div class="looper-transport">
          <button class="looper-main-btn" id="looperMain" data-action="main"></button>
          <div class="looper-transport-row">
            <button class="btn btn-outline looper-play-btn" id="looperPlay" data-action="play"></button>
            <button class="btn btn-outline looper-once" id="looperOnce" data-action="toggle-once" title="Overdubs stop recording by themselves at the end of the loop">Overdub once</button>
          </div>
        </div>
        <p class="looper-muted looper-hint">Wear headphones. On speakers, the mic also records the click and the loop.</p>
        <div class="looper-layers" id="looperLayers"></div>
      </div>`
    this.peaks = null
    this.renderTabs()
    this.renderLayers()
    this.renderControls()
  }

  renderTabs() {
    const tabs = this.container.querySelector('#looperTabs')
    if (!tabs) return
    const canAddNext = this.loop.beats || this.loopIndex < this.song.loops.length - 1
    tabs.innerHTML = this.song.loops.map((loop, index) => `
      <button class="looper-tab ${index === this.loopIndex ? 'active' : ''}" data-action="select-loop" data-index="${index}" data-nav>Loop ${loop.number}</button>
    `).join('') + `<button class="looper-tab looper-tab-next" data-action="next-loop" data-nav ${canAddNext ? '' : 'disabled'}>Next loop ›</button>`
  }

  renderLayers() {
    const box = this.container.querySelector('#looperLayers')
    if (!box) return
    const { layers } = this.loop
    const removable = this.loop.beats || this.song.loops.length > 1
    box.innerHTML = layers.map((layer, index) => `
      <div class="looper-layer">
        <span>Layer ${layer.number}${index === layers.length - 1 ? ' <span class="looper-muted">(latest)</span>' : ''}</span>
        <button class="btn btn-outline looper-icon-btn" data-action="delete-layer" data-id="${layer.id}" aria-label="Delete layer ${layer.number}">${icon('trash')}</button>
      </div>`).join('') + (removable
      ? `<button class="btn btn-outline looper-delete-loop" data-action="delete-loop" data-nav>Delete Loop ${this.loop.number}</button>`
      : '')
    this.peaks = null
  }

  renderControls() {
    if (this.view === 'song') return this.renderSongControls()
    const main = this.container.querySelector('#looperMain')
    if (this.view !== 'loop' || !main) return
    const phase = this.engine.phase
    const recordedLoop = Boolean(this.loop.beats)
    const labels = {
      countin: ['Cancel', 'counting'],
      recording: ['Stop & loop', 'recording'],
      overdub: ['Stop overdub', 'recording'],
    }
    const [text, state] = labels[phase] || (recordedLoop ? ['Overdub', 'ready'] : ['Record', 'ready'])
    main.textContent = text
    main.dataset.state = state

    const busy = phase === 'countin' || phase === 'recording' || phase === 'overdub'
    const play = this.container.querySelector('#looperPlay')
    const running = phase !== 'idle'
    play.innerHTML = running ? `${icon('stop')}Stop` : `${icon('play')}${recordedLoop ? 'Play loop' : 'Metronome'}`
    play.disabled = phase === 'countin' || phase === 'recording'

    this.renderLength(busy)
    const once = this.container.querySelector('#looperOnce')
    once.classList.toggle('hidden', !recordedLoop)
    once.setAttribute('aria-pressed', this.engine.overdubOnce)

    this.container.querySelectorAll('[data-nav]').forEach(el => {
      if (busy) el.disabled = true
      else if (el.dataset.action !== 'next-loop') el.disabled = false
    })
    if (!busy) this.renderTabs()
    const locked = this.locked
    this.container.querySelectorAll('[data-meter]').forEach(el => { el.disabled = locked || busy })
    this.container.querySelector('#looperLockNote').classList.toggle('hidden', !locked)
    this.renderClickToggle()
    this.renderDots()
  }

  renderLength(busy) {
    const { beats, layers } = this.loop
    this.container.querySelector('#looperLength').classList.toggle('hidden', !beats)
    if (!beats) return
    const bar = this.song.beatsPerMeasure
    const trimmed = Math.max(0, ...layers.map(layer => layer.beats || 0)) - beats
    this.container.querySelector('#looperLengthText').textContent = trimmed > 0
      ? `Length: ${this.describeLength(beats)}. ${this.describeLength(trimmed)} trimmed off the end; use + to bring it back.`
      : `Length: ${this.describeLength(beats)}. Trim the end here if you stopped late.`
    const steps = { 'bar-down': -bar, 'beat-down': -1, 'beat-up': 1, 'bar-up': bar }
    for (const [name, step] of Object.entries(steps)) {
      this.container.querySelector(`[data-action="length-${name}"]`).disabled =
        busy || beats + step < 1 || beats + step > MAX_LOOP_BEATS
    }
  }

  renderClickToggle() {
    const toggle = this.container.querySelector('[data-action="toggle-click"]')
    if (toggle) toggle.innerHTML = this.engine.clickEnabled ? `${icon('bell')}Click on` : `${icon('bell-off')}Click off`
  }

  renderDots() {
    const box = this.container.querySelector('#looperBeatDots')
    if (!box) return
    const count = this.song.beatsPerMeasure
    if (box.childElementCount !== count) {
      box.innerHTML = Array.from({ length: count }, (_, i) => `<span class="looper-dot ${i === 0 ? 'looper-dot-first' : ''}"></span>`).join('')
    }
  }

  // ----- Animation ---------------------------------------------------
  animate() {
    if (this.frame === null) return
    this.frame = requestAnimationFrame(() => this.animate())
    if (this.view === 'list' || this.view === 'timing') return
    const phase = this.engine.phase
    if (phase !== this.lastPhase) {
      this.lastPhase = phase
      this.renderControls()
    }
    if (this.view === 'loop') this.drawLoop(phase)
    else this.drawSong()
  }

  drawLoop(phase) {
    const readout = this.container.querySelector('#looperReadout')
    if (!readout) return
    const position = this.engine.position()
    const perMeasure = this.song.beatsPerMeasure
    let text = this.loop.beats ? this.describeLength(this.loop.beats) : 'Ready'
    let beatsIn = null
    if (position) {
      beatsIn = position.beats
      const measure = Math.floor(beatsIn / perMeasure) + 1
      const beat = Math.floor(beatsIn % perMeasure) + 1
      if (phase === 'countin') text = String(perMeasure - Math.floor(beatsIn))
      else if (phase === 'recording' && position.recording) text = `Bar ${measure} · Beat ${beat}`
      else text = `Bar ${measure} · Beat ${beat}`
    } else if (phase === 'idle') {
      beatsIn = null
    }
    if (readout.textContent !== text) readout.textContent = text
    readout.classList.toggle('looper-readout-count', phase === 'countin')
    readout.classList.toggle('looper-readout-rec', phase === 'recording' || phase === 'overdub')

    const dots = this.container.querySelectorAll('.looper-dot')
    const active = beatsIn === null ? -1 : Math.floor(beatsIn % perMeasure)
    dots.forEach((dot, index) => dot.classList.toggle('active', index === active))
    this.drawWave(position && position.loopId === this.loop.id ? position.beats : null)
  }

  describeLength(beats) {
    const perMeasure = this.song.beatsPerMeasure
    const bars = Math.floor(beats / perMeasure)
    const extra = beats % perMeasure
    const parts = []
    if (bars) parts.push(`${bars} bar${bars === 1 ? '' : 's'}`)
    if (extra) parts.push(`${extra} beat${extra === 1 ? '' : 's'}`)
    return parts.join(', ')
  }

  // Only the loop's length changes. Layers keep all their audio, so a trim can be undone.
  async changeLength(step) {
    const { song, loop } = this
    const beats = loop.beats + step
    if (!loop.beats || beats < 1 || beats > MAX_LOOP_BEATS) return
    // Layers from before loops could be resized are as long as the loop was.
    for (const layer of loop.layers) layer.beats ??= loop.beats
    loop.beats = beats
    if (this.engine.phase === 'playing') this.engine.play(loop.id, beats)
    this.renderControls()
    await this.saves
    await store.saveSong(song)
  }

  computePeaks(width) {
    const peaks = new Float32Array(width)
    for (const buffer of this.engine.layerBuffers(this.loop.id)) {
      const data = buffer.getChannelData(0)
      const step = framesForBeats(this.loop.beats, this.song.tempo, buffer.sampleRate) / width
      for (let x = 0; x < width; x++) {
        let peak = 0
        const end = Math.min(data.length, Math.ceil((x + 1) * step))
        const stride = Math.max(1, Math.floor(step / 32))
        for (let i = Math.floor(x * step); i < end; i += stride) {
          const value = Math.abs(data[i])
          if (value > peak) peak = value
        }
        peaks[x] += peak
      }
    }
    return peaks
  }

  drawWave(playheadBeats) {
    const canvas = this.container.querySelector('#looperWave')
    if (!canvas) return
    const scale = window.devicePixelRatio || 1
    const width = Math.round(canvas.clientWidth * scale)
    const height = Math.round(canvas.clientHeight * scale)
    if (!width || !height) return
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
      this.peaks = null
    }
    const ctx = canvas.getContext('2d')
    ctx.clearRect(0, 0, width, height)
    const { beats } = this.loop
    if (!beats) return
    const peaksFor = `${this.engine.layerBuffers(this.loop.id).length}/${beats}`
    if (!this.peaks || this.peaksFor !== peaksFor) {
      this.peaks = this.computePeaks(width)
      this.peaksFor = peaksFor
    }
    const style = getComputedStyle(this.container)
    for (let beat = 0; beat < beats; beat++) {
      const x = Math.round(beat / beats * width)
      ctx.fillStyle = style.getPropertyValue(beat % this.song.beatsPerMeasure === 0 ? '--muted' : '--active')
      ctx.fillRect(x, 0, Math.ceil(scale), height)
    }
    ctx.fillStyle = style.getPropertyValue('--kind-text')
    const middle = height / 2
    for (let x = 0; x < width; x++) {
      const bar = Math.min(1, this.peaks[x]) * middle
      if (bar > 0.5) ctx.fillRect(x, middle - bar, 1, bar * 2)
    }
    if (playheadBeats !== null) {
      ctx.fillStyle = style.getPropertyValue('--warning')
      ctx.fillRect(Math.round(playheadBeats / beats * width), 0, Math.ceil(2 * scale), height)
    }
  }

  // ----- Recording ---------------------------------------------------
  async pressMain() {
    const phase = this.engine.phase
    try {
      if (phase === 'countin') {
        if (this.engine.take) this.engine.cancelTake()
        else this.engine.stop()
      } else if (phase === 'recording') {
        const beats = this.engine.stopTake()
        this.loop.beats = beats
      } else if (phase === 'overdub') {
        this.engine.stopOverdub()
      } else {
        await this.engine.ensureMic()
        store.requestPersistence()
        this.recordingSong = this.song
        if (this.loop.beats) {
          this.engine.startOverdub(this.loop.id, this.loop.beats)
        } else {
          this.engine.startTake(this.loop.id)
        }
      }
    } catch (err) {
      this.hooks.toast(this.micErrorMessage(err))
    }
    this.renderControls()
  }

  micErrorMessage(err) {
    if (!navigator.mediaDevices) return 'The mic needs the secure (https) address for this app'
    if (err && err.name === 'NotAllowedError') return 'Microphone access is blocked. Allow it in your browser settings.'
    if (err && err.name === 'NotFoundError') return 'No microphone found on this device'
    return `Could not start recording: ${err && err.message}`
  }

  // Layers are saved the moment they finish, so a crash loses at most the
  // pass in progress.
  handleLayer({ loopId, layerId, samples, sampleRate, beats }) {
    const song = this.recordingSong
    const loop = song && song.loops.find(candidate => candidate.id === loopId)
    if (!loop) return
    // The loop may already have been trimmed while this layer was finishing.
    loop.beats = loop.beats || beats
    loop.layers.push({ id: layerId, number: loop.nextLayer++, sampleRate, beats })
    this.saves = this.saves.then(async () => {
      const blob = new Blob([encodeWav(samples, sampleRate)], { type: 'audio/wav' })
      await store.saveLayer(song, layerId, blob)
    }).catch(err => {
      this.hooks.toast(`Could not save that take: ${err.message}. This device may be out of storage.`)
    })
    if (this.song === song) {
      this.renderLayers()
      this.renderControls()
    }
  }

  async deleteLayer(layerId) {
    const { loop, song } = this
    const index = loop.layers.findIndex(layer => layer.id === layerId)
    if (index < 0) return
    const layer = loop.layers[index]
    const ok = await this.hooks.confirm('Delete layer?', `Layer ${layer.number} of Loop ${loop.number} will be deleted.`, 'Delete')
    if (!ok) return
    await this.saves
    loop.layers.splice(index, 1)
    this.engine.removeLayer(loop.id, layerId)
    // Deleting the last layer frees the loop to be re-recorded at any length.
    if (loop.layers.length === 0) {
      loop.beats = null
      loop.nextLayer = 1
      this.engine.stop()
    }
    await store.deleteLayers(song, [layerId])
    this.renderLayers()
    this.renderControls()
  }

  async togglePlay() {
    if (this.engine.phase !== 'idle') {
      this.engine.stop()
    } else {
      await this.engine.init()
      this.engine.play(this.loop.beats ? this.loop.id : null, this.loop.beats)
    }
    this.renderControls()
  }

  async selectLoop(index) {
    this.engine.stop()
    await this.saves
    this.loopIndex = index
    this.showLoop()
  }

  async nextLoop() {
    if (this.loopIndex === this.song.loops.length - 1) {
      this.song.loops.push(newLoop(this.song.nextLoop++))
      await this.saves
      await store.saveSong(this.song)
    }
    this.selectLoop(this.loopIndex + 1)
  }

  async deleteLoop(loop = this.loop) {
    const { song, loop: openLoop } = this
    if (loop.beats) {
      const count = loop.layers.length
      const ok = await this.hooks.confirm(
        `Delete Loop ${loop.number}?`,
        `Loop ${loop.number} and its ${count} layer${count === 1 ? '' : 's'} will be deleted from this song.`,
        'Delete',
      )
      if (!ok || this.song !== song) return
    }
    this.engine.stop()
    await this.saves
    const index = song.loops.indexOf(loop)
    if (index < 0) return
    song.loops.splice(index, 1)
    // Other loops keep their numbers, so their uploaded files keep their names.
    if (song.loops.length === 0) {
      song.loops.push(newLoop(1))
      song.nextLoop = 2
    }
    const layerIds = loop.layers.map(layer => layer.id)
    for (const id of layerIds) this.engine.removeLayer(loop.id, id)
    const openIndex = song.loops.indexOf(openLoop)
    this.loopIndex = openIndex >= 0 ? openIndex : Math.min(index, song.loops.length - 1)
    await store.deleteLayers(song, layerIds)
    if (this.song !== song) return
    if (this.view === 'song') this.renderSongView()
    else this.showLoop()
  }

  // Changes the order the song plays in. Loops keep their numbers, so their
  // uploaded files keep their names.
  async moveLoop(id, step) {
    const { song, loop: openLoop } = this
    const recorded = song.loops.filter(loop => loop.beats)
    const at = recorded.findIndex(loop => loop.id === id)
    const other = recorded[at + step]
    if (at < 0 || !other) return
    const from = song.loops.indexOf(recorded[at])
    const to = song.loops.indexOf(other)
    song.loops[from] = other
    song.loops[to] = recorded[at]
    this.loopIndex = song.loops.indexOf(openLoop)
    this.engine.stop()
    this.renderSongView()
    const row = this.container.querySelector(`[data-loop-row="${id}"]`)
    row.scrollIntoView({ block: 'nearest' })
    const button = row.querySelector(`[data-action="${step < 0 ? 'loop-up' : 'loop-down'}"]:not(:disabled)`)
    if (button) button.focus({ preventScroll: true })
    await this.saves
    await store.saveSong(song)
    this.refreshUpload()
  }

  // The copy has its own audio, so either one can be changed or deleted freely.
  async duplicateLoop(id) {
    const { song } = this
    const loop = song.loops.find(candidate => candidate.id === id)
    if (!loop) return
    this.engine.stop()
    await this.saves
    const copy = { ...loop, id: newId(), layers: loop.layers.map(layer => ({ ...layer, id: newId() })) }
    const audio = []
    try {
      for (const [i, layer] of loop.layers.entries()) {
        const blob = await store.getAudio(layer.id)
        if (!blob) throw new Error(`the audio for layer ${layer.number} is missing`)
        audio.push({ id: copy.layers[i].id, blob })
      }
    } catch (err) {
      this.hooks.toast(`Could not duplicate Loop ${loop.number}: ${err.message}`)
      return
    }
    if (this.song !== song || !song.loops.includes(loop)) return
    const openLoop = this.loop
    copy.number = song.nextLoop++
    song.loops.splice(song.loops.indexOf(loop) + 1, 0, copy)
    this.loopIndex = song.loops.indexOf(openLoop)
    loop.layers.forEach((layer, i) => this.engine.copyLayer(layer.id, copy.id, copy.layers[i].id))
    try {
      await store.saveLoopCopy(song, audio)
      this.hooks.toast(`Duplicated as Loop ${copy.number}`)
    } catch (err) {
      const current = this.song === song ? this.loop : null
      song.loops.splice(song.loops.indexOf(copy), 1)
      for (const layer of copy.layers) this.engine.removeLayer(copy.id, layer.id)
      if (current) this.loopIndex = Math.max(0, song.loops.indexOf(current))
      this.hooks.toast(`Could not duplicate Loop ${loop.number}: ${err.message}. This device may be out of storage.`)
    }
    if (this.song === song && this.view === 'song') this.renderSongView()
  }

  // ----- Recording delay ---------------------------------------------
  timingButton() {
    const { delayMs } = this.engine
    return `<button class="btn btn-outline" data-action="show-timing" data-nav>Sync timing${delayMs === null ? '' : ` · ${delayMs} ms`}</button>`
  }

  // Opened from the song list or from a loop, and goes back to the same place.
  showTiming() {
    this.engine.stop()
    this.acquireWakeLock()
    this.view = 'timing'
    this.timing.count = null
    this.container.innerHTML = `
      <div class="looper">
        <div class="looper-header">
          <button class="btn btn-outline" data-action="timing-back">‹ Back</button>
          <span class="looper-song-title">Sync timing</span>
        </div>
        <p class="looper-muted">Sound takes a moment to leave the phone and come back in through the mic, which makes recordings land late. Find the delay once and new recordings are moved back into place.</p>
        <div class="looper-delay">
          <button class="btn btn-outline looper-icon-btn" data-action="delay-down" aria-label="Lower by 5 milliseconds">−</button>
          <span id="looperDelay" role="status"></span>
          <button class="btn btn-outline looper-icon-btn" data-action="delay-up" aria-label="Raise by 5 milliseconds">+</button>
        </div>
        <section class="looper-upload">
          <h3>Measure it</h3>
          <p class="looper-muted">Turn the media volume up and keep the room quiet. You'll hear 8 short chirps. If you record with headphones, plug them in and hold one earbud right against the mic.</p>
          <button class="btn btn-primary" data-action="timing-measure">Measure</button>
          <p class="looper-muted" id="looperMeasureMessage" role="status"></p>
        </section>
        <section class="looper-upload">
          <h3>Or match it yourself</h3>
          <p class="looper-muted">Listen to four clicks, then say “1, 2, 3, 4” along with the next four. Clapping works too.</p>
          <button class="btn btn-outline" data-action="timing-count">Record 1, 2, 3, 4</button>
          <p class="looper-readout hidden" id="looperCount" role="status"></p>
          <div class="looper-match hidden" id="looperMatch">
            <p class="looper-muted" id="looperMatchHelp"></p>
            <canvas class="looper-wave looper-match-wave" id="looperMatchWave"></canvas>
            <button class="btn btn-outline" data-action="timing-play"></button>
          </div>
        </section>
        <p class="looper-muted">Headphones, Bluetooth and the phone's speaker all have different delays, so do this again when you switch.</p>
        <button class="btn btn-outline" data-action="timing-reset">Clear and use the phone's own guess</button>
      </div>`
    this.setUpMatchDrag(this.container.querySelector('#looperMatchWave'))
    this.renderDelay()
  }

  setDelay(ms) {
    if (ms === null) {
      localStorage.removeItem(DELAY_KEY)
      localStorage.removeItem(NUDGE_KEY)
      this.engine.latencyNudgeMs = 0
      this.engine.delayMs = null
    } else {
      this.engine.delayMs = Math.max(0, Math.min(MAX_DELAY_MS, Math.round(ms)))
      localStorage.setItem(DELAY_KEY, String(this.engine.delayMs))
    }
    this.renderDelay()
    if (this.timing.playing) this.timing.playCount(this.matchDelay())
  }

  // Where the count is drawn: the saved delay, or the phone's guess until there is one.
  matchDelay() {
    return Math.min(MAX_DELAY_MS, this.engine.roundTripLatency() * 1000)
  }

  renderDelay() {
    if (this.view !== 'timing') return
    const { delayMs } = this.engine
    this.container.querySelector('#looperDelay').textContent = delayMs === null ? 'Not measured yet' : `${delayMs} ms`
    for (const action of ['delay-down', 'delay-up', 'timing-reset']) {
      this.container.querySelector(`[data-action="${action}"]`).classList.toggle('hidden', delayMs === null)
    }
    this.drawMatch()
  }

  setTimingBusy(busy) {
    for (const action of ['timing-measure', 'timing-count', 'timing-reset', 'delay-down', 'delay-up']) {
      this.container.querySelector(`[data-action="${action}"]`).disabled = busy
    }
    if (busy) this.container.querySelector('#looperMatch').classList.add('hidden')
  }

  async measureDelay() {
    const message = this.container.querySelector('#looperMeasureMessage')
    this.setTimingBusy(true)
    message.textContent = 'Starting the mic…'
    let text = ''
    try {
      const result = await this.timing.measure(done => {
        message.textContent = `Listening… ${Math.round(done * 100)}%`
      })
      if (!result) return
      if (result.ms === null) {
        text = "The mic couldn't hear the chirps clearly. If you didn't hear them either, turn up the media volume and take the phone off silent. With headphones, hold an earbud closer to the mic. You can also match it yourself below."
      } else {
        this.setDelay(result.ms)
        text = `Measured ${result.ms} ms and saved. Try a recording.`
      }
    } catch (err) {
      text = this.micErrorMessage(err)
    }
    if (!message.isConnected) return
    message.textContent = text
    this.finishTiming()
  }

  async recordCount() {
    const readout = this.container.querySelector('#looperCount')
    this.setTimingBusy(true)
    readout.textContent = 'Get ready'
    readout.classList.remove('hidden')
    try {
      const recorded = await this.timing.recordCount(beat => {
        readout.textContent = beat < 0 ? `Listen… ${beat + COUNT_BEATS + 1}` : `Say “${beat}”`
        readout.classList.toggle('looper-readout-rec', beat > 0)
      })
      if (!recorded) return
    } catch (err) {
      this.hooks.toast(this.micErrorMessage(err))
    }
    if (!readout.isConnected) return
    readout.classList.add('hidden')
    readout.classList.remove('looper-readout-rec')
    this.finishTiming()
  }

  finishTiming() {
    this.setTimingBusy(false)
    const { count } = this.timing
    this.container.querySelector('#looperMatch').classList.toggle('hidden', !count)
    if (!count) return
    this.container.querySelector('#looperMatchHelp').textContent = count.peak < 0.002
      ? "That recording is almost silent. Check that the mic isn't covered and record again."
      : 'Drag the sound left or right until each number starts on its line. Play it to check: the click and your voice should land together.'
    this.renderCountPlay()
    this.drawMatch()
  }

  renderCountPlay() {
    const button = this.container.querySelector('[data-action="timing-play"]')
    button.innerHTML = this.timing.playing ? `${icon('stop')}Stop` : `${icon('play')}Play with click`
  }

  async toggleCountPlay() {
    if (this.timing.playing) this.timing.stopPlaying()
    else await this.timing.playCount(this.matchDelay())
    if (this.view === 'timing') this.renderCountPlay()
  }

  setUpMatchDrag(canvas) {
    let drag = null
    canvas.addEventListener('pointerdown', event => {
      drag = { x: event.clientX, delay: this.matchDelay() }
      canvas.setPointerCapture(event.pointerId)
    })
    canvas.addEventListener('pointermove', event => {
      if (!drag || event.clientX === drag.x) return
      const msPerPixel = this.timing.windowSeconds * 1000 / canvas.clientWidth
      this.setDelay(drag.delay - (event.clientX - drag.x) * msPerPixel)
    })
    for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, () => { drag = null })
  }

  drawMatch() {
    const canvas = this.container.querySelector('#looperMatchWave')
    if (!canvas || !this.timing.count || !canvas.clientWidth) return
    const scale = window.devicePixelRatio || 1
    const width = canvas.width = Math.round(canvas.clientWidth * scale)
    const height = canvas.height = Math.round(canvas.clientHeight * scale)
    const style = getComputedStyle(this.container)
    const ctx = canvas.getContext('2d')
    const top = 22 * scale
    const middle = (top + height) / 2
    ctx.fillStyle = style.getPropertyValue('--kind-text')
    this.timing.peaks(width, this.matchDelay()).forEach((peak, x) => {
      const bar = Math.max(scale / 2, peak * (height - top) / 2)
      ctx.fillRect(x, middle - bar, 1, bar * 2)
    })
    ctx.fillStyle = style.getPropertyValue('--warning')
    ctx.font = `700 ${14 * scale}px ${style.fontFamily}`
    ctx.textAlign = 'center'
    for (let beat = 0; beat < COUNT_BEATS; beat++) {
      const x = Math.round(this.timing.beatPosition(beat) * width)
      ctx.fillRect(x, top, Math.ceil(2 * scale), height - top)
      ctx.fillText(String(beat + 1), x + scale, 15 * scale)
    }
  }

  // ----- Tempo and time signature ------------------------------------
  async applyMeter(changes) {
    if (this.locked) return
    Object.assign(this.song, changes)
    this.engine.setMeter(this.song.tempo, this.song.beatsPerMeasure)
    await store.saveSong(this.song)
    const tempoInput = this.container.querySelector('#looperTempo')
    if (tempoInput) tempoInput.value = this.song.tempo
    // Keep an auditioning metronome in step with what was just picked.
    if (this.engine.phase === 'playing') this.engine.play(null, null)
    this.renderControls()
  }

  setTempo(value) {
    const tempo = Math.max(MIN_TEMPO, Math.min(MAX_TEMPO, Math.round(Number(value)) || this.song.tempo))
    this.applyMeter({ tempo })
  }

  // ----- Full song view ----------------------------------------------
  async showSongView() {
    this.engine.stop()
    await this.saves
    this.view = 'song'
    this.lastPhase = null
    this.picker = null
    this.uploadMessage = ''
    this.acquireWakeLock()
    this.syncState = await store.getSyncState(this.song.id)
    this.uploadDest = this.syncState.folder || localStorage.getItem(FOLDER_KEY) || DEFAULT_FOLDER
    this.renderSongView()
  }

  songSeconds() {
    return songDurationBeats(this.song) * beatDuration(this.song.tempo)
  }

  renderSongView() {
    const { song } = this
    const recorded = song.loops.filter(loop => loop.beats)
    const scrollTop = this.container.querySelector('.looper')?.scrollTop || 0
    const fixed = this.uploading ? 'disabled' : ''
    const rows = recorded.map((loop, index) => `
      <div class="looper-song-loop" data-loop-row="${loop.id}">
        <button class="looper-song-loop-name" data-action="edit-loop" data-id="${loop.id}">
          <span>Loop ${loop.number}</span>
          <span class="looper-muted">${this.describeLength(loop.beats)} · ${loop.layers.length} layer${loop.layers.length === 1 ? '' : 's'}</span>
        </button>
        <div class="looper-repeats">
          <button class="btn btn-outline looper-icon-btn" data-action="repeat-down" data-id="${loop.id}" aria-label="Fewer repeats of Loop ${loop.number}" ${loop.repeats <= 1 ? 'disabled' : ''}>−</button>
          <span class="looper-repeat-count">×${loop.repeats}</span>
          <button class="btn btn-outline looper-icon-btn" data-action="repeat-up" data-id="${loop.id}" aria-label="More repeats of Loop ${loop.number}" ${loop.repeats >= MAX_REPEATS ? 'disabled' : ''}>+</button>
        </div>
        <div class="looper-loop-actions">
          <button class="btn looper-icon-btn" data-action="loop-up" data-id="${loop.id}" title="Move earlier" aria-label="Move Loop ${loop.number} earlier" ${index === 0 ? 'disabled' : fixed}>${icon('up')}</button>
          <button class="btn looper-icon-btn" data-action="loop-down" data-id="${loop.id}" title="Move later" aria-label="Move Loop ${loop.number} later" ${index === recorded.length - 1 ? 'disabled' : fixed}>${icon('down')}</button>
          <button class="btn" data-action="duplicate-loop" data-id="${loop.id}" aria-label="Duplicate Loop ${loop.number}" ${fixed}>${icon('copy')}Duplicate</button>
          <button class="btn looper-icon-btn" data-action="delete-song-loop" data-id="${loop.id}" title="Delete" aria-label="Delete Loop ${loop.number}" ${fixed}>${icon('trash')}</button>
        </div>
        <div class="looper-loop-progress"><span data-loop-progress="${loop.id}"></span></div>
      </div>`).join('')
    this.container.innerHTML = `
      <div class="looper">
        <div class="looper-header">
          <button class="btn btn-outline" data-action="back-to-loop">‹ Loops</button>
          <span class="looper-song-title">${escapeHTML(song.name)}</span>
          <span class="looper-muted">${song.tempo} BPM · ${song.beatsPerMeasure}/${song.beatUnit}</span>
        </div>
        ${recorded.length === 0
          ? '<p class="looper-muted looper-empty">Record a loop first, then arrange the song here.</p>'
          : `<div class="looper-song-actions">
               <button class="btn btn-primary looper-song-play" id="looperSongPlay" data-action="song-play"></button>
               <button class="btn btn-outline looper-click-toggle" data-action="toggle-click"></button>
             </div>
             <p class="looper-muted looper-total">Total ${formatTime(this.songSeconds())}</p>
             <div class="looper-song-loops">${rows}</div>
             ${this.uploadHTML()}`}
      </div>`
    this.container.querySelector('.looper').scrollTop = scrollTop
    this.renderSongControls()
  }

  // The upload status depends on the saved revision, so it's redrawn after a save.
  refreshUpload() {
    const section = this.view === 'song' && this.container.querySelector('.looper-upload')
    if (section) section.outerHTML = this.uploadHTML()
  }

  uploadHTML() {
    const status = store.uploadStatus(this.song, this.syncState)
    const destination = targetFolder(this.uploadDest, this.song)
    return `
      <section class="looper-upload">
        <h3>Upload to server</h3>
        <p class="looper-status looper-status-${status}">${STATUS_LABELS[status]}</p>
        <p class="looper-muted">Save to</p>
        <p class="looper-destination">${escapeHTML(destination)}</p>
        ${this.picker ? this.pickerHTML() : `
          <div class="looper-upload-actions">
            <button class="btn btn-outline" data-action="pick-folder" ${this.uploading ? 'disabled' : ''}>Change folder</button>
            <button class="btn btn-primary" data-action="upload" ${this.uploading ? 'disabled' : ''}>${this.uploading ? 'Uploading…' : `${icon('upload')}Upload`}</button>
          </div>`}
        <p class="looper-muted" id="looperUploadMessage" role="status">${escapeHTML(this.uploadMessage || '')}</p>
      </section>`
  }

  pickerHTML() {
    const { path, folders, loading } = this.picker
    const list = loading
      ? '<p class="looper-muted">Loading…</p>'
      : folders.map(folder => `<button class="looper-folder" data-action="picker-open" data-path="${escapeHTML(folder.path)}">${icon('folder')}${escapeHTML(folder.name)}</button>`).join('')
        || '<p class="looper-muted">No folders here yet.</p>'
    return `
      <div class="looper-picker">
        <div class="looper-picker-path">
          <button class="btn btn-outline looper-icon-btn" data-action="picker-up" aria-label="Up one folder" ${path === '/' ? 'disabled' : ''}>${icon('up')}</button>
          <span>${escapeHTML(path)}</span>
        </div>
        <div class="looper-folder-list">${list}</div>
        <form class="looper-new-song" data-form="new-folder">
          <input class="form-input" id="looperNewFolder" placeholder="New folder name" maxlength="80" aria-label="New folder name" />
          <button class="btn btn-outline" type="submit">Create</button>
        </form>
        <div class="looper-upload-actions">
          <button class="btn btn-outline" data-action="picker-cancel">Cancel</button>
          <button class="btn btn-primary" data-action="picker-choose">Use this folder</button>
        </div>
      </div>`
  }

  renderSongControls() {
    const play = this.container.querySelector('#looperSongPlay')
    if (play) play.innerHTML = this.engine.phase === 'idle' ? `${icon('play')}Play full song` : `${icon('stop')}Stop`
    this.renderClickToggle()
  }

  drawSong() {
    const position = this.engine.position()
    this.container.querySelectorAll('[data-loop-row]').forEach(row => {
      const id = row.dataset.loopRow
      const current = Boolean(position && position.loopId === id)
      row.classList.toggle('active', current)
      const bar = row.querySelector('[data-loop-progress]')
      bar.style.width = current ? `${Math.min(100, position.beats / position.totalBeats * 100)}%` : '0'
    })
  }

  async toggleSongPlay() {
    if (this.engine.phase !== 'idle') {
      this.engine.stop()
    } else {
      await this.engine.init()
      this.engine.playSong(expandArrangement(this.song))
    }
    this.renderSongControls()
  }

  async changeRepeats(id, delta) {
    const loop = this.song.loops.find(candidate => candidate.id === id)
    if (!loop) return
    const repeats = Math.max(1, Math.min(MAX_REPEATS, loop.repeats + delta))
    if (repeats === loop.repeats) return
    loop.repeats = repeats
    // The arrangement is fixed when playback starts, so start over from a stop.
    this.engine.stop()
    await store.saveSong(this.song)
    this.renderSongView()
  }

  // ----- Upload ------------------------------------------------------
  setUploadMessage(text) {
    this.uploadMessage = text
    const el = this.container.querySelector('#looperUploadMessage')
    if (el) el.textContent = text
  }

  // Returns true when the server can be used. Otherwise explains why not.
  async connect() {
    const result = await this.hooks.connect()
    if (result === 'offline') {
      this.setUploadMessage("Can't reach the server right now. Your song is safe on this device, so try again once you're connected.")
    } else if (result === 'login') {
      this.setUploadMessage('Log in, then tap again.')
    } else {
      this.setUploadMessage('')
    }
    return result === 'ok'
  }

  async openPicker(path) {
    this.picker = { path, folders: [], loading: true }
    this.renderSongView()
    try {
      const { files } = await api.listFiles(path)
      if (!this.picker) return
      const folders = files.filter(file => file.isDirectory).sort((a, b) => a.name.localeCompare(b.name))
      this.picker = { path, folders, loading: false }
    } catch (err) {
      this.picker = null
      this.setUploadMessage(`Could not list folders: ${err.message}`)
    }
    this.renderSongView()
  }

  async pickFolder() {
    if (!await this.connect()) return
    try {
      this.openPicker(await this.nearestExistingFolder(this.uploadDest))
    } catch (err) {
      this.setUploadMessage(`Could not list folders: ${err.message}`)
    }
  }

  // The server lists a missing folder as empty, so check each level by name.
  async nearestExistingFolder(path) {
    let current = '/'
    for (const name of path.split('/').filter(Boolean)) {
      const { files } = await api.listFiles(current)
      const match = files.find(file => file.isDirectory && file.name === name)
      if (!match) break
      current = match.path
    }
    return current
  }

  async createPickerFolder() {
    const input = this.container.querySelector('#looperNewFolder')
    const name = input.value.trim()
    if (!name || !this.picker) return
    const path = `${this.picker.path.replace(/\/+$/, '')}/${safeName(name)}`
    try {
      await api.createFolder(path)
      this.openPicker(path)
    } catch (err) {
      this.setUploadMessage(`Could not create the folder: ${err.message}`)
    }
  }

  async chooseFolder() {
    this.uploadDest = this.picker.path
    this.picker = null
    localStorage.setItem(FOLDER_KEY, this.uploadDest)
    this.syncState.folder = this.uploadDest
    await store.saveSyncState(this.syncState)
    this.renderSongView()
  }

  async upload() {
    if (this.uploading) return
    const { song } = this
    this.engine.stop()
    await this.saves
    if (!await this.connect()) return
    if (await targetConflicts(song, this.uploadDest, this.syncState)) {
      const target = targetFolder(this.uploadDest, song)
      const ok = await this.hooks.confirm('Folder already exists', `${target} is already on the server. Files with matching names will be replaced.`, 'Upload anyway')
      if (!ok) return
    }
    this.uploading = true
    this.uploadMessage = 'Preparing…'
    this.renderSongView()
    try {
      const target = await uploadSong(song, this.uploadDest, (done, total) => {
        this.setUploadMessage(`Uploading file ${done + 1} of ${total}…`)
      })
      localStorage.setItem(FOLDER_KEY, this.uploadDest)
      this.uploadMessage = `Uploaded to ${target}`
      this.hooks.onUploaded()
    } catch (err) {
      this.uploadMessage = `Upload stopped: ${err.message}. Tap Upload to carry on from where it stopped.`
    }
    this.uploading = false
    this.syncState = await store.getSyncState(song.id)
    if (this.view === 'song') this.renderSongView()
  }

  // ----- Events ------------------------------------------------------
  handleClick(event) {
    const target = event.target.closest('[data-action]')
    if (!target || target.disabled) return
    const { action, id, index, path } = target.dataset
    const handlers = {
      'open-song': () => this.openSong(id),
      'delete-song': () => this.deleteSong(id),
      'back-to-list': () => this.showList(),
      'show-song': () => this.showSongView(),
      'back-to-loop': () => { this.engine.stop(); this.showLoop() },
      'edit-loop': () => {
        this.engine.stop()
        this.loopIndex = this.song.loops.findIndex(loop => loop.id === id)
        this.showLoop()
      },
      'main': () => this.pressMain(),
      'play': () => this.togglePlay(),
      'select-loop': () => this.selectLoop(Number(index)),
      'next-loop': () => this.nextLoop(),
      'delete-loop': () => this.deleteLoop(),
      'delete-song-loop': () => this.deleteLoop(this.song.loops.find(loop => loop.id === id)),
      'duplicate-loop': () => this.duplicateLoop(id),
      'loop-up': () => this.moveLoop(id, -1),
      'loop-down': () => this.moveLoop(id, 1),
      'delete-layer': () => this.deleteLayer(id),
      'tempo-down': () => this.setTempo(this.song.tempo - 1),
      'tempo-up': () => this.setTempo(this.song.tempo + 1),
      'toggle-click': () => {
        this.engine.setClickEnabled(!this.engine.clickEnabled)
        this.renderClickToggle()
      },
      'length-bar-down': () => this.changeLength(-this.song.beatsPerMeasure),
      'length-beat-down': () => this.changeLength(-1),
      'length-beat-up': () => this.changeLength(1),
      'length-bar-up': () => this.changeLength(this.song.beatsPerMeasure),
      'toggle-once': () => {
        this.engine.overdubOnce = !this.engine.overdubOnce
        localStorage.setItem(ONCE_KEY, this.engine.overdubOnce ? 'on' : 'off')
        this.renderControls()
      },
      'show-timing': () => this.showTiming(),
      'timing-back': () => { this.timing.stop(); this.song ? this.showLoop() : this.showList() },
      'timing-measure': () => this.measureDelay(),
      'timing-count': () => this.recordCount(),
      'timing-play': () => this.toggleCountPlay(),
      'timing-reset': () => this.setDelay(null),
      'delay-down': () => this.setDelay(this.engine.delayMs - 5),
      'delay-up': () => this.setDelay(this.engine.delayMs + 5),
      'song-play': () => this.toggleSongPlay(),
      'repeat-down': () => this.changeRepeats(id, -1),
      'repeat-up': () => this.changeRepeats(id, 1),
      'upload': () => this.upload(),
      'pick-folder': () => this.pickFolder(),
      'picker-open': () => this.openPicker(path),
      'picker-up': () => this.openPicker(this.picker.path.replace(/\/[^/]*$/, '') || '/'),
      'picker-cancel': () => { this.picker = null; this.renderSongView() },
      'picker-choose': () => this.chooseFolder(),
    }
    if (handlers[action]) handlers[action]()
  }

  handleSubmit(event) {
    event.preventDefault()
    if (event.target.dataset.form === 'new-song') this.createSong()
    else if (event.target.dataset.form === 'new-folder') this.createPickerFolder()
  }

  handleChange(event) {
    const { id, value } = event.target
    if (id === 'looperTempo') this.setTempo(value)
    else if (id === 'looperBeats') this.applyMeter({ beatsPerMeasure: Number(value) })
    else if (id === 'looperUnit') this.applyMeter({ beatUnit: Number(value) })
  }
}
