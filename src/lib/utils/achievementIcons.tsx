import {
  ACHIEVEMENT_SPRITES,
  getSpriteRuns,
  type AchievementSpriteKey,
} from "./achievementPixelSprites";

export type { AchievementSpriteKey } from "./achievementPixelSprites";
export { ACHIEVEMENT_SPRITES } from "./achievementPixelSprites";

/**
 * Direct mapping from every seeded achievement slug to its bespoke 16x16
 * 8-bit pixel sprite. Passing `slug` to `<AchievementIcon>` guarantees that
 * legacy database documents with older icon names still render their new
 * custom pixel badge before or after database seeding.
 */
export const ACHIEVEMENT_SLUG_SPRITES: Readonly<Record<string, AchievementSpriteKey>> = {
  // Special & Eras
  alpha_tester: "pixel_alpha_flask",
  beta1_veteran: "pixel_beta1_shield",
  beta2_veteran: "pixel_beta2_helmet",
  iteration4_founder: "pixel_iter1_capitol",
  iteration2_veteran: "pixel_iter2_globe",
  iteration3_pioneer: "pixel_iter3_skyline",
  multi_iteration_veteran: "pixel_multi_era",
  patreon_supporter_plus: "pixel_patreon_spark",
  wiki_contributor: "pixel_wiki_tome",
  iron_triangle: "pixel_iron_triangle",
  turn_one: "pixel_turn_one_rocket",
  night_shift: "pixel_night_shift",
  completionist: "pixel_completionist_gem",
  scotus_died_in_office: "pixel_scotus_hourglass",
  died_in_office_justice: "pixel_scotus_hourglass",
  perennial_candidate: "pixel_perennial_hat",
  razors_edge: "pixel_razors_edge",
  landslide_victory: "pixel_landslide_wave",

  // Campaign
  taking_the_oath: "pixel_taking_oath",
  first_fundraise: "pixel_first_fundraise",
  fundraiser: "pixel_fundraiser",
  big_fundraiser: "pixel_big_fundraiser",
  campaigner: "pixel_campaigner",
  campaign_veteran: "pixel_campaign_veteran",
  grassroots: "pixel_grassroots",
  pollster: "pixel_pollster",
  poll_addict: "pixel_poll_addict",
  advertiser: "pixel_advertiser",
  ad_blitz: "pixel_ad_blitz",
  rested: "pixel_rested",
  century_club: "pixel_century_club",
  action_legend: "pixel_action_legend",

  // Elections & Offices
  first_candidate: "pixel_first_candidate",
  house_candidate: "pixel_house_candidate",
  senate_candidate: "pixel_senate_candidate",
  governor_candidate: "pixel_governor_candidate",
  president_candidate: "pixel_president_candidate",
  presidential_nominee: "pixel_presidential_nominee",
  house_member: "pixel_house_member",
  senator: "pixel_senator",
  governor: "pixel_governor",
  state_senator: "pixel_state_senator",
  president: "pixel_president",
  vice_president: "pixel_vice_president",
  head_of_government: "pixel_head_of_government",
  chamber_leader: "pixel_chamber_leader",
  coalition_builder: "pixel_coalition_builder",
  three_terms: "pixel_three_terms",
  ten_elections: "pixel_ten_elections",
  cabinet_seat: "pixel_cabinet_seat",
  central_banker: "pixel_central_banker",
  party_founder: "pixel_party_founder",
  supreme_court_justice: "pixel_scotus_justice",
  scotus_justice: "pixel_scotus_justice",
  international_leader: "pixel_international_leader",
  impeachment_filer: "pixel_impeachment_filer",

  // Legislature
  first_bill: "pixel_first_bill",
  lawmaker: "pixel_lawmaker",
  prolific_lawmaker: "pixel_prolific_lawmaker",
  veteran_legislator: "pixel_veteran_legislator",
  cosponsor: "pixel_cosponsor",
  bi_partisan: "pixel_bi_partisan",
  veto_pen: "pixel_veto_pen",

  // Influence & Media
  influencer: "pixel_influencer",
  power_broker: "pixel_power_broker",
  barnstormer: "pixel_barnstormer",
  first_subscriber: "pixel_first_subscriber",
  popular: "pixel_popular",
  celebrity: "pixel_celebrity",
  first_post: "pixel_first_post",
  wire_regular: "pixel_wire_regular",
  commenter: "pixel_commenter",
  pundit_pro: "pixel_pundit_pro",
  policy_shift: "pixel_policy_shift",

  // Economy & Corporations
  millionaire: "pixel_millionaire",
  decamillionaire: "pixel_decamillionaire",
  centimillionaire: "pixel_centimillionaire",
  dollar_billionaire: "pixel_dollar_billionaire",
  big_spender: "pixel_big_spender",
  donor: "pixel_donor",
  corner_office: "pixel_corner_office",
  corporate_founder: "pixel_corporate_founder",
  dealmaker: "pixel_dealmaker",
  ipo_bell: "pixel_ipo_bell",
  market_debut: "pixel_market_debut",
  bond_investor: "pixel_bond_investor",
  fund_investor: "pixel_fund_investor",
  bondholder: "pixel_bondholder",
  dividend_day: "pixel_dividend_day",

  // Milestones & Contests
  elder_statesman: "pixel_elder_statesman",
  built_different: "pixel_built_different",
  onboarded: "pixel_onboarded",
  hall_of_famer: "pixel_hall_of_famer",
  speaker_candidate: "pixel_speaker_candidate",
  party_leader: "pixel_party_leader",
  war_commander: "pixel_war_commander",
  contest_podium: "pixel_contest_podium",
  contest_first_win: "pixel_contest_first_win",
  contest_repeat_winner: "pixel_contest_repeat_winner",
  contest_winning_streak: "pixel_contest_winning_streak",
  contest_versatile_winner: "pixel_contest_versatile",
  contest_cross_iteration: "pixel_contest_cross_iter",
};

/**
 * Fallback mapping for historical Lucide icon names stored on older DB rows
 * or retired season recap snapshots.
 */
const LEGACY_LUCIDE_SPRITES: Readonly<Record<string, AchievementSpriteKey>> = {
  AudioLines: "pixel_pundit_pro",
  Award: "pixel_contest_podium",
  Badge: "pixel_house_member",
  BadgeDollarSign: "pixel_millionaire",
  Banknote: "pixel_big_fundraiser",
  Bed: "pixel_rested",
  Bird: "pixel_senator",
  BookOpen: "pixel_wiki_tome",
  Briefcase: "pixel_cabinet_seat",
  Building2: "pixel_corner_office",
  ChartNoAxesColumnIncreasing: "pixel_pollster",
  CircleCheck: "pixel_house_candidate",
  CircleDollarSign: "pixel_first_fundraise",
  ClipboardCheck: "pixel_onboarded",
  Coins: "pixel_fundraiser",
  Crown: "pixel_president",
  Dumbbell: "pixel_built_different",
  Eye: "pixel_first_subscriber",
  FilePenLine: "pixel_cosponsor",
  FileText: "pixel_first_bill",
  Flag: "pixel_party_founder",
  FlagTriangleRight: "pixel_first_candidate",
  FlaskConical: "pixel_alpha_flask",
  Gem: "pixel_dollar_billionaire",
  Gift: "pixel_patreon_spark",
  GraduationCap: "pixel_elder_statesman",
  HandCoins: "pixel_big_spender",
  HandHeart: "pixel_donor",
  Handshake: "pixel_dealmaker",
  Heart: "pixel_popular",
  History: "pixel_beta2_helmet",
  Hourglass: "pixel_scotus_hourglass",
  House: "pixel_state_senator",
  Landmark: "pixel_central_banker",
  Medal: "pixel_three_terms",
  Megaphone: "pixel_advertiser",
  MessageCircle: "pixel_commenter",
  Moon: "pixel_night_shift",
  Newspaper: "pixel_first_post",
  PiggyBank: "pixel_dividend_day",
  RefreshCw: "pixel_policy_shift",
  Rocket: "pixel_iter1_capitol",
  Scale: "pixel_scotus_justice",
  ScrollText: "pixel_lawmaker",
  Shield: "pixel_governor",
  Sparkles: "pixel_influencer",
  Sprout: "pixel_grassroots",
  Star: "pixel_celebrity",
  Target: "pixel_campaigner",
  Tornado: "pixel_barnstormer",
  Triangle: "pixel_iron_triangle",
  Trophy: "pixel_completionist_gem",
  Tv: "pixel_presidential_nominee",
  Users: "pixel_party_leader",
  Vote: "pixel_governor_candidate",
};

const SPRITE_LOOKUP: Record<string, AchievementSpriteKey> = {
  ...Object.fromEntries(
    (Object.keys(ACHIEVEMENT_SPRITES) as AchievementSpriteKey[]).map((key) => [key, key])
  ),
  ...LEGACY_LUCIDE_SPRITES,
};

/** Explicit icon registry validating seeded achievement icon names and fallbacks. */
export const ACHIEVEMENT_ICONS: Readonly<Record<string, AchievementSpriteKey>> = SPRITE_LOOKUP;

const FALLBACK_SPRITE: AchievementSpriteKey = "pixel_contest_podium";

export function resolveAchievementSpriteKey(name: string, slug?: string): AchievementSpriteKey {
  if (name in ACHIEVEMENT_SPRITES) {
    return name as AchievementSpriteKey;
  }
  if (slug && slug in ACHIEVEMENT_SLUG_SPRITES) {
    return ACHIEVEMENT_SLUG_SPRITES[slug]!;
  }
  if (name in SPRITE_LOOKUP) {
    return SPRITE_LOOKUP[name]!;
  }
  return FALLBACK_SPRITE;
}

export function AchievementIcon({
  name,
  slug,
  className,
  title,
}: {
  name: string;
  slug?: string;
  className?: string;
  title?: string;
}) {
  const spriteKey = resolveAchievementSpriteKey(name, slug);
  const runs = getSpriteRuns(spriteKey) ?? [];

  return (
    <svg
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      aria-hidden={title ? undefined : "true"}
      role={title ? "img" : undefined}
      aria-label={title}
      className={className}
    >
      {title ? <title>{title}</title> : null}
      {runs.map((run) => (
        <rect
          key={`${run.y}-${run.x}`}
          x={run.x}
          y={run.y}
          width={run.w}
          height={1}
          fill={run.fill}
        />
      ))}
    </svg>
  );
}
