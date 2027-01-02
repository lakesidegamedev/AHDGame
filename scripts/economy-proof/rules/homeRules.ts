/** What a change does to families in each country, read from two forecasts of one market. */
import { amount, momentsOf, WORTH_A_LINE } from "./changeRules";

export interface HomeTurn {
  prices: Readonly<Record<string, number>>;
  /** Units families asked for and got, by country and then good. */
  homes: Readonly<Record<string, Readonly<Record<string, { asked: number; got: number }>>>>;
}

const SHOWN = 12;

/** Goods are added up at the prices without the change, so a dearer good is not read as more of it. */
function basketOf(turn: HomeTurn, country: string, prices: HomeTurn["prices"]) {
  let asked = 0;
  let got = 0;
  for (const [good, row] of Object.entries(turn.homes[country] ?? {})) {
    asked += row.asked * (prices[good] ?? 0);
    got += row.got * (prices[good] ?? 0);
  }
  return { got, fill: asked > 0 ? got / asked : 0 };
}

const share = (value: number) => `${(100 * value).toFixed(0)}%`;

export function homeLines(without: readonly HomeTurn[], withIt: readonly HomeTurn[]): string[] {
  const turns = Math.min(without.length, withIt.length);
  if (turns === 0) return [];
  const last = turns - 1;
  const moments = momentsOf(turns);
  const change = (country: string, at: number) => {
    const before = basketOf(without[at], country, without[at].prices).got;
    return before > 0 ? basketOf(withIt[at], country, without[at].prices).got / before - 1 : 0;
  };
  const countries = Object.keys(without[last].homes)
    .map((country) => ({ country, by: moments.map((at) => change(country, at)) }))
    .filter(({ by }) => by.some((value) => Math.abs(value) >= WORTH_A_LINE))
    .sort((a, b) => Math.abs(b.by[b.by.length - 1]) - Math.abs(a.by[a.by.length - 1]));
  const fillOf = ({ asked, got }: { asked: number; got: number }) => (asked > 0 ? got / asked : 0);
  // Big countries win any list of units, so goods rank by how many orders start or stop being filled.
  const goods = Object.entries(without[last].homes)
    .flatMap(([country, rows]) =>
      Object.entries(rows).map(([good, before]) => {
        const after = withIt[last].homes[country]?.[good] ?? { asked: 0, got: 0 };
        return { country, good, before, after, moved: fillOf(after) - fillOf(before) };
      })
    )
    .filter(({ moved }) => Math.abs(moved) >= 2 * WORTH_A_LINE)
    .sort((a, b) => Math.abs(b.moved) - Math.abs(a.moved))
    .slice(0, SHOWN);
  if (countries.length === 0 && goods.length === 0)
    return ["## Families by country", "", "No country's families get noticeably more or less."];
  const filled = (row: { asked: number; got: number }) => share(fillOf(row));
  return [
    "## Families by country",
    "",
    ...(countries.length > 0
      ? [
          `| What families buy | ${moments.map((at) => `${at + 1} ${at === 0 ? "turn" : "turns"}`).join(" | ")} | Orders filled at the end |`,
          `|${" --- |".repeat(moments.length + 2)}`,
          ...countries.map(({ country, by }) => {
            const prices = without[last].prices;
            const fill = (turn: HomeTurn) => share(basketOf(turn, country, prices).fill);
            return `| ${country} | ${by.map((value) => amount("level.", value)).join(" | ")} | ${fill(without[last])} to ${fill(withIt[last])} |`;
          }),
        ]
      : []),
    ...(goods.length > 0
      ? [
          "",
          `| Easier or harder to get after ${turns} turns | Units without | Units with | Orders filled |`,
          "| --- | --- | --- | --- |",
          ...goods.map(
            ({ country, good, before, after }) =>
              `| ${country} ${good} | ${Math.round(before.got).toLocaleString("en-US")} | ${Math.round(after.got).toLocaleString("en-US")} | ${filled(before)} to ${filled(after)} |`
          ),
        ]
      : []),
  ];
}
