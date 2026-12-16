export const BANK_MONEY_MOVE_OPEN_INDEX = {
  collection: "bankMoneyMoves",
  keys: { status: 1, turn: 1, createdAt: 1 },
  options: {
    name: "bankMoneyMoves_open_turn_createdAt",
    partialFilterExpression: { status: { $in: ["open", "partial"] } },
  },
} as const;
