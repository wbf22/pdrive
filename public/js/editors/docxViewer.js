import { icon } from '../icons.js';
import { downloadFile, base64ToArrayBuffer } from '../fileStore.js';
import { initFullscreenButton } from '../fullscreen.js';
import { loadScript } from '../lazyLoad.js';

export class DocxViewer {
  constructor(container, onSave) {
    this.container = container;
    this.onSave = onSave;
    this.filePath = '';
  }

  async render(filePath, base64Content = null) {
    this.filePath = filePath;

    this.container.innerHTML = `
      <div class="docx-viewer-wrapper">
        <div class="toolbar">
          <span class="toolbar-note">View only</span>
          <div class="tool-end">
            <button class="btn btn-sm" id="docxFullscreenBtn" title="Full screen" aria-label="Full screen">${icon('expand')}</button>
            <button class="btn btn-sm" id="docxDownloadBtn" title="Download" aria-label="Download">${icon('download')}</button>
          </div>
        </div>
        <div class="docx-loading" id="docxLoading">Loading DOCX…</div>
        <div class="docx-content" id="docxContent"></div>
      </div>
    `;

    this._detachFs = initFullscreenButton(
      this.container.querySelector('#docxFullscreenBtn'),
      this.container.querySelector('.docx-viewer-wrapper')
    );

    try {
      const [arrayBuffer] = await Promise.all([
        (async () => {
          if (base64Content) return base64ToArrayBuffer(base64Content)
          return downloadFile(filePath).then(r => r.arrayBuffer())
        })(),
        loadScript('/lib/mammoth.browser.min.js'),
      ]);

      const result = await mammoth.convertToHtml({
        arrayBuffer: arrayBuffer,
        styleMap: [
          "p[style-name='Title'] => h1:fresh",
          "p[style-name='Heading 1'] => h1:fresh",
          "p[style-name='Heading 2'] => h2:fresh",
          "p[style-name='Heading 3'] => h3:fresh",
          "p[style-name='Heading 4'] => h4:fresh",
          "r[style-name='Strong'] => strong",
          "r[style-name='Emphasis'] => em",
        ]
      });

      document.getElementById('docxLoading').style.display = 'none';

      const contentEl = document.getElementById('docxContent');
      contentEl.innerHTML = result.value;

      if (result.messages.length > 0) {
        console.warn('DOCX conversion messages:', result.messages);
      }

      document.getElementById('docxDownloadBtn').addEventListener('click', () => this.onDownload());
    } catch (err) {
      const el = document.getElementById('docxLoading');
      el.textContent = 'Failed to load DOCX: ' + err.message;
      el.style.color = 'var(--danger)';
    }
  }

  async onDownload() {
    try {
      const response = await downloadFile(this.filePath);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = this.filePath.split('/').pop() || 'document.docx';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (err) {
      console.error('Download failed:', err);
    }
  }

  save() {
    // DOCX viewer is read-only
  }

  escapeHTML(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }
}
