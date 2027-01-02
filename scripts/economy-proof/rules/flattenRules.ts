/** Turns a game record into one flat row of ids and figures. Pure. */

export type Cell = string | number | boolean | null;

/** Anything a person wrote or could be found by. Ids and figures are all a check needs. */
const PERSONAL = [
  "name",
  "title",
  "email",
  "discord",
  "message",
  "description",
  "summary",
  "text",
  "body",
  "label",
  "reason",
  "notes",
  "userid",
  "createdby",
  "changedby",
  "updatedby",
  "grantedby",
  "url",
  "image",
  "avatar",
  "icon",
  "color",
  "settledkeys",
  "appliedmoneyflowkeys",
  "token",
  "address",
];
const isPersonal = (key: string) => {
  const lower = key.toLowerCase();
  return PERSONAL.some((word) => lower.includes(word));
};

const LONGEST_TEXT = 60;
/** An object with more keys than this is a lookup by id, so its total is kept, not each key. */
const MOST_KEYS = 24;
const DEEPEST = 3;

export interface Flat {
  row: Record<string, Cell>;
  /** Fields holding NaN or infinity, which no figure in the game should. */
  broken: string[];
}

const isPlain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;

export function flatten(record: Record<string, unknown>): Flat {
  const row: Record<string, Cell> = {};
  const broken: string[] = [];
  const put = (key: string, value: unknown, depth: number) => {
    if (value === null || value === undefined) return;
    if (typeof value === "number") {
      if (Number.isFinite(value)) row[key] = value;
      else broken.push(key);
    } else if (typeof value === "boolean") row[key] = value;
    else if (typeof value === "string") {
      if (value.length <= LONGEST_TEXT) row[key] = value;
    } else if (value instanceof Date) {
      if (Number.isFinite(value.getTime())) row[key] = value.toISOString();
      else broken.push(key);
    } else if (Array.isArray(value)) {
      row[`${key}_count`] = value.length;
      total(key, value.filter(isPlain));
    } else if (isPlain(value)) {
      const keys = Object.keys(value);
      if (keys.length > MOST_KEYS) {
        row[`${key}_count`] = keys.length;
        const figures = Object.values(value).filter((v): v is number => typeof v === "number");
        if (figures.length > 0) sum(`${key}_total`, figures);
      } else if (depth < DEEPEST)
        for (const inner of keys)
          if (!isPersonal(inner)) put(`${key}_${inner}`, value[inner], depth + 1);
    } else row[key] = String(value);
  };
  const sum = (key: string, figures: readonly number[]) => {
    const all = figures.reduce((a, b) => a + b, 0);
    if (Number.isFinite(all)) row[key] = all;
    else broken.push(key);
  };
  const total = (key: string, items: readonly Record<string, unknown>[]) => {
    const names = new Set(items.slice(0, 20).flatMap((item) => Object.keys(item)));
    for (const name of [...names].slice(0, 16)) {
      const figures = items.flatMap((item) =>
        typeof item[name] === "number" ? [item[name] as number] : []
      );
      if (figures.length > 0 && !isPersonal(name)) sum(`${key}_${name}_total`, figures);
    }
  };
  for (const [key, value] of Object.entries(record))
    if (key === "_id") put("id", value, 0);
    else if (!isPersonal(key)) put(key, value, 0);
  return { row, broken };
}
