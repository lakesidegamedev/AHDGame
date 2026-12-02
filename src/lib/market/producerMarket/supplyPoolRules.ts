export interface ProducerSupplyShare {
  offerId: string;
  share: number;
}

/** Lazy pro-rata stock at one price. Direct withdrawals retain the same physical stock. */
export class ProducerSupplyPool {
  private readonly weights = new Map<string, number>();
  private shares?: readonly ProducerSupplyShare[];
  private weight = 0;
  private correction = 0;
  private factor = 1;
  private soldPerWeight = 0;
  private readonly marks = new Map<string, number>();
  private readonly sold = new Map<string, number>();
  activeCount = 0;
  hasPooledSales = false;

  add(id: string, units: number): void {
    if (!Number.isFinite(units) || units < 0 || this.factor !== 1 || this.weights.has(id))
      throw new Error("Invalid producer supply opening");
    this.weights.set(id, units);
    this.shares = undefined;
    this.marks.set(id, 0);
    this.sold.set(id, 0);
    this.addWeight(units);
    if (units > 0) this.activeCount++;
  }

  get total(): number {
    return Math.max(0, this.weight + this.correction) * this.factor;
  }

  remaining(id: string): number {
    return this.weights.get(id)! * this.factor;
  }

  setRemaining(id: string, units: number): void {
    this.settleSold(id);
    const before = this.remaining(id);
    if (!Number.isFinite(units) || units < 0 || units > before)
      throw new Error("Invalid producer stock withdrawal");
    if (before > 0 && units === 0) this.activeCount--;
    const prior = this.weights.get(id)!;
    const next = this.factor > 0 ? units / this.factor : 0;
    this.weights.set(id, next);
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
    for (const [offerId, weight] of this.weights) {
      if (weight > 0) shares.push({ offerId, share: weight / total });
    }
    this.shares = shares;
    return shares;
  }

  pooledSold(id: string): number {
    this.settleSold(id);
    return this.sold.get(id)!;
  }

  private settleSold(id: string): void {
    const units = this.weights.get(id)! * (this.soldPerWeight - this.marks.get(id)!);
    this.sold.set(id, this.sold.get(id)! + units);
    this.marks.set(id, this.soldPerWeight);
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
