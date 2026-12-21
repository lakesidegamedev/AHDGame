import type { ObjectId } from "mongodb";
import type { Bill } from "@/lib/db/types/legislation";
import type { NPPVotePrediction } from "@/lib/db/types/nppVotePrediction";
import type { StateBill } from "@/lib/db/types/stateBill";
import type { CountryId } from "@/lib/constants/countriesCore";
import { STARTING_YEAR } from "@/lib/constants/calendar";
import { getDb } from "@/lib/mongodb";
import { billsCollection } from "@/lib/db/repositories/bills";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import { nppVotePredictionsCollection } from "@/lib/db/repositories/nppVotePredictions";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { STATUS_LABELS as FEDERAL_STATUS_LABELS } from "@/app/congress/bills/[id]/billHelpers";
import { getStateBillStatusDisplayLabel } from "@/lib/legislature/stateBillUiLabels";
import { regionStateBillUrl } from "@/lib/urls";
import { describeDonorsPull } from "@/lib/npp/crossPressureDisplay";
import type { Tone } from "@/lib/ui/tone";
import { SectionHeader } from "@/app/profile/components/ProfileMeters";
import { formatStatusLabel, formatTurnTiming, type TurnDateContext } from "./nppProfileUtils";
import { NppVoteRecordList, type NppVoteRecordItem } from "./NppVoteRecordList";

const FEDERAL_OPEN_STATUSES = new Set([
  "active",
  "active_other",
  "active_both",
  "veto_override",
  "override_shugiin",
]);

const STATE_OPEN_STATUSES = new Set(["active", "veto_override"]);

const RECENT_VOTE_WINDOW_TURNS = 24;

type FederalBillRow = Pick<Bill, "_id" | "title" | "status" | "currentChamber" | "countryId">;
type StateBillRow = Pick<StateBill, "_id" | "title" | "status" | "stateId" | "countryId">;

function resolveVoteDisplay(prediction: NPPVotePrediction): {
  label: string;
  tone: Tone;
} {
  if (prediction.resolvedVote != null) {
    if (prediction.resolvedVote === "for") return { label: "Voted Aye", tone: "gain" };
    if (prediction.resolvedVote === "against") return { label: "Voted Nay", tone: "loss" };
    return { label: "Abstained", tone: "neutral" };
  }
  if (prediction.verdict === "for") return { label: "Leans Aye", tone: "gain" };
  if (prediction.verdict === "against") return { label: "Leans Nay", tone: "loss" };
  return { label: "Undecided", tone: "neutral" };
}

async function loadRecentPredictions(
  nppId: ObjectId,
  fallbackCountryId: CountryId,
  providedDateCtx?: TurnDateContext | null
): Promise<{
  items: NppVoteRecordItem[];
  hasActiveOutlook: boolean;
}> {
  const db = await getDb();
  const predictions = await nppVotePredictionsCollection(db)
    .find({ nppId })
    .sort({ computedAtTurn: -1, updatedAt: -1 })
    .limit(5)
    .toArray();

  if (predictions.length === 0) {
    return { items: [], hasActiveOutlook: false };
  }

  const federalBillIds = predictions
    .map((p) => p.billId)
    .filter((id): id is ObjectId => id != null);
  const stateBillIds = predictions
    .map((p) => p.stateBillId)
    .filter((id): id is ObjectId => id != null);

  const [federalBills, stateBills, gameStateDoc] = await Promise.all([
    federalBillIds.length > 0
      ? billsCollection(db)
          .find({ _id: { $in: federalBillIds } })
          .project<FederalBillRow>({ _id: 1, title: 1, status: 1, currentChamber: 1, countryId: 1 })
          .toArray()
      : Promise.resolve([] as FederalBillRow[]),
    stateBillIds.length > 0
      ? stateBillsCollection(db)
          .find({ _id: { $in: stateBillIds } })
          .project<StateBillRow>({ _id: 1, title: 1, status: 1, stateId: 1, countryId: 1 })
          .toArray()
      : Promise.resolve([] as StateBillRow[]),
    providedDateCtx
      ? Promise.resolve(null)
      : gameStateCollection(db).findOne(
          { _id: "current" },
          {
            projection: {
              currentTurn: 1,
              startingYear: 1,
              preIterationTurns: 1,
              preIteration: 1,
            },
          }
        ),
  ]);

  const dateCtx: TurnDateContext | null =
    providedDateCtx ??
    (gameStateDoc
      ? {
          currentTurn: gameStateDoc.currentTurn ?? null,
          startingYear: gameStateDoc.startingYear ?? STARTING_YEAR,
          clock: {
            preIterationActive: gameStateDoc.preIteration?.active,
            preIterationTurns: gameStateDoc.preIterationTurns,
          },
        }
      : null);

  const federalMap = new Map(federalBills.map((b) => [b._id.toString(), b]));
  const stateMap = new Map(stateBills.map((b) => [b._id.toString(), b]));

  const items: NppVoteRecordItem[] = [];
  let hasActiveOutlook = false;

  for (const prediction of predictions) {
    const fedBill = prediction.billId ? federalMap.get(prediction.billId.toString()) : undefined;
    const stBill = prediction.stateBillId
      ? stateMap.get(prediction.stateBillId.toString())
      : undefined;

    if (!fedBill && !stBill) continue;

    const isFederal = Boolean(fedBill);
    const title = fedBill?.title ?? stBill!.title;
    const billHref = fedBill
      ? `/congress/bills/${fedBill._id.toString()}`
      : regionStateBillUrl(
          stBill!.countryId ?? fallbackCountryId,
          stBill!.stateId,
          stBill!._id.toString()
        );
    const statusLabel = fedBill
      ? (FEDERAL_STATUS_LABELS[fedBill.status] ?? formatStatusLabel(fedBill.status))
      : getStateBillStatusDisplayLabel(
          stBill!.status,
          (stBill!.countryId ?? fallbackCountryId) as CountryId,
          stBill!.stateId
        );
    const isOpenVote = fedBill
      ? FEDERAL_OPEN_STATUSES.has(fedBill.status)
      : STATE_OPEN_STATUSES.has(stBill!.status);

    if (isOpenVote && prediction.resolvedVote == null) {
      hasActiveOutlook = true;
    }

    const timing = formatTurnTiming(prediction.computedAtTurn, dateCtx);
    const voteDisplay = resolveVoteDisplay(prediction);
    const isRecent =
      isOpenVote || (timing.turnsAgo != null && timing.turnsAgo <= RECENT_VOTE_WINDOW_TURNS);

    items.push({
      id: prediction._id.toString(),
      billTitle: title,
      billHref,
      scopeLabel: isFederal ? "Federal" : "Regional",
      statusLabel,
      isOpenVote,
      turnLabel: timing.turnLabel,
      relativeTiming: timing.relative,
      gameMonth: timing.gameMonth,
      voteLabel: voteDisplay.label,
      voteTone: voteDisplay.tone,
      governorOutreach: prediction.governorOutreachTurn != null,
      forces: prediction.forces,
      donorsPlainText: describeDonorsPull(prediction.donorsLabel, prediction.forces.donors),
      expandByDefault: items.length === 0 && isRecent,
    });
  }

  return { items, hasActiveOutlook };
}

export async function NppForecastCard({
  nppId,
  countryId = "US",
  dateCtx,
  hasLegislativeOffice = false,
}: {
  nppId: ObjectId;
  countryId?: CountryId;
  dateCtx?: TurnDateContext | null;
  hasLegislativeOffice?: boolean;
}) {
  const { items, hasActiveOutlook } = await loadRecentPredictions(nppId, countryId, dateCtx);

  if (items.length === 0) {
    return (
      <section>
        <SectionHeader>Legislative voting record</SectionHeader>
        <p className="text-body text-muted">
          No recorded legislative votes yet.
          {hasLegislativeOffice ? " Their votes on upcoming bills will appear here once cast." : ""}
        </p>
      </section>
    );
  }

  return <NppVoteRecordList items={items} hasActiveOutlook={hasActiveOutlook} />;
}
