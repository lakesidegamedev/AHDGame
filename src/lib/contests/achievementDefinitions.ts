export const CONTEST_ACHIEVEMENTS = [
  {
    slug: "contest_podium",
    name: "On the Podium",
    description: "Earn an awarded placing in a contest.",
    icon: "pixel_contest_podium",
  },
  {
    slug: "contest_first_win",
    name: "First Across the Line",
    description: "Win a contest for the first time.",
    icon: "pixel_contest_first_win",
  },
  {
    slug: "contest_repeat_winner",
    name: "Returning Champion",
    description: "Win three contest rounds across any categories or iterations.",
    icon: "pixel_contest_repeat_winner",
  },
  {
    slug: "contest_winning_streak",
    name: "Three in a Row",
    description: "Win three consecutive weekly rounds of the same contest in one iteration.",
    icon: "pixel_contest_winning_streak",
  },
  {
    slug: "contest_versatile_winner",
    name: "All-Round Champion",
    description: "Win contests in three different categories.",
    icon: "pixel_contest_versatile",
  },
  {
    slug: "contest_cross_iteration",
    name: "Champion Through the Ages",
    description: "Win a contest in two different iterations.",
    icon: "pixel_contest_cross_iter",
  },
] as const;
