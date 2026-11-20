import { createServer } from "node:http";
import cors from "cors";
import express from "express";
import { PORT, BINANCE_REST, BINANCE_WS } from "./config.js";
import { market } from "./routes/market.js";
import { attachHub } from "./ws/hub.js";

const app = express();
app.use(cors());
app.get("/health", (_req, res) => {
  res.json({ ok: true });
});
app.use("/api", market);

const server = createServer(app);
attachHub(server);

server.listen(PORT, () => {
  console.log(`[api] http://localhost:${PORT}  (ws: /ws)`);
  console.log(`[api] upstream REST ${BINANCE_REST}, WS ${BINANCE_WS}`);
});
