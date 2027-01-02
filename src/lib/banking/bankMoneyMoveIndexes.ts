export const BANK_MONEY_MOVE_OPEN_INDEX = {
  collection: "bankMoneyMoves",
  keys: { status: 1, turn: 1, createdAt: 1 },
  options: {
    name: "bankMoneyMoves_open_turn_createdAt",
    partialFilterExpression: { status: { $in: ["open", "partial"] } },
  },
} as const;

export const BANK_MONEY_MOVE_OPEN_CREATED_AT_TURN_INDEX = {
  collection: "bankMoneyMoves",
  keys: { status: 1, createdAt: 1, turn: 1 },
  options: {
    name: "bankMoneyMoves_open_createdAt_turn",
    partialFilterExpression: { status: { $in: ["open", "partial"] } },
  },
} as const;

export const BANK_MONEY_MOVE_UNPROJECTED_APPLIED_INDEX = {
  collection: "bankMoneyMoves",
  keys: { projectionsCompletedAt: 1, createdAt: 1 },
  options: {
    name: "bankMoneyMoves_unprojected_applied",
    partialFilterExpression: { status: "applied", "projections.0": { $exists: true } },
  },
} as const;

export const CORPORATIONS_RESOLUTION_CLAIMED_INDEX = {
  collection: "corporations",
  keys: { "bankCharter.resolutionClaimedTurn": 1 },
  options: {
    name: "corporations_bankCharter_resolutionClaimedTurn",
    partialFilterExpression: { "bankCharter.resolutionClaimedTurn": { $exists: true } },
  },
} as const;
