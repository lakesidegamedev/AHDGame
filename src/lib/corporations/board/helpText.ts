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
  | "audit"
  | "ceoLeadership";

export const BOARD_HELP: Record<BoardHelpKey, string> = {
  overview:
    "The board oversees the CEO on behalf of shareholders. Shareholders elect the directors in board elections. Directors appoint the CEO, review the CEO through confidence votes, set the CEO salary, approve the dividend, large spending and big deals.",
  seats:
    "One director holds each seat for 48 turns. A vacant seat can be filled at the end of any turn where at least one shareholder is running for it. Each seat also earns the director a fee, paid by the company.",
  elections:
    "Any shareholder with at least one share can run, but a sitting director can only run for re-election in their own seat. Votes are weighted by shares, and super shares count extra. Shareholders can oppose a candidate or cancel their vote. Board seat elections stay open for at least 6 turns before results.",
  committees:
    "Committees split the board's work: audit checks the books, compensation sets director pay, nomination picks candidates, executive handles urgent calls. A filled board assigns them automatically.",
  dividendPolicy:
    "The board approves the dividend rate the CEO proposes. A higher rate pays you cash each turn. A lower rate keeps money in the company and can raise the share price. The board sees the recommended rate, not a forced one.",
  agenda:
    "Agenda items are board topics: dividends, purchases, sales, CEO confidence, policy, spin offs, mergers and WVR. Directors vote on each item; a vote settles on the next turn once all seated directors vote, or after 6 turns. Raising WVR needs a simple majority of common votes; lowering or removing it needs a simple majority of weighted votes. Class consent votes stay open for at least 6 turns.",
  resolutions:
    "A resolution is a formal request from a shareholder. If it passes, the board must act on it. Binding resolutions carry more weight than advisory ones.",
  investmentAuthority:
    "The board sets how much the company can spend on an investment without asking again. A stronger board allows larger deals.",
  powers:
    "These are the levers the board holds over the company: approving the budget, blocking a sale, and calling a CEO confidence vote. They exist to stop one person from acting alone.",
  chair:
    "The chair runs meetings and breaks ties. The seated directors elect the chair by vote for a term of half a director term, only the chair can use the Director desk, and a chair vote stays open for at least 6 turns. When all seated directors have voted, the chair is confirmed on the next turn.",
  defense:
    "Defenses make a takeover harder. A poison pill dilutes a buyer who passes 15%. A golden parachute pays the CEO if they are removed. Both protect the current team and can lower the share price.",
  observers:
    "An observer may sit in on meetings but cannot vote. A holder with 5% or more can be appointed, so large outside investors still get a voice.",
  recall:
    "The board chair or CEO can open one vote to remove a director every 24 turns, and both roles share that cooldown. Shareholders vote FOR or AGAINST, weighted by their shares. After at least 6 turns, it carries if FOR reaches 60% of the shares voted FOR or AGAINST; otherwise it is void.",
  ceoPay:
    "The board sets the CEO salary. The board chair can approve, cut or reject pay on the board's behalf. High pay drains cash and can lower the share price, so this is a check on the CEO.",
  audit:
    "The audit report scores the books, the controls and the disclosures. A weak score warns investors that the numbers may not be reliable.",
  ceoLeadership:
    "Shareholders elect directors. Directors appoint the CEO by majority vote with one equal vote each; the vote settles on the next turn once all seated directors vote, or after 6 turns. Directors review the CEO through confidence votes and set the CEO salary. If a confidence vote fails, the CEO is removed, the share price drops 5% for 20 turns, and that person cannot return for 48 turns.",
};

export function boardHelp(key: BoardHelpKey): string {
  return BOARD_HELP[key];
}
