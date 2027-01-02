/** How each way of forecasting has done against "nothing changes". */
import { markedChanges } from "./changeRecord";
import { keptTurns } from "./keptWorlds";
import { futureMarks, libraryOf, readSeatRules, replayFutures } from "./futures";
import { FIGURES, markCalls, readOutlooks, simulatedMarks } from "./outlook";
import { markPaths } from "./pricePath";
import { readPastRaces, readRaces } from "./races";
import { scoreForecasts, type Score } from "./rules/scoreboardRules";
import { voteMarks } from "./votes";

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
  const [marks, races, pastRaces, seatRules, outlooks, simulations] = await Promise.all([
    markPaths(),
    readRaces(),
    readPastRaces(),
    readSeatRules(),
    readOutlooks(FIGURES),
    simulatedMarks(),
  ]);
  // Several paths from one turn are one piece of evidence, so the newest stands for it.
  const newest = new Map(marks.map((mark) => [`${mark.start}|${mark.ahead}`, mark]));
  const paths = [...newest.values()].map((mark) => ({
    metric: "level.price",
    from: mark.start,
    ahead: mark.ahead,
    miss: mark.miss,
    still: mark.noChange,
  }));
  const called = markCalls(outlooks);
  return {
    howToRead:
      "missAgainstNoChange below 1 is better than guessing that nothing changes. Separate starts share no turns, and five are needed for 'beats no change'. Early signs means it did better, but from fewer.",
    realMarketPath: { what: "economy_price_path, all goods", scores: lines(scoreForecasts(paths)) },
    changeForecasts: {
      what: "change_forecast, set against the same change played in full by a proof, on the turns that were forecast. rightWay is the share of figures that really moved and were called in the right direction, where a coin gets half. missAgainstNoEffect below 1 is better than saying the change does nothing",
      changes: markedChanges().map(({ world, proposed, config, replay, marks }) => ({
        world,
        madeBeforeItWasPlayed: !replay,
        proposed: proposed.slice(0, 10),
        config,
        marks: marks.map((mark) => ({
          turns: mark.ahead + 1,
          figuresMoved: mark.figures,
          rightWay: short(mark.rightWay),
          missAgainstNoEffect: short(mark.ratio),
        })),
      })),
    },
    economyAhead: {
      what: "economy_long_view, by figure. scores replay the method from past turns. calledInAdvance marks forecasts kept from the day they were made, which is the fairer test, and is empty until their turns are over",
      figures: outlooks.map(({ name, last, distances }) => ({
        figure: name,
        upToTurn: last,
        scores: distances.map(({ score, earlier }) => ({
          turnsAhead: score.ahead,
          grade: score.grade,
          missAgainstNoChange: short(score.ratio),
          startsWon: short(score.won),
          separateStarts: score.separate,
          rangeHeld: short(score.inside),
          missInEarlierWorlds: earlier.map(short),
        })),
        calledInAdvance: lines(called.get(name) ?? []).map((line, index) => ({
          ...line,
          rangeHeld: short(called.get(name)![index].inside),
        })),
      })),
    },
    simulatedWorlds: {
      what: "World simulations of the same opening, set against what this world did over the same turns. Below 1 beats no change. growthGoesOn is what you get without a simulation, by carrying on the last day's growth",
      runs: simulations.map(({ name, turns, figures }) => ({
        run: name,
        ...(turns === null ? { skipped: "It opened differently from this world" } : { turns }),
        figures: figures.map(({ figure, scores }) => ({
          figure,
          scores: scores.map((score) => ({
            turnsAhead: score.ahead,
            missAgainstNoChange: short(score.simulated),
            growthGoesOn: short(score.growthGoesOn),
            startsWon: short(score.won),
            separateStarts: score.separate,
            followed: score.followed,
          })),
        })),
      })),
    },
    electionsDuringVoting: {
      what: "election_forecast, replayed on every past election day from what was known then. Said and happened should match",
      scores: futureMarks(replayFutures(races, libraryOf(races, pastRaces), seatRules)),
    },
    electionsBeforeVoting: {
      what: "election_forecast, races whose voting had not opened",
      scores: voteMarks(races),
    },
    pastTurnsToStartFrom: keptTurns(),
  };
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
