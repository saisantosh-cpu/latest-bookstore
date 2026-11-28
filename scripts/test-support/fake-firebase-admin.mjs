// TEST-ONLY. Replaces api/_lib/firebaseAdmin.js (via loader.mjs) so the REAL
// API handlers can run without Firebase credentials or the Firestore
// emulator. This is a *simulation* of the Firestore behaviors these
// handlers depend on — it is NOT a substitute for testing against the real
// emulator/production (rules, indexes, and true transaction semantics are
// not exercised). What it does model faithfully, because the handlers'
// correctness depends on it:
//   - Transactions require ALL reads before ANY write (throws otherwise).
//   - Optimistic concurrency: if a document read by the transaction changed
//     before commit, the transaction body is retried.
//   - Multiple writes to the same document inside one transaction are all
//     applied, in order — so two `update`s computed from the same original
//     read result in last-write-wins (the exact duplicate-bookId bug).
//   - Document-ID validation (no "/", not "." / "..", not "__x__").
//   - update() on a missing document fails with NOT_FOUND.

class Timestamp {
  constructor(ms) { this._ms = ms; }
  static now() { return new Timestamp(Date.now()); }
  static fromMillis(ms) { return new Timestamp(ms); }
  toMillis() { return this._ms; }
  toDate() { return new Date(this._ms); }
}

const FieldValue = {
  increment: (n) => ({ __op: 'increment', n }),
  serverTimestamp: () => ({ __op: 'serverTimestamp' }),
};

const clone = (v) => {
  if (v instanceof Timestamp) return new Timestamp(v._ms);
  if (Array.isArray(v)) return v.map(clone);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = clone(val);
    return out;
  }
  return v;
};

const resolveValue = (current, incoming) => {
  if (incoming && typeof incoming === 'object' && incoming.__op === 'increment') return (Number(current) || 0) + incoming.n;
  if (incoming && typeof incoming === 'object' && incoming.__op === 'serverTimestamp') return Timestamp.now();
  return clone(incoming);
};

const applySet = (existing, data, merge) => {
  const base = merge && existing ? clone(existing) : {};
  for (const [k, v] of Object.entries(data)) base[k] = resolveValue(base[k], v);
  return base;
};

const yieldToLoop = () => new Promise((r) => setImmediate(r));

function assertValidDocId(id) {
  if (typeof id !== 'string' || id.length === 0) throw new Error('INVALID_ARGUMENT: document id must be a non-empty string');
  if (id.includes('/')) throw new Error(`INVALID_ARGUMENT: Value for argument "documentPath" must point to a document, but was "${id}". Your path does not contain an even number of components.`);
  if (id === '.' || id === '..') throw new Error(`INVALID_ARGUMENT: Invalid document ID "${id}"`);
  if (/^__.*__$/.test(id)) throw new Error(`INVALID_ARGUMENT: Document ID "${id}" is reserved`);
  if (Buffer.byteLength(id) > 1500) throw new Error('INVALID_ARGUMENT: document id too long');
}

let autoIdCounter = 0;
const autoId = () => `auto${String(++autoIdCounter).padStart(16, '0')}`;

export class FakeDb {
  constructor() { this.docs = new Map(); this.writeLog = []; }
  reset() { this.docs.clear(); this.writeLog = []; autoIdCounter = 0; }

  // --- helpers to seed / inspect from tests (bypass "rules") ---
  seed(path, data) { this.docs.set(path, { data: applySet(null, data, false), version: 1 }); }
  read(path) { const d = this.docs.get(path); return d ? clone(d.data) : undefined; }
  list(colPath) { return [...this.docs.keys()].filter((p) => this._isChildOf(p, colPath)); }

  _isChildOf(path, colPath) {
    if (!path.startsWith(colPath + '/')) return false;
    return !path.slice(colPath.length + 1).includes('/');
  }

  collection(name) { return new CollectionRef(this, name); }
  doc(path) { return new DocRef(this, path); }
  async getAll(...refs) {
    await yieldToLoop();
    return refs.map((r) => r._snap());
  }
  async runTransaction(fn) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const tx = new Transaction(this);
      const result = await fn(tx);
      if (tx._commit()) return result;
    }
    throw new Error('ABORTED: too much contention on documents');
  }
}

class CollectionRef {
  constructor(db, path) { this.db = db; this.path = path; }
  doc(id) {
    const useId = id === undefined ? autoId() : id;
    assertValidDocId(useId);
    return new DocRef(this.db, `${this.path}/${useId}`);
  }
  where(field, op, value) { return new Query(this.db, this.path, [{ field, op, value }], null); }
  limit(n) { return new Query(this.db, this.path, [], n); }
  async get() { return new Query(this.db, this.path, [], null).get(); }
}

class Query {
  constructor(db, colPath, filters, limitN) { this.db = db; this.colPath = colPath; this.filters = filters; this.limitN = limitN; }
  where(field, op, value) { return new Query(this.db, this.colPath, [...this.filters, { field, op, value }], this.limitN); }
  limit(n) { return new Query(this.db, this.colPath, this.filters, n); }
  _run() {
    const out = [];
    for (const path of this.db.list(this.colPath)) {
      const entry = this.db.docs.get(path);
      const ok = this.filters.every(({ field, op, value }) => {
        const actual = entry.data[field];
        if (op === '==') return actual !== undefined && JSON.stringify(actual) === JSON.stringify(value);
        if (op === 'in') return value.some((v) => actual === v);
        if (op === '<' || op === '<=' || op === '>' || op === '>=') {
          const num = (v) => (v && typeof v.toMillis === 'function' ? v.toMillis() : v instanceof Date ? v.getTime() : v);
          const a = num(actual); const b = num(value);
          if (a === undefined || a === null) return false;
          return op === '<' ? a < b : op === '<=' ? a <= b : op === '>' ? a > b : a >= b;
        }
        throw new Error(`fake firestore: unsupported operator ${op}`);
      });
      if (ok) out.push(path);
      if (this.limitN && out.length >= this.limitN) break;
    }
    return out.map((p) => new DocRef(this.db, p)._snap());
  }
  async get() {
    await yieldToLoop();
    const docs = this._run();
    return { empty: docs.length === 0, size: docs.length, docs };
  }
}

class DocRef {
  constructor(db, path) { this.db = db; this.path = path; this.id = path.split('/').pop(); }
  collection(name) { return new CollectionRef(this.db, `${this.path}/${name}`); }
  _snap() {
    const e = this.db.docs.get(this.path);
    const ref = this;
    return { id: this.id, ref, exists: Boolean(e), data: () => (e ? clone(e.data) : undefined), _version: e ? e.version : 0 };
  }
  async get() { await yieldToLoop(); return this._snap(); }
  async set(data, opts = {}) { this.db._write({ type: 'set', path: this.path, data, merge: Boolean(opts.merge) }); }
  async update(fields) { this.db._write({ type: 'update', path: this.path, data: fields }); }
  async delete() { this.db._write({ type: 'delete', path: this.path }); }
}

FakeDb.prototype._write = function (op) {
  const existing = this.docs.get(op.path);
  if (op.type === 'delete') { this.docs.delete(op.path); this.writeLog.push({ type: 'delete', path: op.path }); return; }
  if (op.type === 'update' && !existing) throw new Error(`NOT_FOUND: No document to update: ${op.path}`);
  const data = applySet(existing ? existing.data : null, op.data, op.type === 'update' || op.merge);
  this.docs.set(op.path, { data, version: (existing ? existing.version : 0) + 1 });
  this.writeLog.push({ type: op.type, path: op.path });
};

class Transaction {
  constructor(db) { this.db = db; this.reads = new Map(); this.ops = []; }
  async get(refOrQuery) {
    if (this.ops.length > 0) throw new Error('Firestore transactions require all reads to be executed before all writes.');
    await yieldToLoop();
    if (refOrQuery instanceof DocRef) {
      const s = refOrQuery._snap();
      this.reads.set(refOrQuery.path, s._version);
      return s;
    }
    const docs = refOrQuery._run();
    docs.forEach((s) => this.reads.set(s.ref.path, s._version));
    return { empty: docs.length === 0, size: docs.length, docs };
  }
  set(ref, data, opts = {}) { this.ops.push({ type: 'set', path: ref.path, data, merge: Boolean(opts.merge) }); return this; }
  update(ref, fields) { this.ops.push({ type: 'update', path: ref.path, data: fields }); return this; }
  delete(ref) { this.ops.push({ type: 'delete', path: ref.path }); return this; }
  _commit() {
    for (const [path, version] of this.reads) {
      const cur = this.db.docs.get(path);
      if ((cur ? cur.version : 0) !== version) return false; // someone else wrote it — retry
    }
    // Validate first so a failing op doesn't leave a half-applied commit.
    const probe = new Map(this.db.docs);
    for (const op of this.ops) {
      if (op.type === 'update' && !probe.has(op.path) && !this.ops.some((o) => o.type === 'set' && o.path === op.path)) {
        throw new Error(`NOT_FOUND: No document to update: ${op.path}`);
      }
    }
    for (const op of this.ops) this.db._write(op);
    return true;
  }
}

// ---- module surface expected by api/_lib/*.js ----
export const TEST = {
  db: new FakeDb(),
  tokens: {}, // idToken -> { uid, email }
  reset() { this.db.reset(); this.tokens = {}; },
};
globalThis.__TEST__ = TEST;

export function getAdminApp() { return {}; }
export function getAdminDb() { return TEST.db; }
export function getAdminAuth() {
  return {
    async verifyIdToken(token) {
      const t = TEST.tokens[token];
      if (!t) throw new Error('auth/argument-error: invalid token');
      return { ...t };
    },
  };
}
export const admin = { firestore: { FieldValue, Timestamp } };
export { Timestamp, FieldValue };
