import test from "node:test";
import assert from "node:assert/strict";
import { analyzeHand } from "../public/shared/assistant.js";

const card = (rank, suit) => ({ rank, suit });

test("l’assistant estime l’équité avec les cartes privées et les cartes communes", () => {
  const analysis = analyzeHand([card(14, "♠"), card(14, "♥")], [card(2, "♣"), card(7, "♦"), card(9, "♠")], 2, 80);
  assert.equal(analysis.currentName, "Paire d’as");
  assert.equal(analysis.estimated, true);
  assert.ok(analysis.equity >= 0 && analysis.equity <= 1);
  assert.ok(analysis.winRate >= 0 && analysis.winRate <= 1);
  assert.equal(typeof analysis.advice, "string");
});

test("l’assistant repère un tirage quinte avec un as bas", () => {
  const analysis = analyzeHand([card(14, "♠"), card(5, "♥")], [card(2, "♣"), card(3, "♦"), card(4, "♠")], 1, 25);
  assert.ok(analysis.draws.some((draw) => draw.includes("quinte")));
});
