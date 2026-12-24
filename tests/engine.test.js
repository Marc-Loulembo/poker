import test from "node:test";
import assert from "node:assert/strict";
import { applyAction, createDeck, getLegalActions, startHand } from "../src/engine.js";

const settings = { startingStack: 100, smallBlind: 5, bigBlind: 10 };
const players = (...stacks) => stacks.map((chips, index) => ({ id: `p${index}`, name: `Joueur ${index}`, chips }));
const action = (game, playerId, type, amount) => {
  const result = applyAction(game, playerId, amount === undefined ? { type } : { type, amount });
  assert.equal(result.ok, true, result.error);
  return result.game;
};
const card = (rank, suit) => ({ rank, suit });
const riggedDeck = (drawOrder) => {
  const used = new Set(drawOrder.map((item) => `${item.rank}:${item.suit}`));
  const remainder = createDeck().filter((item) => !used.has(`${item.rank}:${item.suit}`));
  return [...remainder, ...[...drawOrder].reverse()];
};

test("la blind et le premier joueur à parler sont corrects en heads-up", () => {
  const seats = players(100, 100);
  const game = startHand(seats, settings);
  assert.equal(game.dealerSeat, 0);
  assert.equal(seats[0].streetBet, 5);
  assert.equal(seats[1].streetBet, 10);
  assert.equal(game.turnIndex, 0);
  assert.equal(getLegalActions(game, seats[0]).toCall, 5);
});

test("le bouton et les blinds avancent à la main suivante", () => {
  const seats = players(100, 100, 100);
  const first = startHand(seats, settings);
  const second = startHand(seats, settings, first.dealerSeat);
  assert.equal(first.dealerSeat, 0);
  assert.equal(second.dealerSeat, 1);
  assert.equal(seats[2].blind, "SB");
  assert.equal(seats[0].blind, "BB");
});

test("les joueurs suivent la mise, passent et avancent jusqu’au flop", () => {
  const seats = players(100, 100);
  let game = startHand(seats, settings);
  game = action(game, "p0", "call");
  assert.equal(game.turnIndex, 1);
  game = action(game, "p1", "check");
  assert.equal(game.phase, "flop");
  assert.equal(game.board.length, 3);
  assert.equal(game.turnIndex, 1);
});

test("une mise inférieure au minimum est rejetée sauf tapis incomplet", () => {
  const seats = players(100, 15);
  let game = startHand(seats, settings);
  const invalid = applyAction(game, "p0", { type: "raise", amount: 15 });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /minimale/);
  game = action(game, "p0", "call");
  assert.equal(game.turnIndex, 1);
  game = action(game, "p1", "all-in");
  game = action(game, "p0", "call");
  assert.ok(["flop", "turn", "river", "showdown"].includes(game.phase));
});

test("les joueurs couchés perdent le pot et la main se termine sans dévoiler", () => {
  const seats = players(100, 100, 100);
  let game = startHand(seats, settings);
  const current = game.players[game.turnIndex];
  game = action(game, current.id, "fold");
  const next = game.players[game.turnIndex];
  game = action(game, next.id, "fold");
  assert.equal(game.stage, "finished");
  assert.equal(game.result.method, "fold");
  assert.equal(game.winnerIds.length, 1);
  assert.equal(game.board.length, 0);
});

test("les tapis créent un pot principal et un pot secondaire cohérents", () => {
  const seats = players(20, 100, 100);
  let game = startHand(seats, settings);
  assert.equal(game.players[game.turnIndex].id, "p0");
  game = action(game, "p0", "call");
  game = action(game, "p1", "call");
  game = action(game, "p2", "check");
  assert.equal(game.phase, "flop");
  game = action(game, "p1", "all-in");
  game = action(game, "p2", "all-in");
  game = action(game, "p0", "all-in");
  assert.equal(game.stage, "finished");
  assert.deepEqual(game.result.pots.map((pot) => pot.amount), [60, 160]);
  assert.deepEqual(game.result.pots.map((pot) => pot.eligibleIds.length), [3, 2]);
  assert.equal(game.result.pots.reduce((sum, pot) => sum + pot.amount, 0), 220);
  assert.equal(seats.reduce((sum, player) => sum + player.chips, 0), 220);
});

test("les mises non suivies sont rendues au joueur et les jetons sont conservés", () => {
  const seats = players(50, 30);
  let game = startHand(seats, settings);
  game = action(game, "p0", "all-in");
  game = action(game, "p1", "all-in");
  assert.equal(game.stage, "finished");
  assert.equal(game.refunds[0].amount, 20);
  assert.equal(game.pot, 60);
  assert.equal(seats.reduce((sum, player) => sum + player.chips, 0), 80);
});

test("deux tapis incomplets cumulés rouvrent l’action de relance", () => {
  const seats = players(100, 100, 25, 30);
  let game = startHand(seats, settings);
  game = action(game, "p3", "call");
  game = action(game, "p0", "call");
  game = action(game, "p1", "call");
  game = action(game, "p2", "check");
  assert.equal(game.phase, "flop");

  game = action(game, "p1", "bet", 10);
  game = action(game, "p2", "all-in");
  assert.equal(game.currentBet, 15);
  game = action(game, "p3", "all-in");
  assert.equal(game.currentBet, 20);
  game = action(game, "p0", "call");
  const reopened = getLegalActions(game, seats[1]);
  assert.equal(reopened.canRaise, true);
});

test("un pot impair partagé donne le jeton restant au premier gagnant après le bouton", () => {
  const deck = riggedDeck([
    card(14, "♠"), card(14, "♦"), card(13, "♦"),
    card(14, "♥"), card(14, "♣"), card(12, "♦"),
    card(9, "♣"), card(2, "♦"), card(2, "♣"), card(3, "♠"),
    card(8, "♥"), card(4, "♥"), card(7, "♠"), card(6, "♣")
  ]);
  const seats = players(100, 100, 100);
  const blinds = { smallBlind: 1, bigBlind: 2 };
  let game = startHand(seats, blinds, -1, deck);
  game = action(game, "p0", "call");
  game = action(game, "p1", "call");
  game = action(game, "p2", "check");
  game = action(game, "p1", "bet", 3);
  game = action(game, "p2", "call");
  game = action(game, "p0", "call");
  assert.equal(game.phase, "turn");
  for (const id of ["p1", "p2", "p0"]) game = action(game, id, "check");
  assert.equal(game.phase, "river");
  for (const id of ["p1", "p2", "p0"]) game = action(game, id, "check");
  assert.equal(game.stage, "finished");
  assert.equal(game.pot, 15);
  assert.deepEqual(game.result.pots[0].winnerIds, ["p1", "p0"]);
  assert.equal(seats[1].chips, 103);
  assert.equal(seats[0].chips, 102);
  assert.equal(seats[2].chips, 95);
});

test("une action hors tour et un check face à une mise sont refusés", () => {
  const game = startHand(players(100, 100), settings);
  assert.equal(applyAction(game, "p1", { type: "check" }).ok, false);
  assert.equal(applyAction(game, "p0", { type: "check" }).ok, false);
});

test("le paquet contient cinquante-deux cartes uniques", () => {
  const deck = createDeck();
  assert.equal(deck.length, 52);
  assert.equal(new Set(deck.map((card) => `${card.rank}${card.suit}`)).size, 52);
});
