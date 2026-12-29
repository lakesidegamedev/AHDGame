/** The national question as the country page shows it. */
import type { Db, ObjectId } from "mongodb";
import type { CountryId, GovernmentType } from "@/lib/constants/countries";
import { getCabinetPositions } from "@/lib/constants/cabinetPositions";
import { resolveCabinetRoster } from "@/lib/cabinet/rosterEra";
import { getCountryStateCollection } from "@/lib/db/collections/countryState";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { isSittingLeader } from "@/lib/governorOffice/isSittingLeader";
import { EUROPEAN_TREATY_NAMES } from "@/lib/internationalOrganizations/europeanIntegration/rules/treatyDecisions";
import { buildCharacterHref, buildNppHref } from "@/lib/utils/profileUrls";
import { questionYear } from "./nationalQuestion";
import { readQuestionInputs, type OfficeHolder } from "./reading";
import { NATIONAL_QUESTIONS } from "./rules/catalog";
import {
  averageApproval,
  chapterFor,
  chapterVerdict,
  heldTraits,
  openingAfter,
  type ChapterVerdict,
  type NationalEffects,
  type QuestionSideDef,
} from "./rules/chapters";
import { EVENT_RESPONSE_TURNS, SETTLE_APPROVAL, openEventIn } from "./rules/decisions";
import {
  CRISIS_RESPONSE_TURNS,
  questionSide,
  questionZone,
  type QuestionSide,
  type QuestionZone,
} from "./rules/ladder";
import { netPull, questionMovers, standingEffects, turnsToCrisis } from "./rules/movers";

export interface HolderView {
  name: string;
  avatarUrl: string | null;
  href: string;
}

export interface MoverView {
  key: string;
  side: QuestionSide;
  /** The office, or the body that passed the law. */
  role: string;
  /** The law or treaty. Absent when a person is pulling. */
  title: string | null;
  holder: HolderView | null;
  href: string;
  text: string;
  pull: number;
}

interface SideView {
  /** Felt more the further the country goes this way. */
  effects: NationalEffects;
  name: string;
  toward: string;
}

/** A finished question and how the country came out of it. */
export interface PastQuestionView {
  id: string;
  title: string;
  years: string;
  side: QuestionSide | null;
  toward: string | null;
  /** What it was made permanent as, if it was. */
  settledAs: string | null;
  verdict: ChapterVerdict;
}

interface ChoiceView {
  label: string;
  effects: NationalEffects;
}

export interface NationalQuestionView {
  title: string;
  prompt: string;
  left: SideView;
  right: SideView;
  position: number;
  side: QuestionSide | null;
  zone: QuestionZone;
  pull: number;
  turnsToCrisis: number | null;
  movers: MoverView[];
  /** Laws and offices that could pull but do not now. */
  idle: string[];
  traits: {
    id: string;
    name: string;
    description: string;
    ending: string | null;
    effects: NationalEffects;
  }[];
  standing: Required<NationalEffects>;
  decider: { role: string; holder: HolderView | null };
  event: {
    id: string;
    title: string;
    description: string;
    left: ChoiceView;
    right: ChoiceView;
    turnsLeft: number;
  } | null;
  crisis: {
    side: QuestionSide;
    trait: string;
    traitDescription: string;
    approvalNeeded: number;
    canSettle: boolean;
    turnsLeft: number;
  } | null;
  /** Newest first. */
  past: PastQuestionView[];
  /** When the next question comes and how this one is going. Null when no other follows. */
  next: { year: number; verdict: ChapterVerdict; approval: number } | null;
  governmentType: GovernmentType;
  canDecide: boolean;
}

const LEGISLATURES: Partial<Record<CountryId, string>> = {
  US: "Congress",
  PL: "Sejm",
  YU: "Federal Assembly",
};

function leaderTitle(governmentType: GovernmentType, seats: ReadonlyMap<string, string>): string {
  if (governmentType === "presidential") return "President";
  if (governmentType !== "onePartyState") return "Prime Minister";
  return seats.get("firstSecretary") ?? seats.get("president") ?? "National leader";
}

async function loadPortraits(
  db: Db,
  holders: readonly OfficeHolder[]
): Promise<(holder: OfficeHolder | null | undefined) => HolderView | null> {
  const characterIds = holders.flatMap((holder) => holder.characterId ?? []);
  const nppIds = holders.flatMap((holder) => (holder.characterId ? [] : (holder.nppId ?? [])));
  const projection = { name: 1, avatarUrl: 1, sequentialId: 1 } as const;
  const [characters, npps] = await Promise.all([
    charactersCollection(db)
      .find({ _id: { $in: characterIds } }, { projection })
      .toArray(),
    nppsCollection(db)
      .find({ _id: { $in: nppIds } }, { projection })
      .toArray(),
  ]);
  const byId = <T extends { _id: ObjectId }>(rows: readonly T[], id: ObjectId) =>
    rows.find((row) => row._id.equals(id));
  return (holder) => {
    if (!holder) return null;
    if (holder.characterId) {
      const row = byId(characters, holder.characterId);
      return {
        name: row?.name ?? holder.name,
        avatarUrl: row?.avatarUrl ?? null,
        href: buildCharacterHref(row ?? { _id: holder.characterId }),
      };
    }
    if (!holder.nppId) return null;
    const row = byId(npps, holder.nppId);
    return {
      name: row?.name ?? holder.name,
      avatarUrl: row?.avatarUrl ?? null,
      href: buildNppHref(row ?? { _id: holder.nppId }),
    };
  };
}

const sideView = ({ name, toward, effects }: QuestionSideDef): SideView => ({
  effects,
  name,
  toward,
});

export async function loadNationalQuestion(
  db: Db,
  countryId: CountryId,
  currentTurn: number,
  viewerCharacterId: ObjectId | null
): Promise<NationalQuestionView | null> {
  const chapters = NATIONAL_QUESTIONS[countryId];
  if (!chapters) return null;
  const [row, approval, year] = await Promise.all([
    getCountryStateCollection(db).findOne(
      { _id: countryId },
      { projection: { governmentType: 1, nationalQuestion: 1 } }
    ),
    governmentApprovalsCollection(db).findOne(
      { _id: countryId },
      { projection: { approvalRating: 1 } }
    ),
    questionYear(db),
  ]);
  const state = row?.nationalQuestion;
  const chapter = chapters.find((candidate) => candidate.id === state?.chapterId);
  if (!row || !state || !chapter || year === null) return null;
  const { governmentType } = row;
  const reading = (await readQuestionInputs(db, [{ id: countryId, governmentType }], year)).get(
    countryId
  );
  if (!reading) return null;

  const movers = questionMovers(chapter, reading);
  const active = movers.flatMap((mover) =>
    mover.kind === "minister" ? (reading.ministers.get(mover.source) ?? []) : []
  );
  const portrait = await loadPortraits(db, [
    ...active,
    ...(reading.leader ? [reading.leader] : []),
  ]);
  const seats = new Map(
    resolveCabinetRoster(getCabinetPositions(countryId), year).map((seat) => [seat.id, seat.name])
  );
  const page = `/country/${countryId.toLowerCase()}`;
  const pull = netPull(movers, state.position);
  const event = openEventIn(chapter, state);
  const { crisis } = state;
  const opening = openingAfter(chapter, state.history);
  const oneParty = governmentType === "onePartyState";
  const latest = Math.max(year, chapter.fromYear);
  const nextYear = chapters
    .map((candidate) => candidate.fromYear)
    .filter((from) => from > latest && chapterFor(chapters, from, oneParty)?.fromYear === from)
    .sort((a, b) => a - b)[0];
  const approvalSoFar = averageApproval(state);

  return {
    title: opening?.title ?? chapter.title,
    prompt: opening?.prompt ?? chapter.prompt,
    left: sideView(chapter.left),
    right: sideView(chapter.right),
    position: state.position,
    side: questionSide(state.position),
    zone: questionZone(state.position),
    pull: crisis ? 0 : pull,
    turnsToCrisis: crisis ? null : turnsToCrisis(state, pull),
    movers: movers.map((mover): MoverView => {
      const base = {
        key: `${mover.kind}-${mover.source}`,
        side: mover.side,
        text: mover.text,
        pull: mover.pull,
      };
      if (mover.kind === "minister") {
        const holder = portrait(reading.ministers.get(mover.source));
        const role = seats.get(mover.source) ?? "Minister";
        return { ...base, role, title: null, holder, href: holder?.href ?? `${page}/executive` };
      }
      if (mover.kind === "treaty") {
        return {
          ...base,
          role: "Treaty",
          title: EUROPEAN_TREATY_NAMES[mover.source as keyof typeof EUROPEAN_TREATY_NAMES],
          holder: null,
          href: "/world/diplomacy",
        };
      }
      return {
        ...base,
        role: LEGISLATURES[countryId] ?? "Parliament",
        title: chapter.laws.find((law) => law.lawId === mover.source)?.name ?? "National law",
        holder: null,
        href: `${page}/policy`,
      };
    }),
    idle: [
      ...chapter.laws.map((law) => ({ source: law.lawId, name: law.name })),
      ...chapter.ministers.map(({ positionId }) => ({
        source: positionId,
        name: seats.get(positionId) ?? "Minister",
      })),
    ]
      .filter(({ source }) => !movers.some((mover) => mover.source === source))
      .map(({ name }) => name),
    traits: heldTraits(chapters, state).map((trait) => ({
      id: trait.id,
      name: trait.name,
      description: trait.description,
      ending: trait.endsWhen?.text ?? null,
      effects: trait.effects,
    })),
    standing: standingEffects(chapters, state),
    decider: { role: leaderTitle(governmentType, seats), holder: portrait(reading.leader) },
    event:
      event && state.event
        ? {
            id: event.id,
            title: event.title,
            description: event.description,
            left: event.left,
            right: event.right,
            turnsLeft: Math.max(0, EVENT_RESPONSE_TURNS - (currentTurn - state.event.openedTurn)),
          }
        : null,
    crisis: crisis
      ? {
          side: crisis.side,
          trait: chapter[crisis.side].settlesInto.name,
          traitDescription: chapter[crisis.side].settlesInto.description,
          approvalNeeded: SETTLE_APPROVAL,
          canSettle: (approval?.approvalRating ?? 0) >= SETTLE_APPROVAL,
          turnsLeft: Math.max(0, CRISIS_RESPONSE_TURNS - (currentTurn - crisis.openedTurn)),
        }
      : null,
    past: state.history
      .flatMap((outcome, index): PastQuestionView[] => {
        const past = chapters.find((candidate) => candidate.id === outcome.chapterId);
        if (!past) return [];
        const side = outcome.side && past[outcome.side];
        return [
          {
            id: outcome.chapterId,
            title: openingAfter(past, state.history.slice(0, index))?.title ?? past.title,
            years: `${outcome.fromYear} to ${outcome.toYear}`,
            side: outcome.side,
            toward: side ? side.toward : null,
            settledAs: outcome.settled && side ? side.settlesInto.name : null,
            verdict: outcome.verdict,
          },
        ];
      })
      .reverse(),
    next:
      nextYear === undefined || approvalSoFar === null
        ? null
        : { year: nextYear, verdict: chapterVerdict(state), approval: approvalSoFar },
    governmentType,
    canDecide: viewerCharacterId ? await isSittingLeader(db, countryId, viewerCharacterId) : false,
  };
}
