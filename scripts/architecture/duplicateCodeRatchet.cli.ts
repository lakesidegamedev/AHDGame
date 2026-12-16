import { BASELINE_PATH, findRegressions, lowerBaseline, scanRepo } from "./duplicateCodeRatchet";
import { runRatchet } from "./ratchetBaseline";

runRatchet({
  name: "Duplicate code",
  file: BASELINE_PATH,
  scan: scanRepo,
  findRegressions,
  lowerBaseline,
});
