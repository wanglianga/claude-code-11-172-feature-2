// 中央状态仓库（业务合同，详见 README）：
// 1. inactive 失联不等于 released，台账与客户端席位都保留；仅接受 released 修订才回收席位。
// 2. 通知按 epoch 单调生效：低版本/同版本冲突一律拒绝，旧状态不得覆盖新状态。
// 3. 筛选只计算可见集合，绝不修改台账与席位。
// 中文展示文案放在 index.html 的内联 JSON（不计入脚本传输预算），本模块只存英文状态码。
export const RELEASED = 'released';

export class SeatStore {
  constructor(inv) {
    this.devices = new Map();
    this.clientSeats = new Map();
    for (const [id, st] of inv) {
      this.devices.set(id, { id, state: st, epoch: 0, updatedAt: 0 });
      this.clientSeats.set(id, st);
    }
    this.order = inv.map(([id]) => id);
    this.selectedId = null;
    this.filterText = '';
    this.stateFilter = 'all';
    this.revisionLog = []; // {at,id,state,epoch,accepted,reason}
    this._listeners = new Set();
  }

  subscribe(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _emit() {
    for (const fn of this._listeners) fn();
  }

  select(id) {
    if (this.devices.has(id)) {
      this.selectedId = id;
      this._emit();
    }
  }

  setFilterText(t) {
    this.filterText = t;
    this._emit();
  }

  setStateFilter(v) {
    this.stateFilter = v;
    this._emit();
  }

  // 仅计算可见集合，不触碰任何实际席位数据
  visibleIds() {
    const k = this.filterText.trim().toUpperCase();
    return this.order.filter((id) => {
      const d = this.devices.get(id);
      return (this.stateFilter === 'all' || d.state === this.stateFilter) && (!k || id.includes(k));
    });
  }

  get(id) {
    return this.devices.get(id);
  }

  get selected() {
    return this.selectedId ? this.devices.get(this.selectedId) : null;
  }

  // 版本化修订：返回 {accepted, reason}
  applyNotification(u, now = Date.now()) {
    const cur = this.devices.get(u.id);
    const e = { at: now, id: u.id, state: u.state, epoch: u.epoch, accepted: false, reason: '' };
    if (!cur) e.reason = 'unknown-device';
    else if (u.epoch < cur.epoch) e.reason = 'stale-epoch'; // 逆序旧版本
    else if (u.epoch === cur.epoch) e.reason = cur.state === u.state ? 'duplicate-epoch' : 'conflict-same-epoch';
    else {
      cur.state = u.state;
      cur.epoch = u.epoch;
      cur.updatedAt = now;
      this.clientSeats.set(u.id, u.state); // 客户端席位只跟随被接受的确认修订
      e.accepted = true;
      e.reason = 'accepted';
    }
    this.revisionLog.unshift(e);
    this._emit();
    return e;
  }

  // released 之外都仍占用席位（含 inactive 失联）
  seatStats() {
    let occupied = 0, released = 0, offline = 0;
    for (const st of this.clientSeats.values()) {
      if (st === RELEASED) released += 1;
      else {
        occupied += 1;
        if (st === 'inactive') offline += 1;
      }
    }
    return { total: this.clientSeats.size, occupied, released, offline };
  }
}
