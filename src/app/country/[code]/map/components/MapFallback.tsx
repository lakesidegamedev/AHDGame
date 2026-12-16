import styles from "./atlas.module.css";

export const MapFallback = () => (
  <div aria-hidden className={`${styles.mapFallback} w-full animate-pulse bg-card-elevated`} />
);
