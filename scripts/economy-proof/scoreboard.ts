/** How each way of forecasting has done against "nothing changes". */
import { keptTurns } from "./keptWorlds";
import { markPaths } from "./pricePath";
import { raceMarks, readRaces } from "./races";
import { scoreForecasts, shownProjection, type Score } from "./rules/scoreboardRules";
import { voteMarks } from "./votes";
import { projectMetric, readMemory, readReplays, records } from "./trackRecord";

const short = (value: number) => Number(value.toPrecision(3));

const lines = (scores: readonly Score[]) =>
  scores.map((score) => ({
    turnsAhead: score.ahead,
    grade: score.grade,
    missAgainstNoChange: short(score.ratio),
    averageMiss: short(score.miss),
    startsWon: short(score.won),
    starts: score.starts,
    separateStarts: score.separate,
  }));

export async function scoreboard() {
  const { turn, rows } = readReplays();
  const metrics = [...new Set(rows.map((row) => row.metric))];
  const passing = metrics.flatMap((metric) => {
    const good = scoreForecasts(rows.filter((row) => row.metric === metric)).filter(
      (score) => score.grade === "beats no change"
    );
    return good.length > 0 ? [{ metric, turnsAhead: good.map((score) => score.ahead) }] : [];
  });
  const [marks, races] = await Promise.all([markPaths(), readRaces()]);
  // Several paths from one turn are one piece of evidence, so the newest stands for it.
  const newest = new Map(marks.map((mark) => [`${mark.start}|${mark.ahead}`, mark]));
  const paths = [...newest.values()].map((mark) => ({
    metric: "level.price",
    from: mark.start,
    ahead: mark.ahead,
    miss: mark.miss,
    still: mark.noChange,
  }));
  return {
    howToRead:
      "missAgainstNoChange below 1 is better than guessing that nothing changes. A method is only used at distances graded 'beats no change'. Separate starts share no turns, and five are needed.",
    realMarketPath: { what: "economy_price_path, all goods", scores: lines(scoreForecasts(paths)) },
    longView: {
      what: "economy_long_view, all figures together",
      upToTurn: turn,
      scores: lines(scoreForecasts(rows)),
      figuresThatPass: passing,
      figuresTried: metrics.length,
    },
    electionsDuringVoting: raceMarks(races),
    electionsBeforeVoting: {
      what: "election_forecast, races whose voting had not opened",
      scores: voteMarks(races),
    },
    pastTurnsToStartFrom: keptTurns(),
  };
}

/** The long view, showing only the projections that have earned it. */
export function longViewShown(wanted?: readonly string[]) {
  const memory = readMemory();
  const { rows } = readReplays();
  const names = wanted ?? Object.keys(memory.history).filter((name) => !name.includes(":"));
  const marks = new Map(records(names).map((row) => [row.metric, row]));
  return names.map((metric) => {
    const view = projectMetric(metric, memory);
    if (!view) return { metric, error: "Not enough history" };
    const scores = scoreForecasts(rows.filter((row) => row.metric === metric));
    return {
      metric,
      model: view.model,
      from: view.from,
      projections: view.projections.map((projection) =>
        shownProjection(
          metric,
          view.from.value,
          projection,
          scores.find((score) => score.ahead === projection.turnsAhead)
        )
      ),
      persistence: view.persistence,
      trackRecord: marks.get(metric),
    };
  });
}

if (process.argv[1] && process.argv[1].endsWith("scoreboard.ts"))
  scoreboard().then(
    (board) => {
      console.log(JSON.stringify(board, null, 2));
      process.exit(0);
    },
    (error) => {
      console.error(error);
      process.exit(1);
    }
  );
