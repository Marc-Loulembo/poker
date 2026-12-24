export const HAND_NAMES = [
  "Carte haute",
  "Paire",
  "Deux paires",
  "Brelan",
  "Quinte",
  "Couleur",
  "Full",
  "Carré",
  "Quinte flush"
];

const rankName = (rank) => ({ 14: "as", 13: "roi", 12: "dame", 11: "valet" })[rank] ?? String(rank);
const pluralName = (rank) => rank === 14 ? "as" : `${rankName(rank)}s`;

function straightHigh(ranks) {
  const unique = [...new Set(ranks)].sort((a, b) => b - a);
  if (unique.includes(14)) unique.push(1);
  for (let index = 0; index <= unique.length - 5; index += 1) {
    if (unique[index] - unique[index + 4] === 4) return unique[index];
  }
  return 0;
}

export function compareHands(left, right) {
  if (left.category !== right.category) return left.category - right.category;
  const length = Math.max(left.kickers.length, right.kickers.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (left.kickers[index] ?? 0) - (right.kickers[index] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

function evaluateFive(cards) {
  const ranks = cards.map((card) => card.rank).sort((a, b) => b - a);
  const counts = new Map();
  for (const rank of ranks) counts.set(rank, (counts.get(rank) ?? 0) + 1);
  const groups = [...counts].map(([rank, count]) => ({ rank, count }))
    .sort((a, b) => b.count - a.count || b.rank - a.rank);
  const flush = cards.every((card) => card.suit === cards[0].suit);
  const straight = straightHigh(ranks);
  let category;
  let kickers;

  if (flush && straight) [category, kickers] = [8, [straight]];
  else if (groups[0].count === 4) [category, kickers] = [7, [groups[0].rank, groups[1].rank]];
  else if (groups[0].count === 3 && groups[1].count >= 2) [category, kickers] = [6, [groups[0].rank, groups[1].rank]];
  else if (flush) [category, kickers] = [5, ranks];
  else if (straight) [category, kickers] = [4, [straight]];
  else if (groups[0].count === 3) [category, kickers] = [3, [groups[0].rank, ...groups.slice(1).map((group) => group.rank).sort((a, b) => b - a)]];
  else if (groups[0].count === 2 && groups[1].count === 2) {
    const pairs = groups.filter((group) => group.count === 2).map((group) => group.rank).sort((a, b) => b - a);
    [category, kickers] = [2, [...pairs, groups.find((group) => group.count === 1).rank]];
  } else if (groups[0].count === 2) {
    [category, kickers] = [1, [groups[0].rank, ...groups.filter((group) => group.count === 1).map((group) => group.rank).sort((a, b) => b - a)]];
  } else [category, kickers] = [0, ranks];

  return { category, kickers, name: HAND_NAMES[category], cards };
}

export function evaluateBest(cards) {
  if (!Array.isArray(cards) || cards.length < 5 || cards.length > 7) {
    throw new RangeError("L’évaluation nécessite entre cinq et sept cartes.");
  }
  const unique = new Set(cards.map((card) => `${card.rank}:${card.suit}`));
  if (unique.size !== cards.length) throw new RangeError("Une main ne peut pas contenir deux fois la même carte.");

  let best = null;
  const selection = [];
  function choose(start) {
    if (selection.length === 5) {
      const current = evaluateFive(selection);
      if (!best || compareHands(current, best) > 0) best = current;
      return;
    }
    for (let index = start; index <= cards.length - (5 - selection.length); index += 1) {
      selection.push(cards[index]);
      choose(index + 1);
      selection.pop();
    }
  }
  choose(0);
  return best;
}

export function describeHand(hand) {
  if (!hand) return "En attente des cartes";
  const high = hand.kickers[0];
  switch (hand.category) {
    case 8: return high === 14 ? "Quinte flush royale" : `Quinte flush au ${rankName(high)}`;
    case 7: return `Carré de ${pluralName(high)}`;
    case 6: return `Full aux ${pluralName(high)} par les ${pluralName(hand.kickers[1])}`;
    case 5: return `Couleur haute ${rankName(high)}`;
    case 4: return `Quinte au ${rankName(high)}`;
    case 3: return `Brelan de ${pluralName(high)}`;
    case 2: return `Deux paires, ${pluralName(high)} et ${pluralName(hand.kickers[1])}`;
    case 1: return high === 14 ? "Paire d’as" : `Paire de ${pluralName(high)}`;
    default: return `Carte haute ${rankName(high)}`;
  }
}
