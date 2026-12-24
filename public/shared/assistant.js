import { compareHands, describeHand, evaluateBest } from "../../shared/evaluate.js";

const suits = ["♠", "♥", "♦", "♣"];
const ranks = Array.from({ length: 13 }, (_item, index) => index + 2);

function bestPartialName(cards) {
  if (cards.length >= 5) return describeHand(evaluateBest(cards));
  const counts = new Map();
  const suitCounts = new Map();
  for (const card of cards) {
    counts.set(card.rank, (counts.get(card.rank) ?? 0) + 1);
    suitCounts.set(card.suit, (suitCounts.get(card.suit) ?? 0) + 1);
  }
  const groups = [...counts.values()].sort((a, b) => b - a);
  if (groups[0] === 4) return "Carré";
  if (groups[0] === 3 && groups[1] === 2) return "Full";
  if (groups[0] === 3) return "Brelan";
  if (groups[0] === 2 && groups[1] === 2) return "Deux paires";
  if (groups[0] === 2) return "Paire";
  if (Math.max(0, ...suitCounts.values()) >= 4) return "Tirage couleur possible";
  const unique = [...new Set(cards.map((card) => card.rank === 14 ? 1 : card.rank))].sort((a, b) => a - b);
  let longest = 1;
  let current = 1;
  for (let index = 1; index < unique.length; index += 1) {
    current = unique[index] === unique[index - 1] + 1 ? current + 1 : 1;
    longest = Math.max(longest, current);
  }
  return longest >= 4 ? "Tirage quinte possible" : "Carte haute";
}

function randomDeck(excluded) {
  const deck = suits.flatMap((suit) => ranks.map((rank) => ({ rank, suit })))
    .filter((card) => !excluded.has(`${card.rank}:${card.suit}`));
  for (let index = deck.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [deck[index], deck[swap]] = [deck[swap], deck[index]];
  }
  return deck;
}

export function analyzeHand(holeCards, board, opponentCount, iterations = 700) {
  if (!Array.isArray(holeCards) || holeCards.length !== 2) throw new Error("Les cartes privées sont indisponibles.");
  const known = [...holeCards, ...board];
  const currentName = bestPartialName(known);
  const flushCount = Math.max(0, ...suits.map((suit) => known.filter((card) => card.suit === suit).length));
  const uniqueRankSet = new Set(known.map((card) => card.rank));
  if (uniqueRankSet.has(14)) uniqueRankSet.add(1);
  const uniqueRanks = [...uniqueRankSet].sort((a, b) => a - b);
  const straightDraw = uniqueRanks.some((rank) => {
    const window = [rank, rank + 1, rank + 2, rank + 3, rank + 4];
    return window.filter((item) => uniqueRanks.includes(item)).length >= 4;
  });
  const hasFlushDraw = flushCount === 4 && board.length < 5;
  const draws = [];
  if (hasFlushDraw) draws.push("Il vous manque une carte de la même couleur pour une couleur.");
  if (straightDraw) draws.push("Vous avez quatre cartes sur cinq pour une quinte possible.");

  let equity = 1;
  let winRate = 1;
  let tieRate = 0;
  if (opponentCount > 0 && board.length <= 5) {
    let equityTotal = 0;
    let wins = 0;
    let ties = 0;
    for (let run = 0; run < iterations; run += 1) {
      const deck = randomDeck(new Set(known.map((card) => `${card.rank}:${card.suit}`)));
      let cursor = 0;
      const fullBoard = [...board];
      while (fullBoard.length < 5) fullBoard.push(deck[cursor++]);
      const own = evaluateBest([...holeCards, ...fullBoard]);
      let best = own;
      let tied = [own];
      for (let index = 0; index < opponentCount; index += 1) {
        const hand = evaluateBest([deck[cursor++], deck[cursor++], ...fullBoard]);
        const compare = compareHands(hand, best);
        if (compare > 0) { best = hand; tied = [hand]; }
        else if (compare === 0) tied.push(hand);
      }
      const compareOwn = compareHands(own, best);
      if (compareOwn === 0) {
        if (tied.length === 1) wins += 1;
        else ties += 1;
        equityTotal += 1 / tied.length;
      }
    }
    equity = equityTotal / iterations;
    winRate = wins / iterations;
    tieRate = ties / iterations;
  }
  const advice = equity >= 0.6 ? "Main intéressante" : equity >= 0.32 ? "Main moyenne" : "Main faible";
  return { currentName, equity, winRate, tieRate, draws, advice, estimated: opponentCount > 0 };
}
