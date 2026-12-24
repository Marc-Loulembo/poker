import express from "express";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { RoomManager } from "./src/rooms.js";

const root = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  maxHttpBufferSize: 16_384,
  pingInterval: 25_000,
  pingTimeout: 20_000,
  serveClient: true
});
const rooms = new RoomManager(io);

app.disable("x-powered-by");
app.use("/shared", express.static(path.join(root, "public", "shared")));
app.use("/shared", express.static(path.join(root, "shared"), { fallthrough: false }));
app.use(express.static(path.join(root, "public"), { extensions: ["html"] }));
app.get("/health", (_request, response) => response.json({ ok: true, service: "poker-famille" }));
app.get("/", (_request, response) => response.sendFile(path.join(root, "index.html")));
app.get("/style.css", (_request, response) => response.sendFile(path.join(root, "style.css")));

io.on("connection", (socket) => {
  socket.on("room:create", (input, ack) => rooms.create(socket, input, ack));
  socket.on("room:join", (input, ack) => rooms.join(socket, input, ack));
  socket.on("room:add-bot", (_input, ack) => rooms.addBot(socket, ack));
  socket.on("room:remove-bot", (input, ack) => rooms.removeBot(socket, input, ack));
  socket.on("room:resume", (input, ack) => rooms.resume(socket, input, ack));
  socket.on("room:start", (_input, ack) => rooms.start(socket, ack));
  socket.on("room:update-settings", (input, ack) => rooms.updateSettings(socket, input, ack));
  socket.on("room:kick", (input, ack) => rooms.kick(socket, input, ack));
  socket.on("room:close", (_input, ack) => rooms.close(socket, ack));
  socket.on("room:leave", (_input, ack) => rooms.leave(socket, ack));
  socket.on("game:action", (input, ack) => rooms.action(socket, input, ack));
  socket.on("game:ready-next", (input, ack) => rooms.setReadyForNext(socket, input, ack));
  socket.on("disconnect", () => rooms.disconnected(socket));
});

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "0.0.0.0";
httpServer.listen(port, host, () => {
  console.log(`Poker de famille écoute sur http://${host}:${port}`);
});

function shutdown() {
  for (const code of rooms.rooms.keys()) rooms.clearTimer(code);
  io.close(() => httpServer.close(() => process.exit(0)));
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
