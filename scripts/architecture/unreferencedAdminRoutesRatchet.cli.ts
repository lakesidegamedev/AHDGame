import { runRatchet } from "./ratchetBaseline";
import {
  BASELINE_PATH,
  findRegressions,
  lowerBaseline,
  scanRepo,
} from "./unreferencedAdminRoutesRatchet";

runRatchet({
  name: "Unreferenced admin routes",
  file: BASELINE_PATH,
  scan: scanRepo,
  findRegressions,
  lowerBaseline,
});
