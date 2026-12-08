// Fixed-height virtual scroll with a row-node pool. Off-screen devices are never in the DOM
// (a single spacer div carries the full height); scrolled-out rows return to the pool for reuse,
// so scrolling all 2400 devices only ever creates one window's worth of nodes.
// Public names kept stable for browser measurements: domRowCount / cumulativeCreated / poolSize.
export const ROW_HEIGHT = 40;
const BUFFER = 8;

export class VirtualList {
  constructor(container, renderRow) {
    this.container = container;
    this.renderRow = renderRow;
    this.ids = [];
    this.rows = new Map(); // index -> row node
    this.pool = [];
    this.totalCreated = 0;
    this._raf = 0;
    this.spacer = document.createElement('div');
    this.spacer.className = 'vl-spacer';
    this.spacer.style.cssText = 'position:relative;width:100%';
    container.replaceChildren(this.spacer);
    container.addEventListener('scroll', () => this._scheduleRender(), { passive: true });
    window.addEventListener('resize', () => this._scheduleRender());
  }

  setItems(ids) {
    this.ids = ids;
    this.spacer.style.height = `${ids.length * ROW_HEIGHT}px`;
    for (const el of this.rows.values()) this._release(el);
    this.rows.clear();
    this.container.scrollTop = 0;
    this._renderWindow();
  }

  get domRowCount() { return this.rows.size; }
  get cumulativeCreated() { return this.totalCreated; }
  get poolSize() { return this.pool.length; }

  scrollToIndex(index, block = 'start') {
    const i = Math.max(0, Math.min(index, this.ids.length - 1));
    let top = i * ROW_HEIGHT;
    if (block === 'end') top = (i + 1) * ROW_HEIGHT - this.container.clientHeight;
    else if (block === 'center') top = i * ROW_HEIGHT - (this.container.clientHeight - ROW_HEIGHT) / 2;
    this.container.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
    this._renderWindow();
  }

  scrollByPixels(px) {
    this.container.scrollBy({ top: px, behavior: 'auto' });
    this._renderWindow();
  }

  // Refresh only the visible window's content (selection/state change); no full rebuild.
  refresh() {
    for (const [i, el] of this.rows) this.renderRow(el, this.ids[i], i);
  }

  _release(el) {
    el.remove();
    if (this.pool.length < 60) this.pool.push(el);
  }

  _acquire(i) {
    const el = this.pool.pop() || (() => {
      const n = document.createElement('div');
      n.className = 'device';
      n.style.cssText = 'position:absolute;width:100%';
      this.totalCreated += 1;
      return n;
    })();
    el.style.top = `${i * ROW_HEIGHT}px`;
    el.style.height = `${ROW_HEIGHT}px`;
    this.spacer.append(el);
    return el;
  }

  _scheduleRender() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = 0;
      this._renderWindow();
    });
  }

  _renderWindow() {
    if (!this.ids.length) {
      for (const el of this.rows.values()) this._release(el);
      this.rows.clear();
      return;
    }
    const { scrollTop, clientHeight } = this.container;
    const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - BUFFER);
    const last = Math.min(this.ids.length, Math.ceil((scrollTop + clientHeight) / ROW_HEIGHT) + BUFFER);
    for (const [i, el] of this.rows) {
      if (i < first || i >= last) {
        this._release(el);
        this.rows.delete(i);
      }
    }
    for (let i = first; i < last; i += 1) {
      let el = this.rows.get(i);
      if (!el) {
        el = this._acquire(i);
        this.rows.set(i, el);
      }
      this.renderRow(el, this.ids[i], i);
    }
  }
}
