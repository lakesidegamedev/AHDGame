/** What earlier checks taught, shown to the next one on the same figures. */
import path from "node:path";
import { HOME, readJson, writeJson } from "./store";

export interface Lesson {
  text: string;
  /** Figures it concerns. Empty means every check should hear it. */
  metrics: string[];
  evidence: string;
  at: string;
}

const FILE = path.join(HOME, "lessons.json");
const MOST_KEPT = 200;
const MOST_SHOWN = 12;

const readLessons = (): Lesson[] => readJson<Lesson[]>(FILE) ?? [];

export function lessonsFor(metrics: readonly string[]): string[] {
  const heads = metrics.map((metric) => metric.split(":")[0]);
  return readLessons()
    .filter(
      (lesson) =>
        lesson.metrics.length === 0 ||
        lesson.metrics.some((metric) => heads.includes(metric.split(":")[0]))
    )
    .slice(-MOST_SHOWN)
    .map((lesson) => `${lesson.text} (${lesson.evidence})`);
}

export function addLesson(lesson: Omit<Lesson, "at">): Lesson {
  const added = { ...lesson, at: new Date().toISOString() };
  // Saying the same thing again replaces the older version instead of piling up.
  const others = readLessons().filter((row) => row.text !== lesson.text);
  writeJson(FILE, [...others, added].slice(-MOST_KEPT));
  return added;
}
