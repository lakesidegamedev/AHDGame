/** Size a delegation at the peers' people-per-seat ratio, with a one-seat floor. */
export function populationShareSeats(
  regionPopulation: number,
  peers: ReadonlyArray<{ population?: number; seats?: number }>
): number {
  const totalPop = peers.reduce((sum, peer) => sum + (peer.population ?? 0), 0);
  const totalSeats = peers.reduce((sum, peer) => sum + (peer.seats ?? 0), 0);
  if (totalPop <= 0 || totalSeats <= 0) return 1;
  return Math.max(1, Math.round(regionPopulation / (totalPop / totalSeats)));
}
