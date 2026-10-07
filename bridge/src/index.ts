import fs from "node:fs";
import path from "node:path";
import express from "express";
import session from "express-session";
import cookieParser from "cookie-parser";
import cors from "cors";
import { config } from "./config.js";
import { apiRouter } from "./routes.js";
import { getCachedRooms, warmDiscovery } from "./sonos.js";
import { resolveClipFile, resolveMediaFile } from "./sounds.js";
import { startScheduler } from "./scheduler.js";
import { ensureRuntimeData } from "./runtime-data.js";
import { listUsers } from "./users.js";

ensureRuntimeData();
if (!config.publicSoundboard) {
  const users = listUsers();
  console.log(
    `Users file: ${config.usersPath} (${users.length} user(s): ${users.map((u) => u.username).join(", ") || "none"})`,
  );
}

const app = express();

app.use(
  cors({
    origin: true,
    credentials: true,
  }),
);
app.use(express.json());
app.use(cookieParser());
app.use(
  session({
    name: "sonos.sid",
    secret: config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: config.cookieSecure,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    },
  }),
);

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    mediaBaseUrl: config.mediaBaseUrl,
    lanIp: config.lanIp,
    sonosRoomCount: getCachedRooms().length,
    publicSoundboard: config.publicSoundboard,
  });
});

app.use("/api", apiRouter);

app.get("/media/clip/:filename", (req, res) => {
  const full = resolveClipFile(req.params.filename);
  if (!full) {
    res.status(404).end();
    return;
  }
  res.setHeader("Cache-Control", "public, max-age=300");
  res.setHeader("Accept-Ranges", "bytes");
  res.type("audio/mpeg");
  res.sendFile(full);
});

app.get("/media/:source/:filename", (req, res) => {
  if (req.params.source === "clip") {
    res.status(404).end();
    return;
  }
  const full = resolveMediaFile(req.params.source, req.params.filename);
  if (!full) {
    res.status(404).end();
    return;
  }
  const ext = path.extname(full).toLowerCase();
  const type =
    ext === ".mp3"
      ? "audio/mpeg"
      : ext === ".wav"
        ? "audio/wav"
        : ext === ".ogg"
          ? "audio/ogg"
          : ext === ".m4a"
            ? "audio/mp4"
            : undefined;
  res.setHeader("Cache-Control", "public, max-age=60");
  res.setHeader("Accept-Ranges", "bytes");
  if (type) res.type(type);
  res.sendFile(full);
});

if (fs.existsSync(config.webDistDir)) {
  app.use(express.static(config.webDistDir));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api") || req.path.startsWith("/media")) {
      next();
      return;
    }
    res.sendFile(path.join(config.webDistDir, "index.html"));
  });
} else {
  app.get("/", (_req, res) => {
    res.type("html").send(`
      <h1>Sonos Carnival Bridge</h1>
      <p>API is running. Build the web UI with <code>npm run build -w web</code>, then restart.</p>
      <p>Health: <a href="/api/health">/api/health</a></p>
    `);
  });
}

app.listen(config.port, config.host, () => {
  console.log(`Bridge listening on http://${config.host}:${config.port}`);
  console.log(`LAN URL: http://${config.lanIp}:${config.port}`);
  console.log(`Media base (Sonos fetch): ${config.mediaBaseUrl}`);
  if (config.publicSoundboard) {
    console.log("Public soundboard: login skipped, browser playback only");
  } else {
    warmDiscovery();
    startScheduler();
  }
});
