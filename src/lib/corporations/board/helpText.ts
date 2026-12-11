/**
 * Player facing explanations for the board tab.
 *
 * One source for every "?" hint and for the "What the board does" card, so a
 * rule change updates the copy in one place. Plain sentences, no jargon, and
 * no dash characters.
 */

export type BoardHelpKey =
  | "overview"
  | "seats"
  | "elections"
  | "committees"
  | "dividendPolicy"
  | "agenda"
  | "resolutions"
  | "investmentAuthority"
  | "powers"
  | "chair"
  | "defense"
  | "observers"
  | "recall"
  | "ceoPay"
  | "audit";

export const BOARD_HELP: Record<BoardHelpKey, string> = {
  overview:
    "The board is the group that can block the CEO. Directors approve the dividend, large spending, CEO pay and big deals. Shareholders choose the directors in elections, so owning shares gives you a vote.",
  seats:
    "One director holds each seat for 48 turns. A vacant seat can be filled at the end of any turn where at least one shareholder is running for it. Each seat also earns the director a fee, paid by the company.",
  elections:
    "Any shareholder with at least one share can run. Votes are weighted by shares, and super shares count extra. A company that holds shares votes through its CEO. Results come at the end of the turn.",
  committees:
    "Committees split the board's work: audit checks the books, compensation sets director pay, nomination picks candidates, executive handles urgent calls. A filled board assigns them automatically.",
  dividendPolicy:
    "The board approves the dividend rate the CEO proposes. A higher rate pays you cash each turn. A lower rate keeps money in the company and can raise the share price. The board sees the recommended rate, not a forced one.",
  agenda:
    "Agenda items are the board's meeting topics: dividend changes, purchases, sales, a CEO confidence vote, policy changes, spin offs and mergers. Directors vote on each item, and the result appears here.",
  resolutions:
    "A resolution is a formal request from a shareholder. If it passes, the board must act on it. Binding resolutions carry more weight than advisory ones.",
  investmentAuthority:
    "The board sets how much the company can spend on an investment without asking again. A stronger board allows larger deals.",
  powers:
    "These are the levers the board holds over the company: approving the budget, blocking a sale, and calling a CEO confidence vote. They exist to stop one person from acting alone.",
  chair:
    "The chair runs meetings and breaks ties. The chair seat gives one director extra influence and a larger fee.",
  defense:
    "Defenses make a takeover harder. A poison pill dilutes a buyer who passes 15%. A golden parachute pays the CEO if they are removed. Both protect the current team and can lower the share price.",
  observers:
    "An observer may sit in on meetings but cannot vote. A holder with 5% or more can be appointed, so large outside investors still get a voice.",
  recall:
    "Shareholders can remove a director before the term ends. A petition starts the vote, and a majority of shares decides it. This is how investors replace a director who does not act for them.",
  ceoPay:
    "Directors review the CEO salary each term. The board can approve, cut or reject it. High pay drains cash and can lower the share price, so this is a check on the CEO.",
  audit:
    "The audit report scores the books, the controls and the disclosures. A weak score warns investors that the numbers may not be reliable.",
};

/** Short bullets for the card at the top of the board tab. */
export const BOARD_OVERVIEW_POINTS: readonly string[] = [
  "Directors approve the dividend, big spending, CEO pay and major deals.",
  "Shareholders elect directors, and every share is a vote.",
  "Owning shares gives you a say in how the company is run.",
];

export function boardHelp(key: BoardHelpKey): string {
  return BOARD_HELP[key];
}
