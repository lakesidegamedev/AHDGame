import { BASELINE_PATH, findRegressions, lowerBaseline, scanRepo } from "./buildSurfaceRatchet";
import { runRatchet } from "./ratchetBaseline";

runRatchet({
  name: "Build surface",
  file: BASELINE_PATH,
  scan: scanRepo,
  findRegressions,
  lowerBaseline,
});
