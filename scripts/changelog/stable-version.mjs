export const RELEASE_BUMPS = ["patch", "minor", "major"];

/**
 * @param {string} version
 * @param {string} bump
 */
export function nextStableVersion(version, bump) {
  const parts = version.split(".");
  const numbers = parts.map(Number);
  if (
    parts.length !== 3 ||
    numbers.some((n, i) => !Number.isSafeInteger(n) || n < 0 || String(n) !== parts[i])
  ) {
    throw new Error(`Invalid stable version: ${version}`);
  }
  const index = RELEASE_BUMPS.length - 1 - RELEASE_BUMPS.indexOf(bump);
  if (index >= numbers.length) throw new Error(`Choose a bump: ${RELEASE_BUMPS.join(", ")}`);
  if (!Number.isSafeInteger(numbers[index] + 1)) throw new Error("Version component is too large");
  return [...numbers.slice(0, index), numbers[index] + 1, ...Array(2 - index).fill(0)].join(".");
}
