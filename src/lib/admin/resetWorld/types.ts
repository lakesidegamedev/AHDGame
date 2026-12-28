import type { GameIteration } from "@/lib/db/types/gameState";
import type { ResetVersionState } from "@/lib/resetVersions/rules";
import type { WorldResetReservation } from "../resetAdmission";
import type { ResetStartDate } from "../resetStartDate";
import type { StartingPartiesMode } from "../startingParties";
import type { SwitchChange } from "../resetContract/rules/switchChanges";
import type { RegionMode } from "@/lib/world/rp/rpModeManifest";

export interface ResetGameWorldOptions {
  admission?: WorldResetReservation;
  /** 1991 only: leave political offices vacant for player-created parties. */
  startingParties?: StartingPartiesMode;
  /** Regional resolution mode for the fresh world (default "full"). */
  regionMode?: RegionMode;
  deleteProfiles: boolean;
  /** Required: a reset never assumes a preset. */
  preset: string;
  seedHistorical?: boolean;
  adminUsername?: string;
  iteration?: GameIteration;
  /** Optional arbitrary game-calendar date within the selected authored era. */
  startDate?: ResetStartDate;
  /** Frozen before an orchestrated reset seals the outgoing world. */
  versionSelectionSnapshot?: ResetVersionState | null;
  /** Seed vacant chambers for the founding election before the iteration begins. */
  preIteration?: boolean;
  /** Optional override for founding primary duration (turns). Defaults to 24. */
  foundingPrimaryHours?: number;
  /** Optional override for founding general duration (turns). Defaults to 24. */
  foundingGeneralHours?: number;
  /** Receives teardown progress tagged with [reset] to distinguish it from bootstrap. */
  log?: (msg: string) => void;
}

export interface ResetGameWorldResult {
  success: true;
  message: string;
  /** The identity and turn this teardown stamped on the new world. */
  world?: { resetWorldId: string; currentTurn: number };
  details: {
    officialsDeleted: number;
    officialsSeeded: number;
    electionsDeleted: number;
    candidatesDeleted: number;
    nppsDeleted: number;
    nppsSeeded: number;
    statePartyElectionsDeleted: number;
    billsDeleted: number;
    stateBillsDeleted: number;
    charactersDeleted?: number;
    usersDeleted?: number;
    charactersRetired?: number;
    actionLogsCleared: number;
    demographicsReset: number;
    customPartiesDeleted: number;
    partyOrgRecordsDeleted: number;
    budgetSeedLog: string[];
    /** Admin switches whose value this reset changed, for deliberate restoring. */
    switchChanges?: SwitchChange[];
  };
}
