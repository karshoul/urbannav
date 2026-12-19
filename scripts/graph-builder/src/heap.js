/**
 * Deterministic binary min-heap for shortest-path search (M4).
 *
 * Ordering is total and deterministic:
 *   1. priority ascending (lower is better)
 *   2. tie ascending (default: numeric comparison, e.g. node id)
 *   3. insertion sequence ascending (FIFO among fully equal entries)
 *
 * Lazy deletion is supported in two ways:
 *   - `invalidate(entry)` marks an entry stale in O(1); the heap drops stale
 *     entries when they reach the root on `pop()`.
 *   - an optional `isValid(entry)` predicate can be supplied to the
 *     constructor for caller-side staleness checks (e.g. version/current-cost
 *     matching). It is combined with `entry.valid`.
 */

function defaultCompareTie(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export class MinHeap {
  /**
   * @param {{
   *   isValid?: ((entry: any) => boolean) | null,
   *   compareTie?: ((a: any, b: any) => number) | null,
   * }} [options]
   */
  constructor(options = {}) {
    /** @type {any[]} */
    this.entries = [];
    this.sequence = 0;
    this.isValid = typeof options.isValid === 'function' ? options.isValid : null;
    this.compareTie =
      typeof options.compareTie === 'function'
        ? options.compareTie
        : defaultCompareTie;
  }

  /** @returns {number} */
  get size() {
    return this.entries.length;
  }

  /** @returns {boolean} */
  isEmpty() {
    return this.entries.length === 0;
  }

  /**
   * True when the entry has not been explicitly invalidated and passes the
   * optional caller predicate.
   *
   * @param {any} entry
   * @returns {boolean}
   */
  isEntryValid(entry) {
    if (!entry || entry.valid === false) return false;
    if (this.isValid && !this.isValid(entry)) return false;
    return true;
  }

  /**
   * Compare two heap entries without mutating them.
   *
   * @param {any} a
   * @param {any} b
   * @returns {number}
   */
  compare(a, b) {
    if (a.priority !== b.priority) {
      return a.priority < b.priority ? -1 : 1;
    }
    const tie = this.compareTie(a.tie, b.tie);
    if (tie !== 0) {
      return tie < 0 ? -1 : 1;
    }
    if (a.seq !== b.seq) {
      return a.seq < b.seq ? -1 : 1;
    }
    return 0;
  }

  /**
   * Insert an item. Equal (priority, tie) pairs are ordered by insertion.
   *
   * @param {number} priority
   * @param {any} item
   * @param {any} [tie]
   * @returns {{priority:number, tie:any, seq:number, item:any, valid:boolean}}
   */
  push(priority, item, tie = 0) {
    if (typeof priority !== 'number' || Number.isNaN(priority)) {
      throw new TypeError('MinHeap priority must be a number (NaN is not allowed)');
    }
    const entry = {
      priority,
      tie,
      seq: this.sequence++,
      item,
      valid: true,
    };
    this.entries.push(entry);
    this.siftUp(this.entries.length - 1);
    return entry;
  }

  /**
   * Mark an entry as lazily deleted without touching the heap structure.
   *
   * @param {any} entry
   */
  invalidate(entry) {
    if (entry && typeof entry === 'object') {
      entry.valid = false;
    }
  }

  /**
   * Inspect the root without removing it, skipping stale entries at the top
   * only when they can be lazily dropped. Returns undefined when empty.
   * Note: stale entries below the root are not discovered until popped.
   *
   * @returns {any}
   */
  peek() {
    this.dropStaleRoot();
    return this.entries.length > 0 ? this.entries[0] : undefined;
  }

  /**
   * Remove and return the minimum valid entry, lazily discarding any stale
   * entries encountered at the root.
   *
   * @returns {any}
   */
  pop() {
    this.dropStaleRoot();
    if (this.entries.length === 0) {
      return undefined;
    }
    const top = this.entries[0];
    const last = this.entries.pop();
    if (this.entries.length > 0) {
      this.entries[0] = last;
      this.siftDown(0);
    }
    return top;
  }

  /**
   * Remove all entries (valid and stale).
   */
  clear() {
    this.entries.length = 0;
    this.sequence = 0;
  }

  dropStaleRoot() {
    while (this.entries.length > 0 && !this.isEntryValid(this.entries[0])) {
      const last = this.entries.pop();
      if (this.entries.length > 0) {
        this.entries[0] = last;
        this.siftDown(0);
      }
    }
  }

  /**
   * @param {number} index
   */
  siftUp(index) {
    const entries = this.entries;
    const entry = entries[index];
    let child = index;
    while (child > 0) {
      const parent = (child - 1) >> 1;
      if (this.compare(entry, entries[parent]) >= 0) break;
      entries[child] = entries[parent];
      child = parent;
    }
    entries[child] = entry;
  }

  /**
   * @param {number} index
   */
  siftDown(index) {
    const entries = this.entries;
    const length = entries.length;
    const entry = entries[index];
    let parent = index;
    for (;;) {
      const left = parent * 2 + 1;
      if (left >= length) break;
      const right = left + 1;
      let smallest = left;
      if (right < length && this.compare(entries[right], entries[left]) < 0) {
        smallest = right;
      }
      if (this.compare(entries[smallest], entry) >= 0) break;
      entries[parent] = entries[smallest];
      parent = smallest;
    }
    entries[parent] = entry;
  }
}
