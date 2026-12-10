import { icon } from './icons.js'

// Each kind has a colour (.k-<kind> in styles.css) and an icon of the same name.
const KINDS = {
  sheet: ['csv'],
  note: ['md'],
  image: ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico'],
  pdf: ['pdf'],
  doc: ['docx'],
  audio: ['wav', 'mp3', 'flac', 'ogg', 'm4a'],
  code: ['js', 'ts', 'json', 'html', 'css', 'py', 'sh', 'xml', 'yaml', 'yml', 'toml', 'c', 'cpp', 'h', 'java', 'go', 'rs', 'sql'],
}

const BY_EXTENSION = {}
for (const [kind, extensions] of Object.entries(KINDS)) {
  for (const ext of extensions) BY_EXTENSION[ext] = kind
}

export function fileKind(name) {
  return BY_EXTENSION[String(name).split('.').pop().toLowerCase()] || 'file'
}

// A small coloured sheet of paper with the kind's icon on it.
export function sheetIcon(name) {
  const kind = fileKind(name)
  return `<span class="sheet k-${kind}">${icon(kind)}</span>`
}
