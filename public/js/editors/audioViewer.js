import { downloadFile } from '../fileStore.js'

const MIME_TYPES = { wav: 'audio/wav', mp3: 'audio/mpeg', flac: 'audio/flac', ogg: 'audio/ogg', m4a: 'audio/mp4' }

export const AUDIO_EXTENSIONS = Object.keys(MIME_TYPES)

export class AudioViewer {
  constructor(container) {
    this.container = container
    this.url = null
  }

  async render(filePath) {
    const name = filePath.split('/').pop()
    const ext = name.split('.').pop().toLowerCase()
    const response = await downloadFile(filePath)
    const blob = new Blob([await response.arrayBuffer()], { type: MIME_TYPES[ext] })
    this.url = URL.createObjectURL(blob)
    this.container.innerHTML = '<div class="audio-viewer"><h3></h3><audio controls></audio></div>'
    this.container.querySelector('h3').textContent = name
    this.container.querySelector('audio').src = this.url
  }

  destroy() {
    if (this.url) URL.revokeObjectURL(this.url)
    this.url = null
  }
}
