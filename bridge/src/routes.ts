import { Router } from "express";
import multer from "multer";
import {
  authenticate,
  currentUser,
  requireEditor,
  requireOwner,
  requireAuth,
  requireSoundboard,
} from "./auth.js";
import { config } from "./config.js";
import {
  clampRoomVolumeForUser,
  clampVolumeForUser,
  createUser,
  deleteUser,
  findUser,
  listUsers,
  publicUserView,
  updateUser,
} from "./users.js";
import {
  getSettings,
  updateSettings,
} from "./settings.js";
import { listFavoriteIds, toggleFavorite } from "./favorites.js";
import {
  deleteUpload,
  listSounds,
  saveUpload,
  updateSound,
} from "./sounds.js";
import {
  addCatalogTag,
  deleteTag,
  listAllTags,
  listCatalogTags,
} from "./tags.js";
import {
  createSchedule,
  deleteSchedule,
  listSchedules,
  updateSchedule,
} from "./schedules.js";
import {
  controlTransport,
  discoverRooms,
  duckRoomVolume,
  getNowPlaying,
  playSound,
  setRoomVolume,
  type TransportAction,
} from "./sonos.js";
import { zonedNow } from "./scheduler.js";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

export const apiRouter = Router();

apiRouter.post("/login", async (req, res) => {
  const { username, password } = req.body ?? {};
  if (typeof username !== "string" || typeof password !== "string") {
    res.status(400).json({ error: "Username and password required" });
    return;
  }
  const user = await authenticate(username, password);
  if (!user) {
    res.status(401).json({ error: "Invalid credentials" });
    return;
  }
  req.session.username = user.username;
  res.json(user);
});

apiRouter.post("/logout", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("sonos.sid");
    res.json({ ok: true });
  });
});

apiRouter.get("/me", (req, res) => {
  const user = currentUser(req);
  if (!user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  res.json(user);
});

apiRouter.get("/rooms", requireAuth, async (req, res) => {
  try {
    const force =
      req.query.refresh === "1" ||
      req.query.refresh === "true" ||
      req.query.force === "1";
    const rooms = await discoverRooms(force);
    res.json({ rooms });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

apiRouter.get("/now-playing", requireAuth, async (req, res) => {
  try {
    const roomId =
      typeof req.query.roomId === "string" ? req.query.roomId : undefined;
    const nowPlaying = await getNowPlaying(roomId || undefined);
    res.json({ nowPlaying });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

apiRouter.post("/transport", requireAuth, async (req, res) => {
  try {
    const action = req.body?.action as TransportAction | undefined;
    const roomId =
      typeof req.body?.roomId === "string" ? req.body.roomId : undefined;
    if (
      action !== "play" &&
      action !== "pause" &&
      action !== "toggle" &&
      action !== "next"
    ) {
      res.status(400).json({ error: "action must be play, pause, toggle, or next" });
      return;
    }
    const result = await controlTransport(action, roomId || undefined);
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

apiRouter.post("/volume", requireAuth, async (req, res) => {
  try {
    const user = currentUser(req);
    if (!user) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const roomId =
      typeof req.body?.roomId === "string" ? req.body.roomId : undefined;
    const requested =
      typeof req.body?.volume === "number" ? req.body.volume : undefined;
    if (typeof requested !== "number" || !Number.isFinite(requested)) {
      res.status(400).json({ error: "volume (0–100) required" });
      return;
    }
    const volume = clampRoomVolumeForUser(user.username, requested);
    const result = await setRoomVolume(volume, roomId || undefined);
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

apiRouter.post("/duck", requireAuth, async (req, res) => {
  try {
    const roomId =
      typeof req.body?.roomId === "string" ? req.body.roomId : undefined;
    const durationMs =
      typeof req.body?.durationMs === "number" ? req.body.durationMs : 1000;
    const duckTo =
      typeof req.body?.duckTo === "number" && req.body.duckTo > 0
        ? req.body.duckTo
        : undefined;
    const result = await duckRoomVolume({
      roomId: roomId || undefined,
      durationMs,
      duckTo,
    });
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

apiRouter.get("/sounds", (_req, res) => {
  res.json({ sounds: listSounds(), tags: listAllTags() });
});

apiRouter.get("/favorites", requireAuth, (req, res) => {
  const user = currentUser(req);
  const record = user ? findUser(user.username) : undefined;
  if (!record) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  res.json({ ids: listFavoriteIds(record.id) });
});

apiRouter.post("/favorites/toggle", requireAuth, (req, res) => {
  const user = currentUser(req);
  const record = user ? findUser(user.username) : undefined;
  if (!record) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const soundId = req.body?.soundId;
  if (typeof soundId !== "string" || !soundId) {
    res.status(400).json({ error: "soundId required" });
    return;
  }
  try {
    const result = toggleFavorite(record.id, soundId);
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(404).json({ error: message });
  }
});

apiRouter.get("/tags", requireAuth, (_req, res) => {
  res.json({ tags: listAllTags(), catalog: listCatalogTags() });
});

apiRouter.post("/tags", requireAuth, requireEditor, (req, res) => {
  try {
    const raw = req.body?.tag ?? req.body?.name ?? req.body?.tags;
    const tag = addCatalogTag(raw);
    res.status(201).json({ tag, tags: listAllTags(), catalog: listCatalogTags() });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

apiRouter.delete("/tags/:tag", requireAuth, requireEditor, (req, res) => {
  const result = deleteTag(decodeURIComponent(req.params.tag));
  if (!result) {
    res.status(404).json({ error: "Tag not found" });
    return;
  }
  res.json({
    ok: true,
    tag: result.tag,
    removedFromSounds: result.removedFromSounds,
    tags: listAllTags(),
    catalog: listCatalogTags(),
    sounds: listSounds(),
  });
});

apiRouter.post(
  "/sounds",
  requireAuth,
  requireEditor,
  upload.single("file"),
  (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: "Missing file" });
        return;
      }
      const tags =
        typeof req.body?.tags === "string" ? req.body.tags : undefined;
      const name =
        typeof req.body?.name === "string" ? req.body.name : undefined;
      const sound = saveUpload(
        req.file.originalname,
        req.file.buffer,
        tags,
        name,
      );
      res.status(201).json({ sound });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: message });
    }
  },
);

apiRouter.patch("/sounds/:id", requireAuth, requireEditor, (req, res) => {
  const id = decodeURIComponent(req.params.id);
  const body = req.body ?? {};
  const hasTags = Object.prototype.hasOwnProperty.call(body, "tags");
  const hasName = Object.prototype.hasOwnProperty.call(body, "name");
  const hasVolume = Object.prototype.hasOwnProperty.call(body, "volumeScale");
  const hasTrimStart = Object.prototype.hasOwnProperty.call(body, "trimStartSec");
  const hasTrimEnd = Object.prototype.hasOwnProperty.call(body, "trimEndSec");
  if (!hasTags && !hasName && !hasVolume && !hasTrimStart && !hasTrimEnd) {
    res.status(400).json({
      error: "Provide name, tags, volumeScale, and/or trim fields to update",
    });
    return;
  }
  const sound = updateSound(id, {
    ...(hasTags ? { tags: body.tags } : {}),
    ...(hasName ? { name: body.name } : {}),
    ...(hasVolume ? { volumeScale: body.volumeScale } : {}),
    ...(hasTrimStart ? { trimStartSec: body.trimStartSec } : {}),
    ...(hasTrimEnd ? { trimEndSec: body.trimEndSec } : {}),
  });
  if (!sound) {
    res.status(404).json({ error: "Sound not found" });
    return;
  }
  res.json({ sound });
});

apiRouter.delete("/sounds/:id", requireAuth, requireEditor, (req, res) => {
  const id = decodeURIComponent(req.params.id);
  const ok = deleteUpload(id);
  if (!ok) {
    res.status(404).json({
      error: "Upload not found (presets cannot be deleted)",
    });
    return;
  }
  res.json({ ok: true });
});

apiRouter.get("/schedules", requireAuth, requireEditor, (_req, res) => {
  res.json({
    schedules: listSchedules(),
    timezone: config.timezone,
    now: zonedNow(),
  });
});

apiRouter.post("/schedules", requireAuth, requireEditor, (req, res) => {
  try {
    const schedule = createSchedule(req.body ?? {});
    res.status(201).json({ schedule });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

apiRouter.patch("/schedules/:id", requireAuth, requireEditor, (req, res) => {
  try {
    const schedule = updateSchedule(req.params.id, req.body ?? {});
    if (!schedule) {
      res.status(404).json({ error: "Schedule not found" });
      return;
    }
    res.json({ schedule });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

apiRouter.delete("/schedules/:id", requireAuth, requireEditor, (req, res) => {
  const ok = deleteSchedule(req.params.id);
  if (!ok) {
    res.status(404).json({ error: "Schedule not found" });
    return;
  }
  res.json({ ok: true });
});

apiRouter.get("/users", requireAuth, requireOwner, (_req, res) => {
  res.json({
    users: listUsers().map(publicUserView),
    settings: getSettings(),
  });
});

apiRouter.post("/users", requireAuth, requireOwner, async (req, res) => {
  try {
    const user = await createUser(req.body ?? {});
    res.status(201).json({ user: publicUserView(user) });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

apiRouter.patch("/users/:id", requireAuth, requireOwner, async (req, res) => {
  try {
    const actorName = req.session.username;
    const actor = actorName ? findUser(actorName) : undefined;
    if (!actor) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const user = await updateUser(req.params.id, req.body ?? {}, actor);
    // Keep session in sync if the signed-in owner renamed themselves
    if (actor.id === user.id && req.session.username !== user.username) {
      req.session.username = user.username;
    }
    res.json({ user: publicUserView(user) });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

apiRouter.delete("/users/:id", requireAuth, requireOwner, (req, res) => {
  try {
    const actorName = req.session.username;
    const actor = actorName ? findUser(actorName) : undefined;
    if (!actor) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const ok = deleteUser(req.params.id, actor);
    if (!ok) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});

apiRouter.get("/settings", requireAuth, (_req, res) => {
  res.json({ settings: getSettings() });
});

apiRouter.patch("/settings", requireAuth, requireOwner, (req, res) => {
  const body = req.body ?? {};
  const patch: { soundboardEnabled?: boolean; outputCap?: number | null } = {};
  if ("soundboardEnabled" in body) {
    if (typeof body.soundboardEnabled !== "boolean") {
      res.status(400).json({ error: "soundboardEnabled must be a boolean" });
      return;
    }
    patch.soundboardEnabled = body.soundboardEnabled;
  }
  if ("outputCap" in body) {
    if (body.outputCap === null) {
      patch.outputCap = null;
    } else if (
      typeof body.outputCap === "number" &&
      Number.isFinite(body.outputCap)
    ) {
      patch.outputCap = Math.min(100, Math.max(0, Math.round(body.outputCap)));
    } else {
      res.status(400).json({ error: "outputCap must be a number or null" });
      return;
    }
  }
  if (Object.keys(patch).length === 0) {
    res.status(400).json({
      error: "Provide soundboardEnabled and/or outputCap",
    });
    return;
  }
  res.json({ settings: updateSettings(patch) });
});

apiRouter.post("/play", requireAuth, requireSoundboard, async (req, res) => {
  try {
    const user = currentUser(req);
    if (!user) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const { soundId, roomId, volume } = req.body ?? {};
    if (typeof soundId !== "string") {
      res.status(400).json({ error: "soundId required" });
      return;
    }

    if (user.soundsEnabled === false) {
      res.status(403).json({
        error: "Your account cannot play sounds",
      });
      return;
    }

    const clippedVolume = clampVolumeForUser(
      user.username,
      typeof volume === "number" ? volume : undefined,
      config.defaultVolume,
    );

    const result = await playSound({
      soundId,
      roomId: typeof roomId === "string" ? roomId : undefined,
      volume: clippedVolume,
    });
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});
