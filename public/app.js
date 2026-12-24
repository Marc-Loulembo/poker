import { analyzeHand } from "/shared/assistant.js";
import { compareHands, describeHand, evaluateBest } from "/shared/evaluate.js";

const $ = (selector) => document.querySelector(selector);
const homeView = $("#home-view");
const roomView = $("#room-view");
const connectionStatus = $("#connection-status");
const connectionLabel = $("#connection-label");
const toast = $("#toast");
const sessionKey = "poker-famille-online-session";
const profileKey = "poker-famille-profile";
const phaseNames = { preflop: "Préflop", flop: "Flop", turn: "Turn", river: "River", showdown: "Résultat" };
let socket;
let roomState = null;
let session = readSession();
let sessionWasReplaced = false;
let toastTimer;
let clockTimer;
let cachedAnalysis = null;
let coachAction = null;

function readSession() {
  try { return JSON.parse(localStorage.getItem(sessionKey)); }
  catch { return null; }
}

function saveSession(value) {
  session = value;
  try { localStorage.setItem(sessionKey, JSON.stringify(value)); }
  catch { showToast("Le navigateur ne permet pas de garder la session après fermeture.", true); }
}

function clearSession() {
  session = null;
  roomState = null;
  try { localStorage.removeItem(sessionKey); } catch { /* Stockage déjà inaccessible. */ }
}

function showToast(message, isError = false) {
  toast.textContent = message;
  toast.classList.toggle("is-error", isError);
  toast.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("is-visible"), 3300);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function rememberProfile(pseudo) {
  try { localStorage.setItem(profileKey, JSON.stringify({ pseudo })); } catch { /* Le pseudo reste dans le formulaire. */ }
}

function restoreProfile() {
  try {
    const pseudo = JSON.parse(localStorage.getItem(profileKey))?.pseudo ?? "";
    $("#create-pseudo").value = pseudo;
    $("#join-pseudo").value = pseudo;
  } catch { /* Un nouveau profil sera saisi dans le formulaire. */ }
}

function emitAck(eventName, payload = {}) {
  return new Promise((resolve) => {
    if (!socket?.connected) return resolve({ ok: false, error: "Connexion au serveur indisponible." });
    const timeout = setTimeout(() => resolve({ ok: false, error: "Le serveur ne répond pas. Réessayez." }), 8000);
    socket.emit(eventName, payload, (response) => {
      clearTimeout(timeout);
      resolve(response ?? { ok: false, error: "Réponse du serveur invalide." });
    });
  });
}

function connectToRoom(response, pseudo) {
  if (!response?.ok) return showToast(response?.error ?? "Impossible d’ouvrir ce salon.", true);
  const token = response.sessionToken ?? session?.sessionToken;
  saveSession({ code: response.code ?? roomState?.code ?? session?.code, sessionToken: token, playerId: response.playerId ?? session?.playerId, pseudo });
  rememberProfile(pseudo);
  showToast("Vous êtes dans le salon.");
}

function setConnection(connected) {
  connectionStatus.classList.toggle("is-online", connected);
  connectionStatus.classList.toggle("is-offline", !connected);
  connectionLabel.textContent = connected ? "Connecté" : "Reconnexion…";
}

function cardMarkup(card, back = false, extraClass = "") {
  if (back) return '<span class="playing-card back" aria-label="Carte cachée">♠</span>';
  const rank = ({ 14: "A", 13: "R", 12: "D", 11: "V" })[card.rank] ?? String(card.rank);
  const red = card.suit === "♥" || card.suit === "♦" ? " red" : "";
  return `<span class="playing-card${red} ${extraClass}" aria-label="${rank} ${card.suit}"><span>${rank}</span><span class="card-suit">${card.suit}</span></span>`;
}

function setRoomState(next) {
  roomState = next;
  homeView.hidden = true;
  roomView.hidden = false;
  $("#room-title").textContent = next.name;
  $("#invite-code").textContent = next.code;
  $("#lobby-code").textContent = next.code;
  $("#game-code").textContent = next.code;
  $("#room-status-label").textContent = next.status === "lobby" ? "SALON PRIVÉ · EN ATTENTE" : "SALON PRIVÉ · EN COURS";
  $("#lobby-panel").hidden = next.status !== "lobby";
  $("#game-view").hidden = next.status !== "playing";
  renderLobby();
  if (next.status === "playing") renderGame();
}

function playerById(id) { return roomState?.players.find((player) => player.id === id); }

function renderLobby() {
  if (!roomState || roomState.status !== "lobby") return;
  const { players, settings, myPlayerId, hostPlayerId } = roomState;
  const isHost = myPlayerId === hostPlayerId;
  $("#seat-counter").textContent = `${players.length} / ${settings.maxPlayers} places`;
  $("#lobby-player-list").innerHTML = players.map((player) => `
    <div class="lobby-player">
      <span class="avatar">${escapeHtml(player.name.slice(0, 1))}</span>
      <span class="lobby-player-main"><b>${escapeHtml(player.name)}${player.id === myPlayerId ? " · vous" : ""}</b><small>${player.isBot ? "Bot intelligent" : player.isHost ? "Hôte" : "Joueur"}</small></span>
      <span class="online-mark${player.connected ? "" : " offline"}" title="${player.connected ? "Connecté" : "Déconnecté"}"></span>
      ${player.isBot ? (isHost ? `<button class="remove-seat" data-remove-bot="${escapeHtml(player.id)}" type="button" title="Retirer ${escapeHtml(player.name)}" aria-label="Retirer ${escapeHtml(player.name)}">×</button>` : "") : player.isHost ? '<span class="host-crown" title="Hôte">♛</span>' : isHost ? `<button class="remove-seat" data-kick="${escapeHtml(player.id)}" type="button" title="Retirer ${escapeHtml(player.name)}" aria-label="Retirer ${escapeHtml(player.name)}">×</button>` : ""}
    </div>`).join("");
  $("#lobby-player-list").querySelectorAll("[data-kick]").forEach((button) => {
    button.addEventListener("click", async () => {
      const response = await emitAck("room:kick", { playerId: button.dataset.kick });
      if (!response.ok) showToast(response.error, true);
    });
  });
  $("#lobby-player-list").querySelectorAll("[data-remove-bot]").forEach((button) => {
    button.addEventListener("click", async () => {
      const response = await emitAck("room:remove-bot", { playerId: button.dataset.removeBot });
      if (!response.ok) showToast(response.error, true);
    });
  });
  $("#lobby-admin").hidden = !isHost;
  $("#close-room").hidden = !isHost;
  $("#add-bot").disabled = players.length >= settings.maxPlayers;
  $("#start-game").disabled = players.filter((player) => player.connected && player.chips > 0).length < settings.minPlayers;
  const form = $("#settings-form");
  for (const [key, value] of Object.entries(settings)) form.elements[key].value = value;
}

function renderGame() {
  if (!roomState?.game) return;
  const game = roomState.game;
  const players = roomState.players;
  const participants = players.filter((player) => player.inHand).sort((a, b) => a.seat - b.seat);
  const phaseLabel = phaseNames[game.phase] ?? game.phase;
  $("#phase-label").textContent = game.stage === "finished" ? "Main terminée" : phaseLabel;
  $("#table-blinds").textContent = `Blinds ${roomState.settings.smallBlind} / ${roomState.settings.bigBlind}`;
  $("#close-game-room").hidden = roomState.myPlayerId !== roomState.hostPlayerId;
  $("#pot-total").textContent = String(game.pot);
  $("#community-cards").innerHTML = Array.from({ length: 5 }, (_item, index) => game.board[index] ? cardMarkup(game.board[index]) : '<span class="playing-card empty" aria-hidden="true"></span>').join("");
  $("#board-caption").textContent = game.board.length === 0 ? "Cartes communes" : `${game.board.length} carte${game.board.length > 1 ? "s" : ""} commune${game.board.length > 1 ? "s" : ""}`;
  const sidePots = [
    ...game.pots.slice(1).map((pot, index) => `Pot secondaire ${index + 1} : ${pot.amount}`),
    ...(game.uncalledTotal > 0 ? [`Mise non suivie : ${game.uncalledTotal}`] : [])
  ].join(" · ");
  $("#side-pot-line").textContent = sidePots;

  const totalSeats = participants.length;
  $("#table-seats").innerHTML = participants.map((player, index) => {
    const angle = (2 * Math.PI * index / totalSeats) - Math.PI / 2;
    const x = 50 + 43 * Math.cos(angle);
    const y = 50 + 35 * Math.sin(angle);
    const isMe = player.id === roomState.myPlayerId;
    const isTurn = player.id === game.turnPlayerId;
    const status = player.folded ? "Couché" : player.allIn ? "Tapis" : isTurn ? (isMe ? "À vous de jouer" : player.isBot ? "Le bot réfléchit…" : "Joue…") : player.handName ?? (player.connected ? "En jeu" : "Reconnexion…");
    const statusClass = player.folded ? "danger" : player.allIn ? "active" : isTurn ? "active" : "";
    const cards = player.holeCards?.length ? player.holeCards.map((card) => cardMarkup(card)).join("") : player.folded || game.stage === "finished" ? "" : cardMarkup(null, true) + cardMarkup(null, true);
    return `<article class="seat-card${isTurn ? " is-turn" : ""}${isMe ? " is-me" : ""}${player.folded ? " is-folded" : ""}" style="--x:${x}%;--y:${y}%">
      <div class="seat-head"><span class="seat-avatar">${escapeHtml(player.name.slice(0, 1))}</span><span class="seat-name">${escapeHtml(player.name)}${isMe ? " · vous" : ""}${player.isBot ? " · bot" : ""}</span>${player.blind ? `<span class="blind-mark">${escapeHtml(player.blind)}</span>` : ""}${player.isDealer ? '<span class="dealer-mark" title="Bouton dealer">D</span>' : ""}</div>
      <div class="seat-stack"><span><b>${player.chips}</b> jetons</span><span>Mise ${player.streetBet}</span></div>
      <div class="seat-status ${statusClass}">${escapeHtml(status)}</div><div class="seat-cards">${cards}</div>
    </article>`;
  }).join("");

  $("#table-player-count").textContent = `${players.length} joueurs`;
  $("#table-player-list").innerHTML = players.map((player) => `<div class="player-line"><span class="online-mark${player.connected ? "" : " offline"}"></span><span>${escapeHtml(player.name)}${player.isBot ? " · bot" : player.isHost ? " ♛" : ""}${player.id === roomState.myPlayerId ? " · vous" : ""}${!player.inHand && player.chips === 0 ? " · éliminé" : ""}</span><b>${player.chips}</b><b class="line-bet">mise ${player.streetBet}</b></div>`).join("");

  renderActions();
  renderActionFeed(game);
  renderResult();
  renderHistory();
  if (!$("#assistant-panel").hidden) renderAssistant();
  updateClock();
}

function renderActionFeed(game) {
  const actionNames = { fold: "se couche", check: "passe", call: "suit", bet: "mise", raise: "relance", "all-in": "fait tapis" };
  const actions = game.actions ?? [];
  $("#action-count").textContent = String(actions.length);
  $("#action-feed-list").innerHTML = actions.length
    ? actions.map((action, index) => {
      const name = playerById(action.playerId)?.name ?? "Joueur";
      const amount = action.amount > 0 ? ` ${action.amount} jetons` : "";
      const phase = phaseNames[action.phase] ?? action.phase;
      return `<div class="action-feed-item${index === actions.length - 1 ? " is-latest" : ""}"><b>${escapeHtml(name)}</b> ${actionNames[action.type] ?? action.type}${amount}<small>${escapeHtml(phase)}</small></div>`;
    }).join("")
    : '<span class="action-feed-empty">Les actions apparaîtront ici.</span>';
  $("#action-feed-list").scrollTop = $("#action-feed-list").scrollHeight;
}

function renderActions() {
  const game = roomState.game;
  const legal = game.legalActions;
  const panel = $("#action-panel");
  panel.hidden = !legal || game.stage !== "betting";
  if (panel.hidden) {
    $("#coach-suggestion").hidden = true;
    coachAction = null;
    return;
  }
  const currentPlayer = playerById(roomState.myPlayerId);
  const callAmount = legal.toCall;
  $("#action-prompt").textContent = callAmount > 0 ? `À suivre : ${callAmount} jeton${callAmount > 1 ? "s" : ""}` : "Vous pouvez passer ou miser";
  $("#action-check-call").hidden = !legal.canCheck && !legal.canCall;
  $("#action-check-call").textContent = legal.canCheck ? "Passer" : `Suivre ${callAmount}`;
  $("#action-check-call").dataset.action = legal.canCheck ? "check" : "call";
  const raiseControl = $("#raise-control");
  const raiseButton = $("#action-raise");
  const minTarget = legal.minRaiseTo;
  const maxTarget = legal.maxRaiseTo;
  const displayMin = Math.min(minTarget, maxTarget);
  raiseControl.hidden = !legal.canRaise;
  raiseButton.hidden = !legal.canRaise;
  if (legal.canRaise) {
    const defaultAmount = Math.max(displayMin, Math.min(maxTarget, minTarget));
    const amountInput = $("#raise-amount");
    const slider = $("#raise-range");
    amountInput.min = displayMin;
    amountInput.max = maxTarget;
    amountInput.value = defaultAmount;
    slider.min = displayMin;
    slider.max = maxTarget;
    slider.value = defaultAmount;
    $("#raise-range-label").textContent = displayMin === maxTarget && maxTarget < minTarget ? `tapis ${maxTarget}` : `${displayMin} – ${maxTarget}`;
    raiseButton.textContent = game.currentBet === 0 ? "Miser" : "Relancer";
  }
  $("#action-allin").hidden = !legal.canAllIn || (maxTarget > game.currentBet && !legal.canRaise);
  $("#action-hint").textContent = currentPlayer ? `${currentPlayer.chips} jetons disponibles · mise actuelle ${game.currentBet}` : "";
  renderCoachSuggestion(currentPlayer, game, legal);
}

function getHandAnalysis(player, opponentCount) {
  const cards = [...player.holeCards, ...roomState.game.board]
    .map((card) => `${card.rank}:${card.suit}`).join("|");
  const key = `${player.id}:${cards}:${opponentCount}`;
  if (cachedAnalysis?.key === key) return cachedAnalysis.value;
  const value = analyzeHand(player.holeCards, roomState.game.board, opponentCount, 420);
  cachedAnalysis = { key, value };
  return value;
}

function renderCoachSuggestion(player, game, legal) {
  const panel = $("#coach-suggestion");
  panel.hidden = !player?.holeCards?.length;
  coachAction = null;
  if (panel.hidden) return;

  try {
    const opponents = roomState.players.filter((item) => item.inHand && !item.folded && item.id !== player.id).length;
    const analysis = getHandAnalysis(player, opponents);
    if (!analysis.estimated) {
      panel.hidden = true;
      return;
    }

    const equity = analysis.equity;
    const potOdds = legal.toCall > 0 ? legal.toCall / (game.pot + legal.toCall) : 0;
    let action;
    let reason;
    let target;

    if (legal.toCall > 0 && legal.canRaise && equity >= Math.max(0.73, potOdds + 0.3)) {
      const desired = Math.max(legal.minRaiseTo, game.currentBet + Math.max(1, Math.ceil((game.pot + legal.toCall) * 0.45)));
      if (desired < legal.maxRaiseTo) {
        target = desired;
        action = { type: game.currentBet === 0 ? "bet" : "raise", amount: target };
        reason = `Votre main est estimée à ${Math.round(equity * 100)} % contre ${opponents} adversaire${opponents > 1 ? "s" : ""}. Elle dépasse largement le seuil de ${Math.round(potOdds * 100)} % pour suivre ; une relance peut faire grossir le pot.`;
      }
    }

    if (!action && legal.toCall > 0) {
      if (equity + 0.02 >= potOdds) {
        action = { type: "call" };
        reason = `Suivre coûte ${legal.toCall} jetons. Dans la simulation, votre chance estimée (${Math.round(equity * 100)} %) atteint le seuil indicatif du pot (${Math.round(potOdds * 100)} %).`;
      } else {
        action = { type: "fold" };
        reason = `Suivre coûte ${legal.toCall} jetons et demande environ ${Math.round(potOdds * 100)} % de chances. La simulation estime votre main à ${Math.round(equity * 100)} % ; garder vos jetons peut être prudent.`;
      }
    }

    if (!action && legal.toCall === 0 && legal.canRaise && equity >= 0.67) {
      const desired = Math.max(legal.minRaiseTo, game.currentBet + Math.max(1, Math.ceil(game.pot * 0.5)));
      if (desired < legal.maxRaiseTo) {
        target = desired;
        action = { type: game.currentBet === 0 ? "bet" : "raise", amount: target };
        reason = `Votre main est estimée à ${Math.round(equity * 100)} % contre ${opponents} adversaire${opponents > 1 ? "s" : ""}. Miser peut faire payer des mains moins fortes.`;
      }
    }

    if (!action) {
      action = { type: "check" };
      reason = legal.toCall > 0
        ? "Aucune mise n’est assez convaincante dans cette estimation ; vous pouvez passer et voir la suite."
        : "Passer ne coûte rien. Vous gardez vos jetons et verrez la prochaine carte commune.";
    }

    coachAction = action;
    const labels = {
      check: "Passer",
      call: `Suivre ${legal.toCall}`,
      fold: "Se coucher",
      bet: `Miser ${target}`,
      raise: `Relancer à ${target}`
    };
    $("#coach-action").textContent = labels[action.type];
    $("#coach-reason").textContent = reason;
  } catch {
    panel.hidden = true;
    coachAction = null;
  }
}

function renderResult() {
  const game = roomState.game;
  const panel = $("#result-panel");
  const done = game.stage === "finished";
  panel.hidden = !done;
  if (!done) return;
  const winners = (game.result?.winnerIds ?? []).map(playerById).filter(Boolean);
  const winnerNames = winners.map((player) => player.name).join(" et ") || "La table";
  const isShowdown = game.result?.method === "showdown";
  const potWinnerSets = (game.pots ?? []).map((pot) => [...(pot.winnerIds ?? [])].sort().join("|"));
  const samePotWinners = potWinnerSets.length > 0 && potWinnerSets.every((set) => set === potWinnerSets[0]);
  $("#result-title").textContent = !isShowdown
    ? `${winnerNames} remporte le pot`
    : game.pots?.length > 1 && !samePotWinners
      ? "Abattage · pots attribués séparément"
      : winners.length > 1
        ? `Pot partagé entre ${winnerNames}`
        : `${winnerNames} remporte la main`;
  const payouts = (game.pots ?? []).map((pot) => {
    const names = pot.winnerIds.map((id) => playerById(id)?.name).filter(Boolean).join(" et ");
    return `${names} : ${pot.amount} jetons`;
  });
  if (!isShowdown) {
    $("#result-reason").textContent = `${winnerNames} remporte les jetons déjà misés, car tous les autres joueurs se sont couchés. La main n’a pas été comparée à l’abattage.`;
    $("#result-hand-details").innerHTML = "<p>Quand tous les adversaires se couchent, le dernier joueur encore dans la main gagne le pot, même sans montrer ses cartes.</p>";
  } else {
    const explanations = [];
    const detailMarkup = (game.pots ?? []).map((pot, index) => {
      const eligible = (pot.eligibleIds ?? []).map(playerById).filter((player) => player?.holeCards?.length === 2).map((player) => ({
        player,
        hand: evaluateBest([...player.holeCards, ...game.board])
      }));
      const winnersForPot = (pot.winnerIds ?? []).map(playerById).filter(Boolean);
      const winningHand = eligible.find(({ player }) => pot.winnerIds?.includes(player.id))?.hand;
      const potLabel = index === 0 ? "Pot principal" : `Pot secondaire ${index}`;

      let reason;
      if (winnersForPot.length > 1) {
        const share = Math.floor(pot.amount / winnersForPot.length);
        const oddChips = pot.amount % winnersForPot.length;
        const split = winnersForPot.map((player, winnerIndex) => `${player.name} ${share + (winnerIndex < oddChips ? 1 : 0)}`).join(" · ");
        const oddNote = oddChips ? ` Le jeton restant va au premier gagnant dans l’ordre à partir du bouton.` : "";
        reason = `${winnersForPot.map((player) => player.name).join(" et ")} partagent ce pot : leur meilleure combinaison de cinq cartes est à égalité (${split} jetons).${oddNote}`;
      } else if (winnersForPot.length === 1 && eligible.length === 1) {
        reason = `${winnersForPot[0].name} est le seul joueur encore éligible à ce pot.`;
      } else if (winnersForPot.length === 1 && winningHand) {
        const winner = winnersForPot[0];
        const defeated = eligible.filter(({ player, hand }) => player.id !== winner.id && compareHands(winningHand, hand) > 0)
          .reduce((strongest, candidate) => !strongest || compareHands(candidate.hand, strongest.hand) > 0 ? candidate : strongest, null);
        reason = defeated
          ? explainHandWin(winner.name, winningHand, defeated.player.name, defeated.hand)
          : `${winner.name} remporte ce pot avec ${describeHand(winningHand)}.`;
      } else {
        reason = "Les joueurs éligibles à ce pot sont affichés ci-dessous.";
      }
      explanations.push(`${potLabel} (${pot.amount} jetons) : ${reason}`);

      const rows = eligible.map(({ player, hand }) => `<li class="showdown-hand"><span><b>${escapeHtml(player.name)}</b><small>${escapeHtml(describeHand(hand))}</small></span><span class="best-five">${hand.cards.map((card) => cardMarkup(card)).join("")}</span></li>`).join("");
      return `<section class="pot-explanation"><h3>${potLabel} · ${pot.amount} jetons</h3><p>${escapeHtml(reason)}</p>${rows ? `<ul>${rows}</ul>` : "<p>Les cartes de cette main ne sont pas disponibles.</p>"}</section>`;
    }).join("");
    $("#result-reason").textContent = explanations.join(" ");
    $("#result-hand-details").innerHTML = detailMarkup || "<p>Aucun détail de pot disponible.</p>";
  }
  const activeStacks = roomState.players.filter((player) => player.chips > 0);
  const tournamentEnd = activeStacks.length < 2;
  const endNote = tournamentEnd && activeStacks.length === 1 ? ` Partie terminée : ${activeStacks[0].name} est le dernier joueur avec des jetons.` : "";
  $("#result-description").textContent = (payouts.join(" · ") || `${game.pot} jetons au pot.`) + endNote;
  const myPlayer = playerById(roomState.myPlayerId);
  const readyPlayers = roomState.players.filter((player) => !player.isBot && player.connected && player.chips > 0);
  const waitingPlayers = readyPlayers.filter((player) => !player.readyForNext);
  const readyCount = readyPlayers.length - waitingPlayers.length;
  const canContinue = roomState.players.filter((player) => player.connected && player.chips > 0).length >= 2;
  const next = $("#next-hand");
  const canDeclareReady = Boolean(myPlayer && !myPlayer.isBot && myPlayer.connected && myPlayer.chips > 0);
  next.hidden = !canDeclareReady || !canContinue;
  next.disabled = !canContinue;
  next.textContent = myPlayer?.readyForNext ? "Annuler mon accord" : "Je suis prêt";
  $("#next-hand-status").textContent = !canContinue
    ? "La partie ne peut pas continuer : il faut au moins deux joueurs connectés avec des jetons."
    : readyPlayers.length === 0
      ? "Les bots sont prêts automatiquement. La main suivante attend un joueur humain encore en jeu."
      : waitingPlayers.length
        ? `${readyCount}/${readyPlayers.length} joueur${readyPlayers.length > 1 ? "s" : ""} prêt${readyCount > 1 ? "s" : ""}. En attente de ${waitingPlayers.map((player) => player.name).join(", ")}. Les bots sont prêts automatiquement.`
        : "Tout le monde est prêt. La main suivante démarre…";
}

function explainHandWin(winnerName, winnerHand, opponentName, opponentHand) {
  const winnerDescription = describeHand(winnerHand);
  const opponentDescription = describeHand(opponentHand);
  if (winnerHand.category !== opponentHand.category) {
    return `${winnerName} gagne avec ${winnerDescription}, qui est au-dessus de ${opponentDescription} dans le classement des combinaisons.`;
  }
  const index = winnerHand.kickers.findIndex((rank, position) => rank !== opponentHand.kickers[position]);
  if (index < 0) return `${winnerName} et ${opponentName} ont la même meilleure combinaison de cinq cartes : le pot doit être partagé.`;
  const category = winnerHand.category;
  const labels = {
    0: index === 0 ? "la carte la plus haute" : `la ${index + 1}ᵉ carte haute`,
    1: index === 0 ? "la hauteur de la paire" : `le kicker n°${index}`,
    2: ["la paire la plus haute", "la seconde paire", "le kicker"][index] ?? "le kicker",
    3: index === 0 ? "la hauteur du brelan" : `le kicker n°${index}`,
    4: "la carte la plus haute de la quinte",
    5: index === 0 ? "la carte la plus haute de la couleur" : `la carte haute n°${index + 1}`,
    6: index === 0 ? "la hauteur du brelan du full" : "la paire du full",
    7: index === 0 ? "la hauteur du carré" : "le kicker du carré",
    8: "la carte la plus haute de la quinte flush"
  };
  const rankName = (rank) => ({ 14: "as", 13: "roi", 12: "dame", 11: "valet" })[rank] ?? String(rank);
  return `Ils ont tous les deux ${winnerDescription}. ${winnerName} l’emporte au départage : ${labels[category] ?? "la carte haute"} (${rankName(winnerHand.kickers[index])}) est plus forte que celle de ${opponentName} (${rankName(opponentHand.kickers[index])}).`;
}

function renderHistory() {
  const history = roomState.history ?? [];
  $("#history-count").textContent = String(history.length);
  $("#history-list").innerHTML = history.map((hand) => {
    const winners = hand.result?.winnerIds.map((id) => hand.players.find((player) => player.id === id)?.name).filter(Boolean).join(" et ") || "—";
    const time = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" }).format(new Date(hand.at));
    const actionCount = hand.actions?.length ?? 0;
    const actionNames = { fold: "se couche", check: "passe", call: "suit", bet: "mise", raise: "relance", "all-in": "tapis" };
    const actions = (hand.actions ?? []).map((action) => {
      const name = hand.players.find((player) => player.id === action.playerId)?.name ?? "Joueur";
      const amount = action.amount > 0 ? ` ${action.amount}` : "";
      return `${name} ${actionNames[action.type] ?? action.type}${amount}`;
    }).join(" · ");
    return `<div class="history-entry"><div><span>Main ${hand.number} · ${time} · ${winners} · ${hand.board.length} cartes · ${actionCount} actions</span><small>${escapeHtml(actions || "Aucune action enregistrée")}</small></div><strong>${hand.pot} jetons</strong></div>`;
  }).join("") || '<div class="history-entry">Les mains terminées apparaîtront ici.</div>';
}

function renderAssistant() {
  const player = playerById(roomState.myPlayerId);
  if (!player?.holeCards?.length) {
    $("#assistant-hand").textContent = "En attente des cartes";
    $("#equity-value").textContent = "—";
    $("#equity-bar").style.width = "0%";
    $("#assistant-advice").textContent = "Votre analyse apparaîtra lorsque vous aurez reçu vos cartes.";
    $("#assistant-draws").replaceChildren();
    return;
  }
  try {
    const opponents = roomState.players.filter((item) => item.inHand && !item.folded && item.id !== player.id).length;
    const analysis = getHandAnalysis(player, opponents);
    $("#assistant-hand").textContent = analysis.currentName;
    $("#equity-value").textContent = analysis.estimated ? `${Math.round(analysis.equity * 100)} %` : "—";
    $("#equity-bar").style.width = analysis.estimated ? `${Math.round(analysis.equity * 100)}%` : "0%";
    const toCall = roomState.game.legalActions?.toCall ?? 0;
    const potOdds = toCall > 0 ? Math.round((toCall / (roomState.game.pot + toCall)) * 100) : 0;
    const context = toCall > 0 ? ` Suivre coûte ${toCall} jetons (seuil indicatif ${potOdds} %).` : "";
    $("#assistant-advice").textContent = analysis.estimated ? `${analysis.advice} · simulation contre ${opponents} adversaire${opponents > 1 ? "s" : ""}.${context}` : "Aucun adversaire actif à comparer.";
    $("#assistant-draws").innerHTML = analysis.draws.map((draw) => `<li>${escapeHtml(draw)}</li>`).join("");
    $("#assistant-lesson").textContent = toCall > 0
      ? `Les cotes du pot donnent un seuil pour suivre : ici environ ${potOdds} %. Comparez-le à l’équité estimée, sans oublier que la simulation reste approximative.`
      : roomState.game.board.length === 0
        ? "Avant le flop, les paires et les cartes hautes assorties ont souvent du potentiel. La position et les mises adverses comptent aussi."
        : analysis.draws.length
          ? "Un tirage peut améliorer votre main aux prochaines cartes. Il reste incertain : comparez toujours son potentiel au prix demandé pour continuer."
          : "Au Texas Hold’em, votre meilleure main utilise cinq cartes parmi vos deux cartes privées et les cartes communes. La force peut encore évoluer.";
  } catch (error) {
    $("#assistant-advice").textContent = "L’analyse privée est momentanément indisponible.";
  }
}

function updateClock() {
  clearInterval(clockTimer);
  const paint = () => {
    if (!roomState?.game?.turnEndsAt || roomState.game.stage !== "betting") {
      $("#turn-clock").textContent = "—";
      return;
    }
    $("#turn-clock").textContent = String(Math.max(0, Math.ceil((roomState.game.turnEndsAt - Date.now()) / 1000)));
  };
  paint();
  clockTimer = setInterval(paint, 500);
}

async function copyInvite() {
  if (!roomState) return;
  const link = `${location.origin}/?salon=${encodeURIComponent(roomState.code)}`;
  const content = `Rejoins ma table de poker : ${roomState.code}\n${link}`;
  try {
    await navigator.clipboard.writeText(content);
    showToast("Code et lien copiés.");
  } catch {
    $("#join-code").value = roomState.code;
    showToast(`Code du salon : ${roomState.code}`);
  }
}

function returnHome(message) {
  clearSession();
  homeView.hidden = false;
  roomView.hidden = true;
  restoreProfile();
  if (message) showToast(message);
}

function installSocketHandlers() {
  socket = window.io({ autoConnect: true, reconnection: true, reconnectionAttempts: Infinity, reconnectionDelayMax: 4000, timeout: 8000 });
  socket.on("connect", async () => {
    if (sessionWasReplaced) {
      socket.disconnect();
      return;
    }
    setConnection(true);
    if (!session?.code || !session?.sessionToken) return;
    const response = await emitAck("room:resume", { code: session.code, sessionToken: session.sessionToken });
    if (!response.ok) return returnHome(response.error);
    saveSession({ ...session, playerId: response.playerId });
  });
  socket.on("disconnect", () => setConnection(false));
  socket.on("connect_error", () => setConnection(false));
  socket.on("room:state", setRoomState);
  socket.on("room:kicked", () => returnHome("L’hôte vous a retiré du salon."));
  socket.on("room:closed", () => returnHome("L’hôte a fermé le salon."));
  socket.on("session:replaced", () => {
    sessionWasReplaced = true;
    socket.disconnect();
    roomState = null;
    homeView.hidden = false;
    roomView.hidden = true;
    setConnection(false);
    connectionLabel.textContent = "Session dans un autre onglet";
    showToast("Cette session a été reprise dans un autre onglet.");
  });
}

$("#create-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const pseudo = form.elements.pseudo.value.trim();
  const settings = Object.fromEntries(["maxPlayers", "startingStack", "smallBlind", "bigBlind", "minPlayers", "turnSeconds"].map((key) => [key, Number(form.elements[key].value)]));
  const response = await emitAck("room:create", { name: form.elements.name.value, pseudo, settings });
  if (response.ok) connectToRoom(response, pseudo); else showToast(response.error, true);
});

$("#join-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const pseudo = form.elements.pseudo.value.trim();
  const response = await emitAck("room:join", { code: form.elements.code.value.trim().toUpperCase(), pseudo });
  if (response.ok) connectToRoom(response, pseudo); else showToast(response.error, true);
});

$("#settings-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const settings = Object.fromEntries(["maxPlayers", "startingStack", "smallBlind", "bigBlind", "minPlayers", "turnSeconds"].map((key) => [key, Number(form.elements[key].value)]));
  const response = await emitAck("room:update-settings", settings);
  showToast(response.ok ? "Paramètres enregistrés." : response.error, !response.ok);
});

$("#start-game").addEventListener("click", async () => {
  const response = await emitAck("room:start");
  if (!response.ok) showToast(response.error, true);
});
$("#add-bot").addEventListener("click", async () => {
  const response = await emitAck("room:add-bot");
  if (!response.ok) showToast(response.error, true);
  else showToast("Bot intelligent ajouté.");
});

$("#close-room").addEventListener("click", async () => {
  if (!window.confirm("Fermer ce salon pour tous les joueurs ?")) return;
  const response = await emitAck("room:close");
  if (!response.ok) showToast(response.error, true);
});
$("#close-game-room").addEventListener("click", async () => {
  if (!window.confirm("Fermer cette table pour tous les joueurs ?")) return;
  const response = await emitAck("room:close");
  if (!response.ok) showToast(response.error, true);
});

$("#leave-room").addEventListener("click", async () => {
  if (!window.confirm("Quitter cette partie ? Vous pourrez revenir avec le même code tant que la partie est en cours.")) return;
  const response = await emitAck("room:leave");
  if (response.ok) returnHome("Vous avez quitté le salon.");
  else showToast(response.error, true);
});

$("#copy-invite").addEventListener("click", copyInvite);
$("#share-game").addEventListener("click", copyInvite);
$("#next-hand").addEventListener("click", async () => {
  const myPlayer = playerById(roomState?.myPlayerId);
  const response = await emitAck("game:ready-next", { ready: !myPlayer?.readyForNext });
  if (!response.ok) showToast(response.error, true);
});

$("#action-fold").addEventListener("click", async () => {
  const response = await emitAck("game:action", { type: "fold" });
  if (!response.ok) showToast(response.error, true);
});
$("#action-check-call").addEventListener("click", async (event) => {
  const response = await emitAck("game:action", { type: event.currentTarget.dataset.action });
  if (!response.ok) showToast(response.error, true);
});
$("#action-raise").addEventListener("click", async () => {
  const game = roomState?.game;
  const target = Number($("#raise-amount").value);
  const response = await emitAck("game:action", { type: game?.currentBet === 0 ? "bet" : "raise", amount: target });
  if (!response.ok) showToast(response.error, true);
});
$("#action-allin").addEventListener("click", async () => {
  const response = await emitAck("game:action", { type: "all-in" });
  if (!response.ok) showToast(response.error, true);
});
$("#apply-suggestion").addEventListener("click", async () => {
  if (!coachAction) return;
  const response = await emitAck("game:action", coachAction);
  if (!response.ok) showToast(response.error, true);
});

$("#raise-range").addEventListener("input", (event) => { $("#raise-amount").value = event.target.value; });
$("#raise-amount").addEventListener("input", (event) => {
  const slider = $("#raise-range");
  const value = Number(event.target.value);
  if (Number.isFinite(value)) slider.value = String(Math.max(Number(slider.min), Math.min(Number(slider.max), value)));
});
document.querySelectorAll("[data-preset]").forEach((button) => button.addEventListener("click", () => {
  if (!roomState?.game?.legalActions) return;
  const game = roomState.game;
  const legal = game.legalActions;
  const min = Math.min(legal.minRaiseTo, legal.maxRaiseTo);
  const max = legal.maxRaiseTo;
  const values = {
    min,
    half: game.currentBet + Math.max(1, Math.floor(game.pot / 2)),
    pot: game.currentBet + Math.max(1, game.pot),
    max
  };
  const value = Math.max(min, Math.min(max, values[button.dataset.preset]));
  $("#raise-amount").value = String(value);
  $("#raise-range").value = String(value);
}));
$("#assistant-toggle").addEventListener("click", () => {
  const panel = $("#assistant-panel");
  panel.hidden = !panel.hidden;
  if (!panel.hidden) renderAssistant();
});
$("#refresh-assistant").addEventListener("click", renderAssistant);

restoreProfile();
const inviteCode = new URLSearchParams(location.search).get("salon");
if (inviteCode) $("#join-code").value = inviteCode.toUpperCase();
if (typeof window.io === "function") installSocketHandlers();
else window.addEventListener("load", () => installSocketHandlers(), { once: true });
