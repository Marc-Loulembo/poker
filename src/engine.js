import { randomInt } from "node:crypto";
import { compareHands, evaluateBest } from "../shared/evaluate.js";

export const SUITS = ["♠", "♥", "♦", "♣"];
export const RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

export function createDeck(random = randomInt) {
  const deck = SUITS.flatMap((suit) => RANKS.map((rank) => ({ rank, suit })));
  for (let index = deck.length - 1; index > 0; index -= 1) {
    const swap = random(index + 1);
    [deck[index], deck[swap]] = [deck[swap], deck[index]];
  }
  return deck;
}

function nextIndex(players, after, predicate) {
  for (let step = 1; step <= players.length; step += 1) {
    const index = (after + step + players.length) % players.length;
    if (predicate(players[index])) return index;
  }
  return -1;
}

function pay(player, amount, game) {
  const contribution = Math.min(amount, player.chips);
  player.chips -= contribution;
  player.streetBet += contribution;
  player.handBet += contribution;
  player.allIn = player.chips === 0;
  game.pot += contribution;
  return contribution;
}

function draw(game) {
  const card = game.deck.pop();
  if (!card) throw new Error("Le paquet est épuisé.");
  return card;
}

function burn(game) { draw(game); }

function survivors(game) {
  return game.players.filter((player) => !player.folded);
}

function actable(game) {
  return game.players.filter((player) => !player.folded && !player.allIn);
}

function assignOddChips(game, eligible) {
  const n = game.players.length;
  return [...eligible].sort((a, b) => {
    const distanceA = (a.seat - game.dealerSeat + n) % n || n;
    const distanceB = (b.seat - game.dealerSeat + n) % n || n;
    return distanceA - distanceB;
  });
}

function award(game, amount, eligible, handRanks = null) {
  let winners = eligible;
  if (handRanks) {
    let best = null;
    winners = [];
    for (const player of eligible) {
      const hand = handRanks.get(player.id);
      const compared = best ? compareHands(hand, best) : 1;
      if (compared > 0) {
        best = hand;
        winners = [player];
      } else if (compared === 0) winners.push(player);
    }
  }
  const ordered = assignOddChips(game, winners);
  const share = Math.floor(amount / ordered.length);
  let remainder = amount % ordered.length;
  for (const player of ordered) {
    const chips = share + (remainder > 0 ? 1 : 0);
    player.chips += chips;
    remainder -= remainder > 0 ? 1 : 0;
  }
  return ordered.map((player) => player.id);
}

function finish(game, winnerIds, method, pots = []) {
  game.stage = "finished";
  game.phase = "showdown";
  game.turnIndex = -1;
  game.turnEndsAt = null;
  game.winnerIds = winnerIds;
  game.result = { method, pots, winnerIds };
  return game;
}

function awardUncontested(game, winner) {
  const amount = game.players.reduce((sum, player) => sum + player.handBet, 0);
  winner.chips += amount;
  return finish(game, [winner.id], "fold", [{ amount, eligibleIds: [winner.id], winnerIds: [winner.id] }]);
}

export function calculatePots(players) {
  const levels = [...new Set(players.map((player) => player.handBet).filter((bet) => bet > 0))].sort((a, b) => a - b);
  const pots = [];
  const refunds = [];
  let previous = 0;
  for (const level of levels) {
    const contributors = players.filter((player) => player.handBet >= level);
    const amount = (level - previous) * contributors.length;
    previous = level;
    if (contributors.length === 1) {
      refunds.push({ playerId: contributors[0].id, amount });
      continue;
    }
    const eligible = contributors.filter((player) => !player.folded);
    if (!eligible.length) throw new Error("Pot sans joueur éligible : état de main incohérent.");
    pots.push({ amount, eligibleIds: eligible.map((player) => player.id) });
  }
  return { pots, refunds, uncalledTotal: refunds.reduce((sum, item) => sum + item.amount, 0) };
}

function buildPots(game) {
  const breakdown = calculatePots(game.players);
  for (const refund of breakdown.refunds) {
    const player = game.players.find((item) => item.id === refund.playerId);
    player.chips += refund.amount;
  }
  return breakdown;
}

function settleShowdown(game) {
  const { pots, refunds } = buildPots(game);
  const ranks = new Map();
  for (const player of survivors(game)) ranks.set(player.id, evaluateBest([...player.holeCards, ...game.board]));
  const totalWinners = new Set();
  for (const pot of pots) {
    const eligible = pot.eligibleIds.map((id) => game.players.find((player) => player.id === id));
    pot.winnerIds = award(game, pot.amount, eligible, ranks);
    pot.winnerIds.forEach((id) => totalWinners.add(id));
  }
  game.pot = pots.reduce((sum, pot) => sum + pot.amount, 0);
  game.refunds = refunds;
  game.handRanks = Object.fromEntries([...ranks].map(([id, hand]) => [id, hand]));
  return finish(game, [...totalWinners], "showdown", pots);
}

function revealNextStreet(game) {
  if (game.phase === "preflop") {
    burn(game);
    game.board.push(draw(game), draw(game), draw(game));
    game.phase = "flop";
  } else if (game.phase === "flop") {
    burn(game);
    game.board.push(draw(game));
    game.phase = "turn";
  } else if (game.phase === "turn") {
    burn(game);
    game.board.push(draw(game));
    game.phase = "river";
  } else {
    return settleShowdown(game);
  }
  for (const player of game.players) {
    player.streetBet = 0;
    player.actedAtBet = null;
  }
  game.currentBet = 0;
  game.minRaise = game.bigBlind;
  return null;
}

function progress(game, afterIndex = game.turnIndex) {
  if (survivors(game).length === 1) return awardUncontested(game, survivors(game)[0]);

  const canAct = actable(game);
  if (canAct.length === 0 || (canAct.length === 1 && canAct[0].streetBet === game.currentBet)) {
    while (game.phase !== "river") {
      revealNextStreet(game);
      if (game.stage === "finished") return game;
    }
    return settleShowdown(game);
  }

  const roundComplete = canAct.every((player) => player.actedAtBet === game.currentBet && player.streetBet === game.currentBet);
  if (roundComplete) {
    if (game.phase === "river") return settleShowdown(game);
    revealNextStreet(game);
    if (survivors(game).length === 1) return awardUncontested(game, survivors(game)[0]);
    const first = nextIndex(game.players, game.dealerSeat, (player) => !player.folded && !player.allIn);
    game.turnIndex = first;
  } else {
    const next = nextIndex(game.players, afterIndex, (player) => !player.folded && !player.allIn && (player.actedAtBet !== game.currentBet || player.streetBet < game.currentBet));
    game.turnIndex = next;
  }
  if (game.turnIndex < 0) return progress(game, game.dealerSeat);
  game.turnEndsAt = null;
  return game;
}

export function startHand(players, settings, previousDealerSeat = -1, riggedDeck = null) {
  const seats = players.filter((player) => player.chips > 0);
  if (seats.length < 2) throw new Error("Il faut au moins deux joueurs avec des jetons pour lancer une main.");
  seats.forEach((player, seat) => {
    player.seat = seat;
    player.folded = false;
    player.allIn = false;
    player.actedAtBet = null;
    player.streetBet = 0;
    player.handBet = 0;
    player.holeCards = [];
    player.blind = "";
  });
  const deck = riggedDeck ? [...riggedDeck] : createDeck();
  if (deck.length < 52 || new Set(deck.map((card) => `${card.rank}${card.suit}`)).size !== 52) {
    throw new Error("Le paquet doit contenir 52 cartes distinctes.");
  }
  const game = {
    stage: "betting",
    phase: "preflop",
    players: seats,
    board: [],
    deck,
    pot: 0,
    currentBet: 0,
    minRaise: settings.bigBlind,
    smallBlind: settings.smallBlind,
    bigBlind: settings.bigBlind,
    dealerSeat: nextIndex(seats, previousDealerSeat, () => true),
    turnIndex: -1,
    turnEndsAt: null,
    winnerIds: [],
    result: null,
    history: []
  };

  for (let card = 0; card < 2; card += 1) {
    for (const player of seats) player.holeCards.push(draw(game));
  }
  const headsUp = seats.length === 2;
  const smallSeat = headsUp ? game.dealerSeat : nextIndex(seats, game.dealerSeat, () => true);
  const bigSeat = nextIndex(seats, smallSeat, () => true);
  const small = seats[smallSeat];
  const big = seats[bigSeat];
  small.blind = "SB";
  big.blind = "BB";
  pay(small, settings.smallBlind, game);
  pay(big, settings.bigBlind, game);
  game.currentBet = Math.max(small.streetBet, big.streetBet);
  const firstToAct = headsUp ? game.dealerSeat : nextIndex(seats, bigSeat, () => true);
  game.turnIndex = nextIndex(seats, firstToAct - 1, (player) => !player.folded && !player.allIn);
  if (game.turnIndex < 0) {
    game.turnIndex = nextIndex(seats, game.dealerSeat, (player) => !player.folded && !player.allIn);
  }
  return actable(game).length <= 1 ? progress(game, game.dealerSeat) : game;
}

export function getLegalActions(game, player) {
  if (!game || game.stage !== "betting" || game.players[game.turnIndex]?.id !== player?.id) return null;
  const toCall = Math.max(0, game.currentBet - player.streetBet);
  const maxTo = player.streetBet + player.chips;
  const minimumTo = game.currentBet === 0 ? game.bigBlind : game.currentBet + game.minRaise;
  const raiseReopened = player.actedAtBet === null || game.currentBet - player.actedAtBet >= game.minRaise;
  const canRaise = raiseReopened && maxTo > game.currentBet && (maxTo >= minimumTo || maxTo === player.streetBet + player.chips);
  return {
    toCall,
    currentBet: game.currentBet,
    minRaiseTo: minimumTo,
    maxRaiseTo: maxTo,
    canCheck: toCall === 0,
    canCall: toCall > 0,
    canRaise,
    canAllIn: player.chips > 0
  };
}

export function applyAction(game, playerId, action) {
  if (!game || game.stage !== "betting") return { ok: false, error: "Aucune action n’est attendue." };
  const player = game.players[game.turnIndex];
  if (!player || player.id !== playerId) return { ok: false, error: "Ce n’est pas votre tour." };
  const legal = getLegalActions(game, player);
  if (!action || typeof action.type !== "string") return { ok: false, error: "Action invalide." };
  const type = action.type;
  let contribution = 0;

  if (type === "fold") {
    player.folded = true;
    player.actedAtBet = game.currentBet;
  } else if (type === "check") {
    if (!legal.canCheck) return { ok: false, error: "Vous devez suivre la mise ou vous coucher." };
    player.actedAtBet = game.currentBet;
  } else if (type === "call") {
    if (!legal.canCall) return { ok: false, error: "Aucune mise à suivre." };
    contribution = pay(player, legal.toCall, game);
    player.actedAtBet = game.currentBet;
  } else if (type === "raise" || type === "bet" || type === "all-in") {
    const target = type === "all-in" ? player.streetBet + player.chips : action.amount;
    if (!Number.isSafeInteger(target) || target <= game.currentBet) {
      if (type === "all-in" && target <= game.currentBet) {
        contribution = pay(player, player.chips, game);
        player.actedAtBet = game.currentBet;
      } else return { ok: false, error: "Le montant doit dépasser la mise actuelle." };
    } else {
      if (!legal.canRaise) return { ok: false, error: "Une relance n’est pas autorisée dans cette situation." };
      if (target > legal.maxRaiseTo) return { ok: false, error: "La relance dépasse vos jetons disponibles." };
      const minimum = game.currentBet === 0 ? game.bigBlind : game.currentBet + game.minRaise;
      const isAllIn = target === legal.maxRaiseTo;
      if (target < minimum && !isAllIn) return { ok: false, error: `La mise minimale est de ${minimum} jetons.` };
      const previousCurrent = game.currentBet;
      contribution = pay(player, target - player.streetBet, game);
      game.currentBet = player.streetBet;
      const raiseSize = game.currentBet - previousCurrent;
      if (raiseSize >= game.minRaise) {
        game.minRaise = raiseSize;
      }
      player.actedAtBet = game.currentBet;
    }
  } else {
    return { ok: false, error: "Action inconnue." };
  }

  game.history.push({ playerId: player.id, type, amount: contribution, phase: game.phase, at: Date.now() });
  progress(game, player.seat);
  return { ok: true, game };
}

export function handSummary(game) {
  return {
    phase: game.phase,
    pot: game.pot,
    board: game.board,
    winners: game.winnerIds,
    result: game.result,
    hands: game.handRanks ?? {},
    actions: game.history
  };
}
