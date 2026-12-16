import { listen } from "@colyseus/tools";

import app from "./app.config.js";
import { startBloxity } from "./bloxity.js";
import { connectDb } from "./db.js";
import { installRoomReporter } from "./roomReporter.js";

// Player-progress persistence (src/db.ts) connects before the room accepts
// players; connectDb() itself never throws or hangs (degrades to "no persistence").
await connectDb();
startBloxity();

// Listens on PORT (or 2567).
await listen(app);
installRoomReporter();
