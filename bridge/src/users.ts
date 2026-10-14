import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { getOutputCap } from "./settings.js";

/**
 * Roles:
 * - owner  — full access (users, lock soundboard, everything editors can do)
 * - editor — add/adjust sounds, tags, schedules
 * - user   — play sounds + transport/volume only
 */
export type Role = "owner" | "editor" | "user";

export type User = {
  id: string;
  username: string;
  passwordHash: string;
  /** null = unlimited */
  maxVolume: number | null;
  role: Role;
  /** false = this account cannot play soundboard clips. Missing means enabled. */
  soundsEnabled?: boolean;
  createdAt: string;
  updatedAt: string;
};

export type PublicUser = {
  username: string;
  role: Role;
  maxVolume: number | null;
  soundboardEnabled: boolean;
  soundsEnabled: boolean;
  /** null = no extra ceiling for non-admins. */
  outputCap: number | null;
};

type UsersFile = { users: User[] };

const USERNAME_RE = /^[a-zA-Z0-9._-]{2,32}$/;

function ensureDir(): void {
  fs.mkdirSync(path.dirname(config.usersPath), { recursive: true });
}

function defaultMaxVolume(role: Role): number | null {
  if (role === "owner") return 80;
  if (role === "editor") return 60;
  return 40;
}

/** First-boot seed from App Service / local env only (never commit plaintext). */
function seedUsers(): User[] {
  const now = new Date().toISOString();
  const fromEnvUser = process.env.OWNER_USERNAME?.trim();
  const fromEnvPass = process.env.OWNER_PASSWORD;
  if (fromEnvUser && fromEnvPass) {
    const hash = bcrypt.hashSync(fromEnvPass, 10);
    return [
      {
        id: randomUUID(),
        username: fromEnvUser.toLowerCase(),
        passwordHash: hash,
        maxVolume: null,
        role: "owner",
        createdAt: now,
        updatedAt: now,
      },
    ];
  }
  console.warn(
    "No users.json and no OWNER_USERNAME/OWNER_PASSWORD — starting with zero users. Set those env vars once to bootstrap an owner.",
  );
  return [];
}

function readUsersFile(): UsersFile {
  ensureDir();
  if (!fs.existsSync(config.usersPath)) {
    const seeded = { users: seedUsers() };
    writeUsersFile(seeded);
    console.log(
      `Created ${config.usersPath} with ${seeded.users.length} user(s)`,
    );
    return seeded;
  }
  try {
    const parsed = JSON.parse(
      fs.readFileSync(config.usersPath, "utf8"),
    ) as UsersFile;
    if (!parsed || !Array.isArray(parsed.users)) return { users: [] };
    return { users: parsed.users };
  } catch {
    return { users: [] };
  }
}

function writeUsersFile(data: UsersFile): void {
  ensureDir();
  fs.writeFileSync(
    config.usersPath,
    `${JSON.stringify(data, null, 2)}\n`,
    "utf8",
  );
}

export function normalizeRole(input: unknown): Role | null {
  if (input === "owner" || input === "editor" || input === "user") return input;
  // Legacy alias from older builds
  if (input === "admin") return "owner";
  return null;
}

export function normalizeUsername(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const username = input.trim().toLowerCase();
  if (!USERNAME_RE.test(username)) return null;
  return username;
}

export function listUsers(): User[] {
  return readUsersFile().users.sort((a, b) =>
    a.username.localeCompare(b.username),
  );
}

export function findUser(username: string): User | undefined {
  const key = username.trim().toLowerCase();
  return listUsers().find((u) => u.username === key);
}

export function findUserById(id: string): User | undefined {
  return listUsers().find((u) => u.id === id);
}

export function toPublicUser(
  user: User,
  settings: { soundboardEnabled: boolean; outputCap: number | null },
): PublicUser {
  return {
    username: user.username,
    role: user.role,
    maxVolume: user.maxVolume,
    soundboardEnabled: settings.soundboardEnabled,
    soundsEnabled: user.soundsEnabled !== false,
    outputCap: settings.outputCap,
  };
}

export function canEditSounds(role: Role): boolean {
  return role === "owner" || role === "editor";
}

export function isOwner(role: Role): boolean {
  return role === "owner";
}

export async function createUser(input: {
  username: unknown;
  password: unknown;
  role?: unknown;
  maxVolume?: unknown;
  soundsEnabled?: unknown;
}): Promise<User> {
  const username = normalizeUsername(input.username);
  if (!username) {
    throw new Error("Username must be 2–32 chars (letters, numbers, . _ -)");
  }
  if (typeof input.password !== "string" || input.password.length < 4) {
    throw new Error("Password must be at least 4 characters");
  }
  const role = normalizeRole(input.role ?? "user") ?? "user";
  if (findUser(username)) throw new Error("Username already exists");

  let maxVolume = defaultMaxVolume(role);
  if (
    input.maxVolume === null ||
    (typeof input.maxVolume === "number" && Number.isFinite(input.maxVolume))
  ) {
    maxVolume =
      input.maxVolume === null
        ? null
        : Math.min(100, Math.max(1, Math.round(input.maxVolume as number)));
  }

  const now = new Date().toISOString();
  const user: User = {
    id: randomUUID(),
    username,
    passwordHash: await bcrypt.hash(input.password, 10),
    maxVolume,
    role,
    soundsEnabled:
      typeof input.soundsEnabled === "boolean" ? input.soundsEnabled : true,
    createdAt: now,
    updatedAt: now,
  };
  const data = readUsersFile();
  data.users.push(user);
  writeUsersFile(data);
  return user;
}

export async function updateUser(
  id: string,
  patch: {
    username?: unknown;
    role?: unknown;
    maxVolume?: unknown;
    password?: unknown;
    soundsEnabled?: unknown;
  },
  actor: User,
): Promise<User> {
  const data = readUsersFile();
  const idx = data.users.findIndex((u) => u.id === id);
  if (idx < 0) throw new Error("User not found");
  const current = data.users[idx]!;

  if (current.role === "owner" && actor.id !== current.id) {
    const owners = data.users.filter((u) => u.role === "owner");
    if (
      owners.length <= 1 &&
      normalizeRole(patch.role) != null &&
      normalizeRole(patch.role) !== "owner"
    ) {
      throw new Error("Cannot demote the last owner");
    }
  }

  const next: User = { ...current, updatedAt: new Date().toISOString() };

  if ("username" in patch) {
    const username = normalizeUsername(patch.username);
    if (!username) {
      throw new Error(
        "Invalid username (2–32 chars: letters, numbers, . _ -)",
      );
    }
    if (username !== current.username) {
      const taken = data.users.some(
        (u) => u.id !== current.id && u.username === username,
      );
      if (taken) throw new Error("Username already exists");
      next.username = username;
    }
  }

  if ("role" in patch) {
    const role = normalizeRole(patch.role);
    if (!role) throw new Error("Invalid role");
    next.role = role;
  }

  if ("maxVolume" in patch) {
    if (patch.maxVolume === null) next.maxVolume = null;
    else if (
      typeof patch.maxVolume === "number" &&
      Number.isFinite(patch.maxVolume)
    ) {
      next.maxVolume = Math.min(100, Math.max(1, Math.round(patch.maxVolume)));
    } else {
      throw new Error("maxVolume must be a number or null");
    }
  }

  if ("soundsEnabled" in patch) {
    if (typeof patch.soundsEnabled !== "boolean") {
      throw new Error("soundsEnabled must be a boolean");
    }
    next.soundsEnabled = patch.soundsEnabled;
  }

  if ("password" in patch) {
    if (typeof patch.password !== "string" || patch.password.length < 4) {
      throw new Error("Password must be at least 4 characters");
    }
    next.passwordHash = await bcrypt.hash(patch.password, 10);
  }

  data.users[idx] = next;
  writeUsersFile(data);
  return next;
}

export function deleteUser(id: string, actor: User): boolean {
  const data = readUsersFile();
  const target = data.users.find((u) => u.id === id);
  if (!target) return false;
  if (target.id === actor.id) throw new Error("Cannot delete your own account");
  if (target.role === "owner") {
    const owners = data.users.filter((u) => u.role === "owner");
    if (owners.length <= 1) throw new Error("Cannot delete the last owner");
  }
  data.users = data.users.filter((u) => u.id !== id);
  writeUsersFile(data);
  return true;
}

/** Loudest blast or room level this account may set. Owners are uncapped. */
export function volumeLimitForUser(user: User | undefined): number {
  if (!user || user.role === "owner") return 100;
  const personal = user.maxVolume == null ? 100 : user.maxVolume;
  const cap = getOutputCap();
  if (cap == null) return personal;
  return Math.min(personal, cap);
}

export function clampVolumeForUser(
  username: string,
  volume: number | undefined,
  fallback: number,
): number {
  const user = findUser(username);
  const requested =
    typeof volume === "number" && Number.isFinite(volume)
      ? Math.round(volume)
      : fallback;
  const bounded = Math.min(100, Math.max(1, requested));
  return Math.min(bounded, volumeLimitForUser(user));
}

/** Room volume may be 0. Same ceiling rules as blast volume. */
export function clampRoomVolumeForUser(username: string, volume: number): number {
  const user = findUser(username);
  const bounded = Math.min(100, Math.max(0, Math.round(volume)));
  return Math.min(bounded, volumeLimitForUser(user));
}

export function publicUserView(user: User): Omit<User, "passwordHash"> {
  const { passwordHash: _, ...rest } = user;
  return { ...rest, soundsEnabled: user.soundsEnabled !== false };
}
