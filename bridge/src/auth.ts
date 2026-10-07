import type { Request, Response, NextFunction } from "express";
import bcrypt from "bcryptjs";
import {
  canEditSounds,
  findUser,
  isOwner,
  toPublicUser,
  type PublicUser,
  type Role,
} from "./users.js";
import { isSoundboardEnabled } from "./settings.js";

declare module "express-session" {
  interface SessionData {
    username?: string;
  }
}

export async function authenticate(
  username: string,
  password: string,
): Promise<PublicUser | null> {
  const user = findUser(username);
  if (!user) return null;
  const ok = await bcrypt.compare(password.trim(), user.passwordHash);
  if (!ok) return null;
  return toPublicUser(user, isSoundboardEnabled());
}

export function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!req.session.username) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  next();
}

/** Sound editors + owners. */
export function requireEditor(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const user = currentUser(req);
  if (!user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (!canEditSounds(user.role)) {
    res.status(403).json({ error: "Editor access required" });
    return;
  }
  next();
}

/** Full-access owner only. */
export function requireOwner(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const user = currentUser(req);
  if (!user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (!isOwner(user.role)) {
    res.status(403).json({ error: "Owner access required" });
    return;
  }
  next();
}

/** @deprecated use requireEditor — kept for older call sites during transition */
export function requireAdmin(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  requireEditor(req, res, next);
}

export function requireSoundboard(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!isSoundboardEnabled()) {
    res.status(403).json({
      error: "Soundboard is disabled — transport and volume only",
    });
    return;
  }
  next();
}

export function currentUser(req: Request): PublicUser | null {
  if (!req.session.username) return null;
  const user = findUser(req.session.username);
  return user ? toPublicUser(user, isSoundboardEnabled()) : null;
}

export function currentRole(req: Request): Role | null {
  return currentUser(req)?.role ?? null;
}
