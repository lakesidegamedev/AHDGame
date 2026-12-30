/** Share of the host's own residents it offers to take in. */
export const WAR_REFUGE_SCALES = { limited: 0.001, open: 0.003 } as const;
export type WarRefugeScale = keyof typeof WAR_REFUGE_SCALES;

/** Yearly services for each arrival, as a share of the host's GDP per person. */
export const WAR_REFUGE_SERVICE_GDP_SHARE = 0.2;
export const WAR_REFUGE_SERVICE_TURNS = 24;
/** How long an offer stays open, and how soon the next one can follow. */
export const WAR_REFUGE_WINDOW_TURNS = 24;
