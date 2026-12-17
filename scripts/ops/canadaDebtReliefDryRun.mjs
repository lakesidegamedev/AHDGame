import assert from "node:assert/strict";

// Ticket #2014, iteration 3, T699 snapshot. No connection or write path.
const budget = {
  cash: 12_573_489_169_416.57,
  face: 4_371_257_012_000,
  annualInterest: 660_668_535_127.5,
  annualDeficit: 1_040_275_110_888.1812,
};
const prime = 0.1075;
const appetite = 1.703;
const baseDemand = 1.2;
const maturities = [
  { turn: 708, face: 466_243_181_000, float: 460_561_662_000, interest: 109_736_470_275 },
  { turn: 720, face: 527_695_516_000, float: 525_580_118_000, interest: 86_882_158_680 },
  { turn: 732, face: 591_721_821_000, float: 591_693_790_000, interest: 99_917_558_417.5 },
  { turn: 744, face: 430_192_247_000, float: 430_184_636_000, interest: 47_452_512_830 },
];
const targetPoolFace = 411_062_706_000 + 9_753_605_000;

// Observed appetite qualifies all pool units at par. Do not extrapolate this
// snapshot model to a partial-fill quote; capacity and rounding would differ.
assert.ok(appetite >= baseDemand);
const first = maturities[0];
assert.ok(targetPoolFace <= first.float);
function scenario(rolloverFace) {
  assert.ok(rolloverFace >= 0 && rolloverFace <= first.float);
  const cashOut = first.face - rolloverFace;
  assert.ok(cashOut <= budget.cash);
  const replacementInterest = rolloverFace * prime;
  const annualSavings = first.interest - replacementInterest;
  return {
    rolloverFace,
    cashOut,
    cashAfter: budget.cash - cashOut,
    faceAfter: budget.face - cashOut,
    replacementInterest,
    annualSavings,
    annualInterest: budget.annualInterest - annualSavings,
    annualDeficit: budget.annualDeficit - annualSavings,
  };
}
const normal = scenario(first.float);
const targeted = scenario(first.float - targetPoolFace);
assert.equal(targeted.cashOut - normal.cashOut, targetPoolFace);
assert.equal(normal.faceAfter - targeted.faceAfter, targetPoolFace);
assert.equal(normal.annualInterest - targeted.annualInterest, targetPoolFace * prime);
assert.equal(normal.annualDeficit - targeted.annualDeficit, targetPoolFace * prime);
const originalFaceDue = maturities.reduce((sum, row) => sum + row.face, 0);
const primaryDeficit = budget.annualDeficit - budget.annualInterest;
console.log(
  JSON.stringify({ maturities, originalFaceDue, primaryDeficit, normal, targeted }, null, 2)
);
