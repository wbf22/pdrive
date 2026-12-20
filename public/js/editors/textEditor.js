/**
 * Plain Text / Code Editor with Line Numbers
 */
import { initWrapToggle, wrapButton } from './wrapToggle.js';

export class TextEditor {
  constructor(container, onSave) {
    this.container = container;
    this.onSave = onSave;
  }

  render(textContent) {
    this.container.innerHTML = `
      <div class="text-editor-wrapper">
        <div class="toolbar">
          <span class="toolbar-note" id="editorStats"></span>
          <div class="tool-end">${wrapButton()}<button class="btn btn-primary btn-sm" id="textSaveBtn">Save</button></div>
        </div>
        <div class="editor-main">
          <div class="line-numbers" id="lineNumbers">1</div>
          <textarea class="code-textarea" id="codeArea" spellcheck="false">${this.escapeHTML(textContent)}</textarea>
          <div class="line-measure" id="lineMeasure" aria-hidden="true"></div>
        </div>
      </div>
    `;

    this.textarea = this.container.querySelector('#codeArea');
    this.lineNumbers = this.container.querySelector('#lineNumbers');
    this.stats = this.container.querySelector('#editorStats');
    this.measure = this.container.querySelector('#lineMeasure');

    // Sync scroll & line numbers
    this.textarea.addEventListener('input', () => {
      this.updateLineNumbers();
      this.updateStats();
    });

    this.textarea.addEventListener('scroll', () => {
      this.lineNumbers.scrollTop = this.textarea.scrollTop;
    });

    // Handle Tab key in code editor
    this.textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = this.textarea.selectionStart;
        const end = this.textarea.selectionEnd;

        this.textarea.value = this.textarea.value.substring(0, start) + '  ' + this.textarea.value.substring(end);
        this.textarea.selectionStart = this.textarea.selectionEnd = start + 2;
        this.updateLineNumbers();
        this.updateStats();
      }
    });

    this.container.querySelector('#textSaveBtn').addEventListener('click', () => this.save());

    initWrapToggle({
      wrapper: this.container.querySelector('.text-editor-wrapper'),
      textarea: this.textarea,
      key: 'pdrive_wrap_text',
      initial: false,
      onChange: (on) => {
        this.wrap = on;
        this.updateLineNumbers();
      },
    });
    this.updateStats();

    // A new width wraps lines in new places.
    new ResizeObserver(() => {
      if (this.wrap) this.updateLineNumbers();
    }).observe(this.textarea);
  }

  /** Save handled by the host app (also bound to Ctrl+S). */
  save() {
    if (this.onSave) this.onSave(this.textarea.value);
  }

  updateLineNumbers() {
    const lines = this.textarea.value.split('\n');
    if (this.wrap) {
      this.updateWrappedNumbers(lines);
    } else {
      this.measured = null;
      this.lineNumbers.innerHTML = lines.map((_, i) => `${i + 1}<br>`).join('');
    }
    this.lineNumbers.scrollTop = this.textarea.scrollTop;
  }

  /**
   * Give each number the height of its wrapped line, found by laying the line
   * out in a hidden copy. Only lines that changed are measured, so typing stays
   * quick in long files.
   */
  updateWrappedNumbers(lines) {
    const width = this.textarea.clientWidth;
    const fresh = !this.measured || this.measured.width !== width;
    const old = fresh ? { lines: [], heights: [] } : this.measured;

    const shorter = Math.min(lines.length, old.lines.length);
    let start = 0;
    while (start < shorter && lines[start] === old.lines[start]) start++;
    let same = 0;
    while (same < shorter - start && lines[lines.length - 1 - same] === old.lines[old.lines.length - 1 - same]) same++;

    this.measure.style.width = `${width}px`;
    this.measure.innerHTML = lines.slice(start, lines.length - same)
      .map(line => `<div>${this.escapeHTML(line) || '&#8203;'}</div>`).join('');
    const heights = old.heights.slice(0, start).concat(
      Array.from(this.measure.children, el => el.getBoundingClientRect().height),
      old.heights.slice(old.heights.length - same)
    );
    this.measure.textContent = '';

    if (fresh) {
      this.lineNumbers.innerHTML = heights.map((h, i) => `<div style="height:${h}px">${i + 1}</div>`).join('');
    } else {
      const rows = this.lineNumbers.children;
      while (rows.length > heights.length) this.lineNumbers.lastChild.remove();
      for (let i = start; i < heights.length; i++) {
        if (i >= old.heights.length) {
          const row = document.createElement('div');
          row.textContent = i + 1;
          row.style.height = `${heights[i]}px`;
          this.lineNumbers.append(row);
        } else if (heights[i] !== old.heights[i]) {
          rows[i].style.height = `${heights[i]}px`;
        }
      }
    }
    this.measured = { width, lines, heights };
  }

  updateStats() {
    const text = this.textarea.value;
    const lines = text.split('\n').length;
    const chars = text.length;
    this.stats.textContent = `${lines} ${lines === 1 ? 'line' : 'lines'}, ${chars} ${chars === 1 ? 'character' : 'characters'}`;
  }

  escapeHTML(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }
}
