import { BASELINE_PATH, findRegressions, lowerBaseline, scanRepo } from "./circularImportRatchet";
import { runRatchet } from "./ratchetBaseline";

runRatchet({
  name: "Circular import",
  file: BASELINE_PATH,
  scan: scanRepo,
  findRegressions,
  lowerBaseline,
});
