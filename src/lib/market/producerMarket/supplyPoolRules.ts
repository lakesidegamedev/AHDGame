export interface ProducerSupplyShare {
  offerId: string;
  share: number;
}

/** Lazy pro-rata stock at one price. Direct withdrawals retain the same physical stock. */
export class ProducerSupplyPool {
  private readonly indexById = new Map<string, number>();
  private readonly ids: string[] = [];
  private readonly weights: number[] = [];
  private readonly marks: number[] = [];
  private readonly sold: number[] = [];
  private shares?: readonly ProducerSupplyShare[];
  private weight = 0;
  private correction = 0;
  private factor = 1;
  private soldPerWeight = 0;
  activeCount = 0;
  hasPooledSales = false;

  add(id: string, units: number): void {
    if (!Number.isFinite(units) || units < 0 || this.factor !== 1 || this.indexById.has(id))
      throw new Error("Invalid producer supply opening");
    const idx = this.ids.length;
    this.indexById.set(id, idx);
    this.ids.push(id);
    this.weights.push(units);
    this.marks.push(0);
    this.sold.push(0);
    this.shares = undefined;
    this.addWeight(units);
    if (units > 0) this.activeCount++;
  }

  /** Fast indexed append for routed cohort pools that never look up by id. */
  addUnchecked(id: string, units: number): void {
    if (!Number.isFinite(units) || units < 0 || this.factor !== 1)
      throw new Error("Invalid producer supply opening");
    this.ids.push(id);
    this.weights.push(units);
    this.shares = undefined;
    this.addWeight(units);
    if (units > 0) this.activeCount++;
  }

  get total(): number {
    return Math.max(0, this.weight + this.correction) * this.factor;
  }

  remaining(id: string): number {
    const idx = this.indexById.get(id)!;
    return this.weights[idx] * this.factor;
  }

  remainingAt(idx: number): number {
    return this.weights[idx] * this.factor;
  }

  pooledSoldAt(idx: number): number {
    return this.weights[idx] * this.soldPerWeight;
  }

  setRemaining(id: string, units: number): void {
    const idx = this.indexById.get(id)!;
    this.settleSoldAt(idx);
    const before = this.weights[idx] * this.factor;
    if (!Number.isFinite(units) || units < 0 || units > before)
      throw new Error("Invalid producer stock withdrawal");
    if (before > 0 && units === 0) this.activeCount--;
    const prior = this.weights[idx];
    const next = this.factor > 0 ? units / this.factor : 0;
    this.weights[idx] = next;
    this.shares = undefined;
    if (this.activeCount > 0) {
      this.addWeight(-prior);
      this.addWeight(next);
    } else {
      this.weight = 0;
      this.correction = 0;
    }
  }

  /** Pooled withdrawals scale every seller equally, so their shares can be reused. */
  supplyShares(): readonly ProducerSupplyShare[] {
    if (this.shares) return this.shares;
    const total = this.weight + this.correction;
    const shares: ProducerSupplyShare[] = [];
    for (let i = 0; i < this.weights.length; i++) {
      const w = this.weights[i];
      if (w > 0) shares.push({ offerId: this.ids[i], share: w / total });
    }
    this.shares = shares;
    return shares;
  }

  pooledSold(id: string): number {
    const idx = this.indexById.get(id)!;
    this.settleSoldAt(idx);
    return this.sold[idx];
  }

  private settleSoldAt(idx: number): void {
    const units = this.weights[idx] * (this.soldPerWeight - this.marks[idx]);
    this.sold[idx] += units;
    this.marks[idx] = this.soldPerWeight;
  }

  private addWeight(value: number): void {
    const next = this.weight + value;
    this.correction +=
      Math.abs(this.weight) >= Math.abs(value)
        ? this.weight - next + value
        : value - next + this.weight;
    this.weight = next;
    if (!Number.isFinite(this.weight) || !Number.isFinite(this.correction))
      throw new Error("Producer supply overflow");
  }

  take(requested: number): void {
    const total = this.total;
    // Callers size a purchase from sums over the same stock, so rounding can
    // ask a few ulps past the pool. That dust takes the whole pool; a real
    // overdraw still stops the turn.
    if (!(requested > 0) || requested > total + Math.max(1e-9, total * 1e-12))
      throw new Error(
        `Invalid pooled producer withdrawal: requested ${requested} of ${total} (${this.activeCount} sellers)`
      );
    const units = Math.min(requested, total);
    if (!(units > 0)) return;
    this.hasPooledSales = true;
    const perWeight = units / Math.max(0, this.weight + this.correction);
    this.soldPerWeight += perWeight;
    this.factor = units === total ? 0 : Math.max(0, 1 - this.soldPerWeight);
    if (this.factor === 0) this.activeCount = 0;
  }
}
