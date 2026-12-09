import { BASELINE_PATH, findRegressions, lowerBaseline, scanRepo } from "./knipRatchet";
import { runRatchet } from "./ratchetBaseline";

runRatchet({
  name: "Knip production",
  file: BASELINE_PATH,
  scan: scanRepo,
  findRegressions,
  lowerBaseline,
});
