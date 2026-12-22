/**
 * Real-world seasonal flair, decided on the server. The in-game calendar has
 * no say here: winter effects follow the actual calendar window used by the
 * site's holiday decoration (December 1 through January 6).
 */
export interface ServerSeason {
  active: boolean;
  id: "winter" | null;
  label: string | null;
}

export function serverSeason(now: Date = new Date()): ServerSeason {
  const month = now.getMonth();
  const day = now.getDate();
  const winter = (month === 11 && day >= 1) || (month === 0 && day <= 6);
  return winter
    ? { active: true, id: "winter", label: "Winter" }
    : { active: false, id: null, label: null };
}
