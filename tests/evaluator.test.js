import test from "node:test";
import assert from "node:assert/strict";
import { compareHands, describeHand, evaluateBest } from "../shared/evaluate.js";

const c = (rank, suit = "♠") => ({ rank, suit });

test("l’évaluateur classe les combinaisons dans l’ordre officiel", () => {
  const hands = [
    [c(14), c(11, "♥"), c(9, "♦"), c(6, "♣"), c(3)],
    [c(14), c(14, "♥"), c(9), c(6), c(3)],
    [c(14), c(14, "♥"), c(9), c(9, "♥"), c(3)],
    [c(14), c(14, "♥"), c(14, "♦"), c(9), c(3)],
    [c(6), c(5, "♥"), c(4, "♦"), c(3, "♣"), c(2)],
    [c(14), c(11), c(9), c(6), c(3)].map((card) => ({ ...card, suit: "♥" })),
    [c(14), c(14, "♥"), c(14, "♦"), c(9), c(9, "♥")],
    [c(14), c(14, "♥"), c(14, "♦"), c(14, "♣"), c(9)],
    [c(14), c(13), c(12), c(11), c(10)]
  ];
  const results = hands.map(evaluateBest);
  assert.deepEqual(results.map((hand) => hand.category), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  for (let index = 1; index < results.length; index += 1) assert.ok(compareHands(results[index], results[index - 1]) > 0);
  assert.equal(describeHand(results.at(-1)), "Quinte flush royale");
});

test("l’as peut être la carte basse d’une quinte", () => {
  const wheel = evaluateBest([c(14), c(2, "♥"), c(3, "♦"), c(4, "♣"), c(5)]);
  assert.equal(wheel.category, 4);
  assert.deepEqual(wheel.kickers, [5]);
});

test("la meilleure combinaison de cinq cartes parmi sept est retenue", () => {
  const hand = evaluateBest([c(2), c(2, "♥"), c(2, "♦"), c(2, "♣"), c(14), c(14, "♥"), c(13)]);
  assert.equal(hand.category, 7);
  assert.deepEqual(hand.kickers, [2, 14]);
});

test("deux brelans parmi sept cartes forment un full", () => {
  const hand = evaluateBest([c(14), c(14, "♥"), c(14, "♦"), c(13), c(13, "♥"), c(13, "♦"), c(2)]);
  assert.equal(hand.category, 6);
  assert.deepEqual(hand.kickers, [14, 13]);
});

test("les kickers départagent deux paires de même rang", () => {
  const acesKingsQueen = evaluateBest([c(14), c(14, "♥"), c(13), c(13, "♥"), c(12)]);
  const acesKingsJack = evaluateBest([c(14, "♦"), c(14, "♣"), c(13, "♦"), c(13, "♣"), c(11)]);
  assert.ok(compareHands(acesKingsQueen, acesKingsJack) > 0);
});

test("les cartes dupliquées et les formats incomplets sont refusés", () => {
  assert.throws(() => evaluateBest([c(2), c(2), c(3), c(4), c(5)]), /deux fois/);
  assert.throws(() => evaluateBest([c(2), c(3), c(4), c(5)]), /cinq et sept/);
});
