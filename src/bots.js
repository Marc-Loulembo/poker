import { analyzeHand } from "../public/shared/assistant.js";
import { getLegalActions } from "./engine.js";

const EQUITY_SAMPLES = 180;

function raiseAction(game, legal) {
  const raiseSize = Math.max(game.minRaise, Math.ceil((game.pot + legal.toCall) * 0.55));
  const target = Math.min(legal.maxRaiseTo, Math.max(legal.minRaiseTo, game.currentBet + raiseSize));
  return target >= legal.maxRaiseTo
    ? { type: "all-in" }
    : { type: game.currentBet === 0 ? "bet" : "raise", amount: target };
}

export function chooseBotAction(game, player) {
  const legal = getLegalActions(game, player);
  if (!legal) return { type: "fold" };

  const opponents = game.players.filter((seat) => seat.id !== player.id && !seat.folded).length;
  const equity = analyzeHand(player.holeCards, game.board, opponents, EQUITY_SAMPLES).equity;
  const potOdds = legal.toCall > 0 ? legal.toCall / (game.pot + legal.toCall) : 0;
  const strength = equity - potOdds;

  if (legal.toCall > 0) {
    if (strength < (legal.toCall <= game.bigBlind ? -0.035 : 0.035)) return { type: "fold" };
    if (legal.canRaise && equity > 0.7 && Math.random() < 0.28) return raiseAction(game, legal);
    return { type: "call" };
  }

  if (!legal.canRaise) return { type: "check" };
  const valueThreshold = 0.62 + Math.min(opponents - 1, 5) * 0.025;
  const betChance = equity >= 0.76 ? 0.72 : equity >= valueThreshold ? 0.36 : 0;
  return Math.random() < betChance ? raiseAction(game, legal) : { type: "check" };
}
