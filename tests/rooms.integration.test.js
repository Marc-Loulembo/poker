import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer as createProbe } from "node:net";
import { fileURLToPath } from "node:url";
import { io } from "socket.io-client";

const root = fileURLToPath(new URL("../", import.meta.url));

async function freePort() {
  const server = createProbe();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function waitForConnection(client) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Le client Socket.IO n’a pas pu se connecter.")), 5000);
    client.once("connect", () => { clearTimeout(timer); resolve(); });
    client.once("connect_error", (error) => { clearTimeout(timer); reject(error); });
  });
}

function waitForState(client, predicate) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      client.off("room:state", receive);
      reject(new Error("État du salon non reçu à temps."));
    }, 5000);
    function receive(state) {
      if (!predicate(state)) return;
      clearTimeout(timer);
      client.off("room:state", receive);
      resolve(state);
    }
    client.on("room:state", receive);
  });
}

function emitAck(client, event, payload) {
  return new Promise((resolve) => client.emit(event, payload, resolve));
}

test("les cartes privées restent isolées et une reconnexion récupère la main", { timeout: 15_000 }, async (t) => {
  const port = await freePort();
  const child = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    stdio: "ignore"
  });
  const clients = [];
  t.after(async () => {
    clients.forEach((client) => client.close());
    if (child.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
  });

  const url = `http://127.0.0.1:${port}`;
  let healthy = false;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`${url}/health`);
      if (response.ok) { healthy = true; break; }
    } catch { /* Le serveur démarre encore. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(healthy, true, "Le serveur de test doit démarrer correctement.");
  const page = await fetch(url);
  assert.equal(page.ok, true);
  assert.match(await page.text(), /Table priv\u00e9e/);
  assert.equal((await fetch(`${url}/style.css`)).ok, true);
  assert.equal((await fetch(`${url}/app.js`)).ok, true);
  assert.equal((await fetch(`${url}/socket.io/socket.io.js`)).ok, true);
  const sharedModule = await fetch(`${url}/shared/evaluate.js`);
  assert.equal(sharedModule.ok, true);
  assert.match(await sharedModule.text(), /evaluateBest/);

  const first = io(url, { transports: ["websocket"], reconnection: false, timeout: 3000 });
  const second = io(url, { transports: ["websocket"], reconnection: false, timeout: 3000 });
  const third = io(url, { transports: ["websocket"], reconnection: false, timeout: 3000 });
  clients.push(first, second, third);
  await Promise.all([waitForConnection(first), waitForConnection(second), waitForConnection(third)]);

  const created = await emitAck(first, "room:create", {
    name: "Test privé",
    pseudo: "Alice",
    settings: { maxPlayers: 2, startingStack: 500, smallBlind: 5, bigBlind: 10, minPlayers: 2, turnSeconds: 30 }
  });
  assert.equal(created.ok, true, created.error);
  const joined = await emitAck(second, "room:join", { code: created.code, pseudo: "Benoît" });
  assert.equal(joined.ok, true, joined.error);
  const full = await emitAck(third, "room:join", { code: created.code, pseudo: "Camille" });
  assert.equal(full.ok, false);
  assert.match(full.error, /complet/);
  const nonHostStart = await emitAck(second, "room:start", {});
  assert.equal(nonHostStart.ok, false);
  assert.match(nonHostStart.error, /hôte/);
  const nonHostSettings = await emitAck(second, "room:update-settings", { maxPlayers: 10 });
  assert.equal(nonHostSettings.ok, false);

  const startedState = waitForState(first, (state) => state.game?.stage === "betting");
  const secondStartedState = waitForState(second, (state) => state.game?.stage === "betting");
  const started = await emitAck(first, "room:start", {});
  assert.equal(started.ok, true, started.error);
  const [firstState, secondState] = await Promise.all([startedState, secondStartedState]);
  const firstPlayer = firstState.players.find((player) => player.id === firstState.myPlayerId);
  const secondPlayer = secondState.players.find((player) => player.id === secondState.myPlayerId);
  const firstOpponent = firstState.players.find((player) => player.id !== firstState.myPlayerId);
  const secondOpponent = secondState.players.find((player) => player.id !== secondState.myPlayerId);
  assert.equal(firstPlayer.holeCards.length, 2);
  assert.equal(secondPlayer.holeCards.length, 2);
  assert.equal(Object.hasOwn(firstOpponent, "holeCards"), false);
  assert.equal(Object.hasOwn(secondOpponent, "holeCards"), false);

  const privateCardsBeforeDisconnect = secondPlayer.holeCards;
  const outOfTurn = await emitAck(second, "game:action", { type: "fold", playerId: firstState.myPlayerId });
  assert.equal(outOfTurn.ok, false);
  assert.match(outOfTurn.error, /tour/);

  const disconnectedState = waitForState(first, (state) => state.players.find((player) => player.id === secondState.myPlayerId)?.connected === false);
  second.disconnect();
  await disconnectedState;

  const resumedClient = io(url, { transports: ["websocket"], reconnection: false, timeout: 3000 });
  clients.push(resumedClient);
  await waitForConnection(resumedClient);
  const resumedStatePromise = waitForState(resumedClient, (state) => state.players.find((player) => player.id === joined.playerId)?.connected === true);
  const resumed = await emitAck(resumedClient, "room:resume", { code: created.code, sessionToken: joined.sessionToken });
  assert.equal(resumed.ok, true, resumed.error);
  const resumedState = await resumedStatePromise;
  assert.deepEqual(resumedState.players.find((player) => player.id === resumed.playerId).holeCards, privateCardsBeforeDisconnect);
});
