/** Assign whole currency units to statement rows with the largest fractional remainders. */
export function roundStatementRows<Key extends string>(rows: Record<Key, number>, total: number) {
  const parts = (Object.keys(rows) as Key[]).map((key) => {
    const whole = Math.floor(rows[key]);
    return { key, whole, remainder: rows[key] - whole };
  });
  const remaining = total - parts.reduce((sum, part) => sum + part.whole, 0);
  parts.sort((a, b) => b.remainder - a.remainder);
  const rounded = {} as Record<Key, number>;
  parts.forEach(({ key, whole }, i) => {
    rounded[key] = whole + (i < remaining ? 1 : 0);
  });
  return rounded;
}
