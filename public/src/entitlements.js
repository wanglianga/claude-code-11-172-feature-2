// Advanced-export entitlement store (D1/D2, in-memory local sim). Rules:
// 1. Base seats are always 1: grant/cancel never touch them, so basic editing is never affected.
// 2. `granted` is independent of base seats; only granted devices may export, and cancel immediately
//    revokes the permission plus every unclaimed token issued for that device.
// 3. Each export mints a one-time claim token; after cancel its claim() must fail, and the UI also
//    revokes the blob: URL so the old claim entry dies at the same time.
export class Entitlements {
  constructor(ids) {
    this.ids = ids.slice();
    this.seats = Object.fromEntries(ids.map((id) => [id, 1])); // base seats, always 1
    this.granted = Object.fromEntries(ids.map((id) => [id, false]));
    this.titles = Object.fromEntries(ids.map((id) => [id, '']));
    this.tokens = new Map(); // token -> { id, title, revoked }
    this._seq = 0;
  }

  // Basic editing only requires the base seat; unrelated to the advanced permission.
  saveTitle(id, title) {
    if (!this.seats[id]) return { ok: false, reason: 'no-seat' };
    this.titles[id] = title;
    return { ok: true, title };
  }

  grant(id) {
    this.granted[id] = true;
    return { ok: true };
  }

  // Revoke permission + every pending token for the device; base seat untouched.
  cancel(id) {
    this.granted[id] = false;
    for (const t of this.tokens.values()) if (t.id === id) t.revoked = true;
    return { ok: true };
  }

  issue(id) {
    if (!this.granted[id]) return { ok: false, reason: 'no-grant' };
    const token = `t${++this._seq}`;
    this.tokens.set(token, { id, title: this.titles[id], revoked: false });
    return { ok: true, token, title: this.titles[id] };
  }

  claim(token) {
    const t = this.tokens.get(token);
    if (!t || t.revoked || !this.granted[t.id]) return { ok: false, reason: 'bad-token' };
    return { ok: true, id: t.id, title: t.title };
  }
}
