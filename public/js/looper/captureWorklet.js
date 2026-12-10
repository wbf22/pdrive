// Runs on the audio thread. Forwards mic samples tagged with the context frame
// they arrived on, which is what lets takes line up exactly with the metronome.
const BATCH_FRAMES = 2048

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.batch = new Float32Array(BATCH_FRAMES)
    this.filled = 0
    this.batchFrame = 0
  }

  process(inputs) {
    const channels = inputs[0]
    if (!channels || channels.length === 0) return true
    const length = channels[0].length
    for (let i = 0; i < length; i++) {
      if (this.filled === 0) this.batchFrame = currentFrame + i
      let sum = 0
      for (let c = 0; c < channels.length; c++) sum += channels[c][i]
      this.batch[this.filled++] = sum / channels.length
      if (this.filled === BATCH_FRAMES) {
        this.port.postMessage({ frame: this.batchFrame, samples: this.batch }, [this.batch.buffer])
        this.batch = new Float32Array(BATCH_FRAMES)
        this.filled = 0
      }
    }
    return true
  }
}

registerProcessor('looper-capture', CaptureProcessor)
