import type { CrisisDefinition } from "../../types";
import { bankingPanicDefinition } from "./bankingPanic";
import { consumerShortageDefinition } from "./consumerShortage";
import { debtCrisisDefinition } from "./debtCrisis";
import { deflationTrapDefinition } from "./deflationTrap";
import { energyShortageDefinition } from "./energyShortage";
import { fiscalCrisisDefinition } from "./fiscalCrisis";
import { inflationCrisisDefinition } from "./inflationCrisis";
import { recessionDefinition } from "./recession";
import { regionalUnemploymentDefinition } from "./regionalUnemployment";
import { serviceLapseDefinition } from "./serviceLapse";
import { unrestWaveDefinition } from "./unrestWave";

export const EMERGENT_CRISIS_DEFINITIONS: readonly CrisisDefinition[] = [
  recessionDefinition,
  bankingPanicDefinition,
  debtCrisisDefinition,
  regionalUnemploymentDefinition,
  energyShortageDefinition,
  unrestWaveDefinition,
  deflationTrapDefinition,
  inflationCrisisDefinition,
  serviceLapseDefinition,
  consumerShortageDefinition,
  fiscalCrisisDefinition,
];
