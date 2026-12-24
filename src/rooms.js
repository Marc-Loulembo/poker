import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { applyAction, calculatePots, getLegalActions, startHand } from "./engine.js";
import { chooseBotAction } from "./bots.js";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const ACTION_TYPES = new Set(["fold", "check", "call", "bet", "raise", "all-in"]);

function roomCode() {
  return Array.from({ length: 6 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
}

function cleanText(value, maxLength) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, maxLength) : "";
}

function validSettings(value = {}) {
  const maxPlayers = Number(value.maxPlayers ?? 8);
  const startingStack = Number(value.startingStack ?? 1000);
  const smallBlind = Number(value.smallBlind ?? 5);
  const bigBlind = Number(value.bigBlind ?? 10);
  const turnSeconds = Number(value.turnSeconds ?? 30);
  const minPlayers = Number(value.minPlayers ?? 2);
  if (!Number.isInteger(maxPlayers) || maxPlayers < 2 || maxPlayers > 10) throw new Error("Choisissez entre 2 et 10 places.");
  if (!Number.isSafeInteger(startingStack) || startingStack < 20 || startingStack > 1_000_000) throw new Error("Le tapis de départ doit être entre 20 et 1 000 000.");
  if (!Number.isSafeInteger(smallBlind) || !Number.isSafeInteger(bigBlind) || smallBlind < 1 || bigBlind <= smallBlind || bigBlind > startingStack) throw new Error("La grosse blind doit être supérieure à la petite blind et tenir dans le tapis.");
  if (!Number.isInteger(turnSeconds) || turnSeconds < 10 || turnSeconds > 180) throw new Error("Le délai doit être entre 10 et 180 secondes.");
  if (!Number.isInteger(minPlayers) || minPlayers < 2 || minPlayers > maxPlayers) throw new Error("Le minimum de joueurs ne peut pas dépasser les places disponibles.");
  return { maxPlayers, startingStack, smallBlind, bigBlind, turnSeconds, minPlayers };
}

export class RoomManager {
  constructor(io) {
    this.io = io;
    this.rooms = new Map();
    this.turnTimers = new Map();
    this.turnPlayerIds = new Map();
  }

  error(ack, message) {
    if (typeof ack === "function") ack({ ok: false, error: message });
  }

  rateAllowed(socket, name, limit, periodMs) {
    const now = Date.now();
    const existing = socket.data.rateLimits?.[name] ?? [];
    const recent = existing.filter((time) => now - time < periodMs);
    if (recent.length >= limit) return false;
    recent.push(now);
    socket.data.rateLimits = { ...(socket.data.rateLimits ?? {}), [name]: recent };
    return true;
  }

  findRoom(code) {
    return this.rooms.get(String(code ?? "").toUpperCase());
  }

  findPlayer(room, id) {
    return room?.players.find((player) => player.id === id);
  }

  attach(ioSocket, room, player) {
    const previousSocketId = player.socketId;
    room.readyForNext?.delete(player.id);
    player.connected = true;
    player.socketId = ioSocket.id;
    if (!this.findPlayer(room, room.hostPlayerId)?.connected) room.hostPlayerId = player.id;
    ioSocket.data.roomCode = room.code;
    ioSocket.data.playerId = player.id;
    ioSocket.join(room.code);
    if (previousSocketId && previousSocketId !== ioSocket.id) {
      const previous = this.io.sockets.sockets.get(previousSocketId);
      if (previous) {
        previous.emit("session:replaced");
        previous.disconnect(true);
      }
    }
  }

  create(ioSocket, input, ack) {
    try {
      if (ioSocket.data.roomCode) throw new Error("Quittez d’abord votre salon actuel.");
      if (!this.rateAllowed(ioSocket, "lobby", 8, 60_000)) throw new Error("Attendez un instant avant de réessayer.");
      const name = cleanText(input?.name, 40);
      const pseudo = cleanText(input?.pseudo, 24);
      if (!name || !pseudo) throw new Error("Saisissez un nom de salon et un pseudo.");
      const settings = validSettings(input.settings);
      if (settings.maxPlayers < 2) throw new Error("Il faut au moins deux places.");
      let code;
      do { code = roomCode(); } while (this.rooms.has(code));
      const player = this.newPlayer(pseudo, settings.startingStack);
      const room = {
        code,
        name,
        settings,
        status: "lobby",
        hostPlayerId: player.id,
        players: [player],
        game: null,
        readyForNext: new Set(),
        history: [],
        createdAt: Date.now()
      };
      this.rooms.set(code, room);
      this.attach(ioSocket, room, player);
      if (typeof ack === "function") ack({ ok: true, code, sessionToken: player.sessionToken, playerId: player.id });
      this.broadcast(room);
    } catch (error) { this.error(ack, error.message); }
  }

  join(ioSocket, input, ack) {
    try {
      if (ioSocket.data.roomCode) throw new Error("Quittez d’abord votre salon actuel.");
      if (!this.rateAllowed(ioSocket, "lobby", 8, 60_000)) throw new Error("Attendez un instant avant de réessayer.");
      const code = String(input?.code ?? "").trim().toUpperCase();
      const pseudo = cleanText(input?.pseudo, 24);
      if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) throw new Error("Le code du salon doit contenir six caractères.");
      if (!pseudo) throw new Error("Saisissez un pseudo.");
      const room = this.findRoom(code);
      if (!room || room.status === "closed") throw new Error("Salon introuvable. Vérifiez le code d’invitation.");
      if (room.status !== "lobby") throw new Error("La partie a déjà commencé.");
      if (room.players.length >= room.settings.maxPlayers) throw new Error("Ce salon est complet.");
      const player = this.newPlayer(pseudo, room.settings.startingStack);
      room.players.push(player);
      this.attach(ioSocket, room, player);
      if (typeof ack === "function") ack({ ok: true, code, sessionToken: player.sessionToken, playerId: player.id });
      this.broadcast(room);
    } catch (error) { this.error(ack, error.message); }
  }

  addBot(ioSocket, ack) {
    const context = this.authorize(ioSocket, ack);
    if (!context) return;
    const { room, player } = context;
    if (player.id !== room.hostPlayerId || room.status !== "lobby") return this.error(ack, "Seul l’hôte peut ajouter un bot avant la partie.");
    if (room.players.length >= room.settings.maxPlayers) return this.error(ack, "La table est complète.");
    let number = room.players.filter((seat) => seat.isBot).length + 1;
    let name = `Bot ${number}`;
    while (room.players.some((seat) => seat.name.toLocaleLowerCase("fr") === name.toLocaleLowerCase("fr"))) {
      number += 1;
      name = `Bot ${number}`;
    }
    const bot = this.newPlayer(name, room.settings.startingStack);
    bot.isBot = true;
    bot.connected = true;
    room.players.push(bot);
    if (typeof ack === "function") ack({ ok: true, playerId: bot.id });
    this.broadcast(room);
  }

  removeBot(ioSocket, input, ack) {
    const context = this.authorize(ioSocket, ack);
    if (!context) return;
    const { room, player } = context;
    const target = this.findPlayer(room, String(input?.playerId ?? ""));
    if (player.id !== room.hostPlayerId || room.status !== "lobby" || !target?.isBot) return this.error(ack, "Impossible de retirer ce bot.");
    room.players = room.players.filter((seat) => seat !== target);
    if (typeof ack === "function") ack({ ok: true });
    this.broadcast(room);
  }

  newPlayer(name, chips) {
    return {
      id: randomUUID(),
      sessionToken: randomBytes(32).toString("hex"),
      name,
      isBot: false,
      chips,
      connected: false,
      socketId: null,
      folded: false,
      allIn: false,
      acted: false,
      streetBet: 0,
      handBet: 0,
      holeCards: [],
      seat: -1,
      leaveAfterHand: false
    };
  }

  resume(ioSocket, input, ack) {
    if (ioSocket.data.roomCode) return this.error(ack, "Quittez d’abord votre salon actuel.");
    const code = String(input?.code ?? "").toUpperCase();
    const token = String(input?.sessionToken ?? "");
    const room = this.findRoom(code);
    const player = room?.players.find((item) => item.sessionToken === token);
    if (!room || room.status === "closed" || !player || token.length !== 64) return this.error(ack, "La session a expiré ou le code est incorrect.");
    player.leaveAfterHand = false;
    this.attach(ioSocket, room, player);
    if (typeof ack === "function") ack({ ok: true, code, playerId: player.id });
    this.broadcast(room);
  }

  authorize(ioSocket, ack) {
    const room = this.findRoom(ioSocket.data.roomCode);
    const player = this.findPlayer(room, ioSocket.data.playerId);
    if (!room || !player || player.socketId !== ioSocket.id) {
      this.error(ack, "Votre session n’est plus dans ce salon.");
      return null;
    }
    return { room, player };
  }

  start(ioSocket, ack) {
    const context = this.authorize(ioSocket, ack);
    if (!context) return;
    const { room, player } = context;
    if (player.id !== room.hostPlayerId) return this.error(ack, "Seul l’hôte peut démarrer la partie.");
    if (room.status !== "lobby") return this.error(ack, "La partie a déjà commencé.");
    const participants = room.players.filter((seat) => seat.connected && seat.chips > 0);
    if (participants.length < room.settings.minPlayers) return this.error(ack, `Il faut au moins ${room.settings.minPlayers} joueurs connectés pour démarrer.`);
    try {
      room.status = "playing";
      room.game = startHand(participants, room.settings);
      if (typeof ack === "function") ack({ ok: true });
      this.updateTurn(room);
    } catch (error) { room.status = "lobby"; this.error(ack, error.message); }
  }

  updateSettings(ioSocket, input, ack) {
    const context = this.authorize(ioSocket, ack);
    if (!context) return;
    const { room, player } = context;
    if (player.id !== room.hostPlayerId || room.status !== "lobby") return this.error(ack, "Les paramètres sont verrouillés.");
    try {
      const settings = validSettings(input);
      if (room.players.length > settings.maxPlayers) throw new Error("Retirez des joueurs avant de réduire le nombre de places.");
      room.settings = settings;
      for (const seat of room.players) seat.chips = settings.startingStack;
      if (typeof ack === "function") ack({ ok: true });
      this.broadcast(room);
    } catch (error) { this.error(ack, error.message); }
  }

  kick(ioSocket, input, ack) {
    const context = this.authorize(ioSocket, ack);
    if (!context) return;
    const { room, player } = context;
    const target = this.findPlayer(room, String(input?.playerId ?? ""));
    if (player.id !== room.hostPlayerId || room.status !== "lobby" || !target || target.id === player.id) return this.error(ack, "Impossible de retirer ce joueur.");
    if (target.socketId) {
      this.io.to(target.socketId).emit("room:kicked");
      this.io.sockets.sockets.get(target.socketId)?.disconnect(true);
    }
    room.players = room.players.filter((seat) => seat !== target);
    if (typeof ack === "function") ack({ ok: true });
    this.broadcast(room);
  }

  close(ioSocket, ack) {
    const context = this.authorize(ioSocket, ack);
    if (!context) return;
    const { room, player } = context;
    if (player.id !== room.hostPlayerId) return this.error(ack, "Seul l’hôte peut fermer le salon.");
    this.clearTimer(room.code);
    this.io.to(room.code).emit("room:closed");
    room.status = "closed";
    this.rooms.delete(room.code);
    if (typeof ack === "function") ack({ ok: true });
  }

  leave(ioSocket, ack) {
    const context = this.authorize(ioSocket, ack);
    if (!context) return;
    const { room, player } = context;
    if (room.status === "lobby") {
      room.players = room.players.filter((seat) => seat !== player);
      if (!room.players.some((seat) => !seat.isBot)) {
        this.rooms.delete(room.code);
      } else if (room.hostPlayerId === player.id) {
        room.hostPlayerId = room.players.find((seat) => !seat.isBot && seat.connected)?.id ?? room.players.find((seat) => !seat.isBot).id;
      }
    } else {
      room.readyForNext?.delete(player.id);
      player.leaveAfterHand = true;
      player.connected = false;
      player.socketId = null;
      if (room.hostPlayerId === player.id) {
        const nextHost = room.players.find((seat) => seat.id !== player.id && !seat.isBot && seat.connected && !seat.leaveAfterHand)
          ?? room.players.find((seat) => seat.id !== player.id && !seat.isBot && !seat.leaveAfterHand);
        if (nextHost) room.hostPlayerId = nextHost.id;
      }
      if (room.game?.stage === "betting" && room.game.players[room.game.turnIndex]?.id === player.id) {
        applyAction(room.game, player.id, { type: "fold" });
      }
      if (room.game?.stage === "finished") this.finishHand(room);
    }
    ioSocket.leave(room.code);
    ioSocket.data.roomCode = null;
    ioSocket.data.playerId = null;
    if (typeof ack === "function") ack({ ok: true });
    if (this.rooms.has(room.code)) {
      if (this.allNextPlayersReady(room)) this.startNextHand(room);
      else this.updateTurn(room);
    }
  }

  action(ioSocket, input, ack) {
    const context = this.authorize(ioSocket, ack);
    if (!context) return;
    if (!this.rateAllowed(ioSocket, "action", 12, 10_000)) return this.error(ack, "Ralentissez avant d’envoyer une autre action.");
    const { room, player } = context;
    if (!input || !ACTION_TYPES.has(input.type)) return this.error(ack, "Action invalide.");
    if (input.amount !== undefined && (!Number.isSafeInteger(input.amount) || input.amount < 0)) return this.error(ack, "Montant invalide.");
    const result = applyAction(room.game, player.id, { type: input.type, amount: input.amount });
    if (!result.ok) return this.error(ack, result.error);
    if (typeof ack === "function") ack({ ok: true });
    this.updateTurn(room);
  }

  setReadyForNext(ioSocket, input, ack) {
    const context = this.authorize(ioSocket, ack);
    if (!context) return;
    const { room, player } = context;
    if (room.game?.stage !== "finished") return this.error(ack, "La disponibilité des joueurs se règle après le résultat.");
    if (player.isBot || !player.connected || player.leaveAfterHand || player.chips <= 0) return this.error(ack, "Seuls les joueurs encore en jeu peuvent se déclarer prêts.");

    if (input?.ready === false) room.readyForNext.delete(player.id);
    else room.readyForNext.add(player.id);

    if (this.allNextPlayersReady(room)) return this.startNextHand(room, ack);
    if (typeof ack === "function") ack({ ok: true });
    this.broadcast(room);
  }

  allNextPlayersReady(room) {
    if (room.game?.stage !== "finished") return false;
    const humanPlayers = room.players.filter((seat) => !seat.isBot && seat.connected && !seat.leaveAfterHand && seat.chips > 0);
    const participants = room.players.filter((seat) => seat.connected && !seat.leaveAfterHand && seat.chips > 0);
    return participants.length >= 2 && humanPlayers.length > 0 && humanPlayers.every((seat) => room.readyForNext.has(seat.id));
  }

  startNextHand(room, ack) {
    room.players = room.players.filter((seat) => !seat.leaveAfterHand);
    const participants = room.players.filter((seat) => seat.connected && seat.chips > 0);
    if (participants.length < 2) return this.error(ack, "Il faut deux joueurs connectés avec des jetons pour continuer.");
    const previousDealerId = room.game.players[room.game.dealerSeat]?.id;
    let previousDealerSeat = participants.findIndex((seat) => seat.id === previousDealerId);
    if (previousDealerSeat < 0 && participants.length) {
      const oldPlayers = room.game.players;
      for (let distance = 1; distance <= oldPlayers.length; distance += 1) {
        const oldIndex = (room.game.dealerSeat + distance) % oldPlayers.length;
        const nextId = oldPlayers[oldIndex]?.id;
        const nextIndex = participants.findIndex((seat) => seat.id === nextId);
        if (nextIndex >= 0) {
          previousDealerSeat = (nextIndex - 1 + participants.length) % participants.length;
          break;
        }
      }
    }
    try {
      room.game = startHand(participants, room.settings, previousDealerSeat);
      room.readyForNext.clear();
      if (typeof ack === "function") ack({ ok: true });
      this.updateTurn(room);
    } catch (error) { this.error(ack, error.message); }
  }

  disconnected(ioSocket) {
    const room = this.findRoom(ioSocket.data.roomCode);
    const player = this.findPlayer(room, ioSocket.data.playerId);
    if (!room || !player || player.socketId !== ioSocket.id) return;
    room.readyForNext?.delete(player.id);
    player.connected = false;
    player.socketId = null;
    if (player.id === room.hostPlayerId) {
      const nextHost = room.players.find((seat) => seat.connected && !seat.isBot);
      if (nextHost) room.hostPlayerId = nextHost.id;
    }
    if (this.allNextPlayersReady(room)) this.startNextHand(room);
    else this.updateTurn(room);
  }

  clearTimer(code) {
    const timer = this.turnTimers.get(code);
    if (timer) clearTimeout(timer);
    this.turnTimers.delete(code);
    this.turnPlayerIds.delete(code);
  }

  updateTurn(room) {
    const activePlayer = room.game?.stage === "betting" ? room.game.players[room.game.turnIndex] : null;
    if (activePlayer && this.turnPlayerIds.get(room.code) === activePlayer.id && this.turnTimers.has(room.code)) {
      this.broadcast(room);
      return;
    }
    this.clearTimer(room.code);
    if (room.game?.stage === "betting") {
      const player = room.game.players[room.game.turnIndex];
      if (player) {
        this.turnPlayerIds.set(room.code, player.id);
        const delay = player.isBot ? 1200 + randomInt(900) : room.settings.turnSeconds * 1000;
        room.game.turnEndsAt = Date.now() + delay;
        const timer = setTimeout(() => {
          if (this.turnTimers.get(room.code) !== timer) return;
          this.turnTimers.delete(room.code);
          this.turnPlayerIds.delete(room.code);
          if (room.game?.stage !== "betting" || room.game.players[room.game.turnIndex]?.id !== player.id) return;

          try {
            const action = player.isBot ? chooseBotAction(room.game, player) : { type: "fold" };
            const result = applyAction(room.game, player.id, action);
            if (!result.ok) {
              console.warn(`Action automatique invalide pour ${player.name} (${room.code}): ${result.error}`);
              const legal = getLegalActions(room.game, player);
              const fallback = legal?.canCheck ? { type: "check" } : legal?.canCall ? { type: "call" } : { type: "fold" };
              const fallbackResult = applyAction(room.game, player.id, fallback);
              if (!fallbackResult.ok) throw new Error(fallbackResult.error);
            }
          } catch (error) {
            console.error(`Erreur pendant le tour automatique de ${player.name} (${room.code}):`, error);
            if (room.game?.stage === "betting" && room.game.players[room.game.turnIndex]?.id === player.id) {
              try {
                const legal = getLegalActions(room.game, player);
                const fallback = legal?.canCheck ? { type: "check" } : legal?.canCall ? { type: "call" } : { type: "fold" };
                const fallbackResult = applyAction(room.game, player.id, fallback);
                if (!fallbackResult.ok) console.error(`Action de secours impossible pour ${player.name} (${room.code}): ${fallbackResult.error}`);
              } catch (fallbackError) {
                console.error(`Erreur pendant l’action de secours de ${player.name} (${room.code}):`, fallbackError);
              }
            }
          } finally {
            this.updateTurn(room);
          }
        }, delay);
        this.turnTimers.set(room.code, timer);
      }
    } else if (room.game?.stage === "finished") {
      this.finishHand(room);
    }
    this.broadcast(room);
  }

  finishHand(room) {
    if (!room.game || room.game.historySaved) return;
    room.game.historySaved = true;
    room.history.unshift({
      number: (room.history[0]?.number ?? 0) + 1,
      at: Date.now(),
      board: [...room.game.board],
      pot: room.game.pot,
      result: room.game.result,
      players: room.game.players.map((player) => ({ id: player.id, name: player.name, folded: player.folded, handBet: player.handBet, chips: player.chips })),
      actions: room.game.history.map((action) => ({ ...action }))
    });
    room.history = room.history.slice(0, 30);
    if (!room.players.some((seat) => seat.id === room.hostPlayerId)) {
      room.hostPlayerId = room.players.find((seat) => seat.connected && !seat.isBot)?.id ?? room.players.find((seat) => !seat.isBot)?.id ?? null;
    }
  }

  snapshot(room, recipient) {
    const game = room.game;
    const ownGamePlayer = game?.players.find((player) => player.id === recipient.id);
    const revealedHands = game?.stage === "finished" && game.result?.method === "showdown";
    const players = room.players.map((seat) => {
      const inHand = game?.players.find((item) => item.id === seat.id);
      return {
        id: seat.id,
        name: seat.name,
        chips: seat.chips,
        connected: seat.connected,
        isBot: Boolean(seat.isBot),
        isHost: seat.id === room.hostPlayerId,
        readyForNext: room.readyForNext?.has(seat.id) ?? false,
        inHand: Boolean(inHand),
        folded: inHand?.folded ?? false,
        allIn: inHand?.allIn ?? false,
        streetBet: inHand?.streetBet ?? 0,
        handBet: inHand?.handBet ?? 0,
        blind: inHand?.blind ?? "",
        seat: inHand?.seat ?? -1,
        isDealer: Boolean(inHand && inHand.seat === game?.dealerSeat),
        holeCards: inHand && ((seat.id === recipient.id && !inHand.folded) || (revealedHands && !inHand.folded)) ? inHand.holeCards : undefined,
        handName: revealedHands && !inHand?.folded ? game.handRanks?.[seat.id]?.name : undefined
      };
    });
    const legalActions = ownGamePlayer ? getLegalActions(game, ownGamePlayer) : null;
    let potBreakdown = { pots: [], uncalledTotal: 0 };
    if (game?.stage === "betting") {
      try {
        potBreakdown = calculatePots(game.players);
      } catch (error) {
        console.error(`Pot provisoire invalide dans le salon ${room.code}:`, error.message);
      }
    }
    return {
      code: room.code,
      name: room.name,
      status: room.status,
      hostPlayerId: room.hostPlayerId,
      myPlayerId: recipient.id,
      settings: room.settings,
      players,
      game: game ? {
        stage: game.stage,
        phase: game.phase,
        board: game.board,
        pot: game.pot,
        currentBet: game.currentBet,
        minRaise: game.minRaise,
        turnPlayerId: game.players[game.turnIndex]?.id ?? null,
        turnEndsAt: game.turnEndsAt,
        dealerPlayerId: game.players[game.dealerSeat]?.id ?? null,
        result: game.result,
        actions: game.history.map((action) => ({
          playerId: action.playerId,
          type: action.type,
          amount: action.amount,
          phase: action.phase,
          at: action.at
        })),
        pots: game.result?.pots ?? potBreakdown.pots,
        uncalledTotal: game.stage === "betting" ? potBreakdown.uncalledTotal : 0,
        legalActions
      } : null,
      history: room.history.map((item) => ({ number: item.number, at: item.at, board: item.board, pot: item.pot, result: item.result, players: item.players, actions: item.actions }))
    };
  }

  broadcast(room) {
    for (const player of room.players) {
      if (!player.connected || !player.socketId) continue;
      this.io.to(player.socketId).emit("room:state", this.snapshot(room, player));
    }
  }
}

export { validSettings };
