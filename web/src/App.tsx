import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from "react";
import {
  api,
  mediaUrl,
  type AuthUser,
  type ManagedUser,
  type NowPlaying,
  type Role,
  type Room,
  type Sound,
  type SoundSchedule,
} from "./api";

type Toast = { kind: "ok" | "error"; message: string } | null;
type Status =
  | { kind: "idle" }
  | { kind: "sending"; name: string }
  | { kind: "playing"; name: string; room: string }
  | { kind: "error"; message: string };
type SourceTab = "all" | "favorites" | "preset" | "upload";
type SortKey = "title" | "added";
type SortDir = "asc" | "desc";
type MainTab = "board" | "tags" | "upload" | "schedules" | "users";

const SORT_STORAGE_KEY = "carnival.boardSort";

function loadSort(): { key: SortKey; dir: SortDir } {
  try {
    const raw = localStorage.getItem(SORT_STORAGE_KEY);
    const [key, dir] = (raw ?? "").split(":");
    if (
      (key === "title" || key === "added") &&
      (dir === "asc" || dir === "desc")
    ) {
      return { key, dir };
    }
  } catch {
    // private mode
  }
  return { key: "title", dir: "asc" };
}

function formatAdded(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function favoriteStorageKey(username: string): string {
  return `carnival.favorites.${username}`;
}

function loadLocalFavorites(username: string): string[] {
  try {
    const raw = localStorage.getItem(favoriteStorageKey(username));
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

function canEditSounds(user: AuthUser | null): boolean {
  return user?.role === "owner" || user?.role === "editor";
}

function isOwner(user: AuthUser | null): boolean {
  return user?.role === "owner";
}

function roleLabel(role: string): string {
  if (role === "owner") return "full admin";
  if (role === "editor") return "sound admin";
  return "user";
}
/** null = all, "__none__" = untagged sounds, otherwise a tag name */
type TagFilter = string | null;

const NO_TAGS_FILTER = "__none__";

const WEEKDAYS: Array<{ day: number; label: string }> = [
  { day: 1, label: "Mon" },
  { day: 2, label: "Tue" },
  { day: 3, label: "Wed" },
  { day: 4, label: "Thu" },
  { day: 5, label: "Fri" },
  { day: 6, label: "Sat" },
  { day: 7, label: "Sun" },
];

function formatScheduleDays(days: number[]): string {
  const set = new Set(days);
  const labels = WEEKDAYS.filter((w) => set.has(w.day)).map((w) => w.label);
  if (labels.length === 5 && [1, 2, 3, 4, 5].every((d) => set.has(d))) {
    return "Weekdays";
  }
  if (labels.length === 7) return "Every day";
  return labels.join("·") || "—";
}

function volumeCeiling(user: AuthUser | null): number {
  if (!user) return 100;
  // Full admins control output themselves and are not limited by the ceiling.
  if (user.role === "owner") return 100;
  const personal = user.maxVolume == null ? 100 : user.maxVolume;
  if (user.outputCap == null) return personal;
  return Math.min(personal, user.outputCap);
}

function userCanPlaySounds(user: AuthUser | null): boolean {
  return Boolean(user?.soundboardEnabled && user.soundsEnabled !== false);
}

const PUBLIC_GUEST: AuthUser = {
  username: "guest",
  role: "user",
  maxVolume: null,
  soundboardEnabled: true,
  soundsEnabled: true,
  outputCap: null,
};

function BrandLockup({ product = "Sonos Soundboard" }: { product?: string }) {
  return (
    <div className="brand-lockup">
      <div className="brand-mark-row">
        <img
          className="brand-mark"
          src="/hypersolid-mark.svg"
          alt=""
          width={34}
          height={34}
        />
        <h1 className="brand">Hypersolid</h1>
      </div>
      <p className="brand-product">{product}</p>
    </div>
  );
}

const DEFAULT_PAD_COLOR = "#ff7b00";

/** Distinct, similarly bright faces so each tag reads on the button. */
const TAG_COLORS = [
  "#ff7b00",
  "#e23b4a",
  "#3b82f6",
  "#22c55e",
  "#a855f7",
  "#f5c542",
  "#14b8a6",
  "#f472b6",
  "#6366f1",
  "#84cc16",
  "#fb7185",
  "#06b6d4",
  "#f97316",
  "#8b5cf6",
  "#10b981",
  "#eab308",
];

function hashTag(tag: string): number {
  let hash = 2166136261;
  for (let i = 0; i < tag.length; i++) {
    hash ^= tag.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function tagColor(tag: string): string {
  return TAG_COLORS[hashTag(tag) % TAG_COLORS.length] ?? DEFAULT_PAD_COLOR;
}

function tagInk(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const y = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return y > 0.62 ? "#1c1a1f" : "#fff";
}

function tagChipProps(
  tag: string,
  opts?: { active?: boolean; extra?: string },
): { className: string; style: CSSProperties } {
  const color = tagColor(tag);
  const extra = opts?.extra ? ` ${opts.extra}` : "";
  if (opts?.active) {
    return {
      className: `tag-chip toned active${extra}`,
      style: { background: color, borderColor: color, color: tagInk(color) },
    };
  }
  return {
    className: `tag-chip toned${extra}`,
    style: { borderColor: color, color },
  };
}

/** One tag is a solid face; several tags blend left-to-right. */
function padFace(tags: string[]): string {
  const colors = tags.map(tagColor);
  if (colors.length === 0) return DEFAULT_PAD_COLOR;
  if (colors.length === 1) return colors[0]!;
  const stops = colors
    .map((color, i) => `${color} ${(i / (colors.length - 1)) * 100}%`)
    .join(", ");
  return `linear-gradient(135deg, ${stops})`;
}

function padGlow(tags: string[]): string {
  return tags.length > 0 ? tagColor(tags[0]!) : DEFAULT_PAD_COLOR;
}

function nameFromFile(file: File): string {
  return file.name
    .replace(/\.[^.]+$/, "")
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 64);
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [publicBoard, setPublicBoard] = useState(false);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [sounds, setSounds] = useState<Sound[]>([]);
  const [roomId, setRoomId] = useState("");
  const [blastVolume, setBlastVolume] = useState(22);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [nowPlaying, setNowPlaying] = useState<NowPlaying | null>(null);
  const [transportBusy, setTransportBusy] = useState(false);
  const [roomVolume, setRoomVolume] = useState(20);
  const [volumeDragging, setVolumeDragging] = useState(false);
  const [ducking, setDucking] = useState(false);
  const volumeTimer = useRef<number | null>(null);
  const [toast, setToast] = useState<Toast>(null);
  const [loginUser, setLoginUser] = useState("");
  const [loginPass, setLoginPass] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);
  const initialSort = loadSort();
  const [sourceTab, setSourceTab] = useState<SourceTab>("all");
  const [sortKey, setSortKey] = useState<SortKey>(initialSort.key);
  const [sortDir, setSortDir] = useState<SortDir>(initialSort.dir);
  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
  const [mainTab, setMainTab] = useState<MainTab>("board");
  const [activeTag, setActiveTag] = useState<TagFilter>(null);
  const [nameQuery, setNameQuery] = useState("");
  const [catalogTags, setCatalogTags] = useState<string[]>([]);
  const [newCatalogTag, setNewCatalogTag] = useState("");
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [deletingTag, setDeletingTag] = useState<string | null>(null);
  const [uploadTags, setUploadTags] = useState("");
  const [uploadName, setUploadName] = useState("");
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false);
  const uploadNameTouched = useRef(false);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [editingTagsId, setEditingTagsId] = useState<string | null>(null);
  const [draftTags, setDraftTags] = useState<string[]>([]);
  const [draftName, setDraftName] = useState("");
  /** 0–10 UI scale (50 steps of 0.2); maps to volumeScale 0–1. */
  const [draftVolume, setDraftVolume] = useState(10);
  const [draftTrimStart, setDraftTrimStart] = useState(0);
  const [draftTrimEnd, setDraftTrimEnd] = useState(0);
  const [newTagInput, setNewTagInput] = useState("");
  const [schedules, setSchedules] = useState<SoundSchedule[]>([]);
  const [scheduleTimezone, setScheduleTimezone] = useState("Europe/Amsterdam");
  const [schedSoundId, setSchedSoundId] = useState("");
  const [schedTime, setSchedTime] = useState("09:00");
  const [schedDays, setSchedDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [schedRoomId, setSchedRoomId] = useState("");
  const [schedVolume, setSchedVolume] = useState("");
  const [schedLabel, setSchedLabel] = useState("");
  const [schedBusy, setSchedBusy] = useState(false);
  const [schedEditingId, setSchedEditingId] = useState<string | null>(null);
  const [padMenuId, setPadMenuId] = useState<string | null>(null);
  const [managedUsers, setManagedUsers] = useState<ManagedUser[]>([]);
  const [newUserName, setNewUserName] = useState("");
  const [newUserPass, setNewUserPass] = useState("");
  const [newUserRole, setNewUserRole] = useState<Role>("user");
  const [newUserMaxVol, setNewUserMaxVol] = useState("40");
  const [usersBusy, setUsersBusy] = useState(false);
  const [outputCapDraft, setOutputCapDraft] = useState("");
  const [userPassDrafts, setUserPassDrafts] = useState<Record<string, string>>(
    {},
  );
  const [userVolDrafts, setUserVolDrafts] = useState<Record<string, string>>(
    {},
  );
  const [userNameDrafts, setUserNameDrafts] = useState<
    Record<string, string>
  >({});
  const [userRoleDrafts, setUserRoleDrafts] = useState<Record<string, Role>>(
    {},
  );
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const previewAudio = useRef<HTMLAudioElement | null>(null);
  const playSeq = useRef(0);
  const activeTimer = useRef<number | null>(null);

  const maxBlast = volumeCeiling(user);

  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);

  const scopedSounds = useMemo(() => {
    if (sourceTab === "favorites") {
      return sounds.filter((s) => favoriteSet.has(s.id));
    }
    if (sourceTab === "all") return sounds;
    return sounds.filter((s) => s.source === sourceTab);
  }, [sounds, sourceTab, favoriteSet]);

  const sourceCounts = useMemo(() => {
    let preset = 0;
    let upload = 0;
    let favorites = 0;
    for (const s of sounds) {
      if (s.source === "preset") preset += 1;
      else upload += 1;
      if (favoriteSet.has(s.id)) favorites += 1;
    }
    return { all: sounds.length, favorites, preset, upload };
  }, [sounds, favoriteSet]);

  const allTags = useMemo(() => {
    const set = new Set<string>(catalogTags);
    for (const s of sounds) {
      for (const tag of s.tags ?? []) set.add(tag);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [sounds, catalogTags]);

  const availableTags = useMemo(() => {
    const used = new Set<string>();
    for (const s of scopedSounds) {
      for (const tag of s.tags ?? []) used.add(tag);
    }
    // Keep catalog tags visible even if unused (so admins can assign them)
    const set = new Set<string>([...used, ...catalogTags]);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [scopedSounds, catalogTags]);

  const untaggedCount = useMemo(() => {
    return scopedSounds.filter((s) => (s.tags ?? []).length === 0).length;
  }, [scopedSounds]);

  const visibleSounds = useMemo(() => {
    const query = nameQuery.trim().toLowerCase();
    const filtered = sounds.filter((s) => {
      if (sourceTab === "favorites" && !favoriteSet.has(s.id)) return false;
      if (sourceTab !== "all" && sourceTab !== "favorites" && s.source !== sourceTab) {
        return false;
      }
      if (activeTag === NO_TAGS_FILTER && (s.tags ?? []).length > 0) return false;
      if (
        activeTag &&
        activeTag !== NO_TAGS_FILTER &&
        !(s.tags ?? []).includes(activeTag)
      ) {
        return false;
      }
      if (query && !s.name.toLowerCase().includes(query)) return false;
      return true;
    });
    const dir = sortDir === "asc" ? 1 : -1;
    const addedMs = (sound: Sound) => {
      const ms = Date.parse(sound.createdAt);
      return Number.isFinite(ms) ? ms : 0;
    };
    return filtered.sort((a, b) => {
      const byName = a.name.localeCompare(b.name, undefined, {
        sensitivity: "base",
        numeric: true,
      });
      if (sortKey === "added") {
        const byDate = addedMs(a) - addedMs(b);
        return (byDate === 0 ? byName : byDate) * dir;
      }
      return byName * dir;
    });
  }, [sounds, sourceTab, activeTag, nameQuery, favoriteSet, sortKey, sortDir]);

  useEffect(() => {
    if (
      activeTag &&
      activeTag !== NO_TAGS_FILTER &&
      !availableTags.includes(activeTag)
    ) {
      setActiveTag(null);
    }
  }, [activeTag, availableTags]);

  const refreshNowPlaying = useCallback(async () => {
    try {
      const res = await api.nowPlaying(roomId || undefined);
      setNowPlaying(res.nowPlaying);
    } catch {
      // keep last known state; rooms may still be discovering
    }
  }, [roomId]);

  const showToast = useCallback((kind: "ok" | "error", message: string) => {
    setToast({ kind, message });
    window.setTimeout(() => setToast(null), 2800);
  }, []);

  const refreshSchedules = useCallback(async () => {
    const res = await api.schedules();
    setSchedules(res.schedules);
    setScheduleTimezone(res.timezone);
  }, []);

  const refreshUsers = useCallback(async () => {
    const res = await api.users();
    setManagedUsers(res.users);
    setUserVolDrafts(
      Object.fromEntries(
        res.users.map((u) => [
          u.id,
          u.maxVolume == null ? "" : String(u.maxVolume),
        ]),
      ),
    );
    setUserNameDrafts(
      Object.fromEntries(res.users.map((u) => [u.id, u.username])),
    );
    setUserRoleDrafts(
      Object.fromEntries(res.users.map((u) => [u.id, u.role])),
    );
    setUserPassDrafts({});
    setEditingUserId(null);
    setUser((prev) =>
      prev
        ? {
            ...prev,
            soundboardEnabled: res.settings.soundboardEnabled,
            outputCap: res.settings.outputCap,
          }
        : prev,
    );
    setOutputCapDraft(
      res.settings.outputCap == null ? "" : String(res.settings.outputCap),
    );
  }, []);

  const refreshBoard = useCallback(async (opts?: { refreshRooms?: boolean }) => {
    if (opts?.refreshRooms) {
      const [roomsRes, soundsRes] = await Promise.all([
        api.rooms({ refresh: true }),
        api.sounds(),
      ]);
      setRooms(roomsRes.rooms);
      setSounds(soundsRes.sounds);
      if (soundsRes.tags) setCatalogTags(soundsRes.tags);
      return;
    }
    const soundsRes = await api.sounds();
    setSounds(soundsRes.sounds);
    if (soundsRes.tags) setCatalogTags(soundsRes.tags);
  }, []);

  const applyUser = useCallback((next: AuthUser) => {
    setUser({
      ...next,
      soundboardEnabled: next.soundboardEnabled !== false,
      soundsEnabled: next.soundsEnabled !== false,
      outputCap: next.outputCap ?? null,
    });
    const ceiling = volumeCeiling({
      ...next,
      soundboardEnabled: next.soundboardEnabled !== false,
      soundsEnabled: next.soundsEnabled !== false,
      outputCap: next.outputCap ?? null,
    });
    const saved = localStorage.getItem(`carnival.blastVolume.${next.username}`);
    const n = saved ? Number(saved) : Math.min(22, ceiling);
    const initial = Number.isFinite(n)
      ? Math.min(ceiling, Math.max(1, n))
      : Math.min(22, ceiling);
    setBlastVolume(initial);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const health = await api.health();
        if (cancelled) return;
        if (health.publicSoundboard) {
          setPublicBoard(true);
          setUser(PUBLIC_GUEST);
          setFavoriteIds(loadLocalFavorites(PUBLIC_GUEST.username));
          const soundsRes = await api.sounds();
          if (cancelled) return;
          setSounds(soundsRes.sounds);
          if (soundsRes.tags) setCatalogTags(soundsRes.tags);
          return;
        }
        const me = await api.me();
        if (cancelled) return;
        applyUser(me);
        const [roomsRes, soundsRes, favoritesRes] = await Promise.all([
          api.rooms(),
          api.sounds(),
          api.favorites().catch(() => ({ ids: [] as string[] })),
        ]);
        if (cancelled) return;
        setRooms(roomsRes.rooms);
        setSounds(soundsRes.sounds);
        setFavoriteIds(favoritesRes.ids);
        if (soundsRes.tags) setCatalogTags(soundsRes.tags);
        if (canEditSounds(me)) await refreshSchedules();
        if (isOwner(me)) await refreshUsers();
      } catch {
        if (!cancelled) setUser(null);
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyUser, refreshSchedules, refreshUsers]);

  useEffect(() => {
    if (!user) return;
    if (blastVolume > maxBlast) setBlastVolume(maxBlast);
  }, [user, maxBlast, blastVolume]);

  useEffect(() => {
    try {
      localStorage.setItem(SORT_STORAGE_KEY, `${sortKey}:${sortDir}`);
    } catch {
      // ignore
    }
  }, [sortKey, sortDir]);

  useEffect(() => {
    if (!user || publicBoard) return;
    let cancelled = false;
    const id = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void api
        .me()
        .then((me) => {
          if (cancelled) return;
          setUser((prev) =>
            prev
              ? {
                  ...prev,
                  ...me,
                  soundboardEnabled: me.soundboardEnabled !== false,
                  soundsEnabled: me.soundsEnabled !== false,
                  outputCap: me.outputCap ?? null,
                }
              : prev,
          );
        })
        .catch(() => undefined);
    }, 15000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [user?.username, publicBoard]);

  useEffect(() => {
    if (!schedSoundId && sounds.length > 0) {
      setSchedSoundId(sounds[0]!.id);
    }
  }, [sounds, schedSoundId]);

  useEffect(() => {
    if (!user) return;
    const allowed =
      mainTab === "board" ||
      (canEditSounds(user) &&
        (mainTab === "tags" ||
          mainTab === "upload" ||
          mainTab === "schedules")) ||
      (isOwner(user) && mainTab === "users");
    if (!allowed) setMainTab("board");
  }, [user, mainTab]);

  useEffect(() => {
    if (!padMenuId) return;
    const onPointer = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      const host = el?.closest("[data-pad-id]");
      if (host?.getAttribute("data-pad-id") === padMenuId) return;
      setPadMenuId(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPadMenuId(null);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [padMenuId]);

  useEffect(() => {
    if (!user || publicBoard) {
      setNowPlaying(null);
      return;
    }
    if (rooms.length === 0) {
      setNowPlaying(null);
      return;
    }
    let cancelled = false;
    const tick = () => {
      if (cancelled) return;
      if (document.visibilityState === "hidden") return;
      void refreshNowPlaying();
    };
    tick();
    const id = window.setInterval(tick, 5000);
    const onVis = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [user, refreshNowPlaying, rooms.length, publicBoard]);

  // Pick up speakers if discovery finishes after login (LAN). No-op on Azure.
  useEffect(() => {
    if (!user || publicBoard || rooms.length > 0) return;
    let cancelled = false;
    const id = window.setInterval(() => {
      if (cancelled || document.visibilityState === "hidden") return;
      void api
        .rooms()
        .then((res) => {
          if (!cancelled && res.rooms.length > 0) setRooms(res.rooms);
        })
        .catch(() => undefined);
    }, 8000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [user, rooms.length]);

  useEffect(() => {
    return () => {
      previewAudio.current?.pause();
      if (activeTimer.current) window.clearTimeout(activeTimer.current);
      if (volumeTimer.current) window.clearTimeout(volumeTimer.current);
    };
  }, []);

  async function onLogin(e: FormEvent) {
    e.preventDefault();
    setLoggingIn(true);
    try {
      const me = await api.login(loginUser.trim(), loginPass);
      applyUser(me);
      showToast("ok", `Welcome, ${me.username}`);
      // Don't treat post-login fetches as credential failure (Sonos/schedules can fail on LAN).
      try {
        await refreshBoard();
        const favoritesRes = await api.favorites();
        setFavoriteIds(favoritesRes.ids);
        if (canEditSounds(me)) await refreshSchedules();
        if (isOwner(me)) await refreshUsers();
      } catch (err) {
        showToast(
          "error",
          err instanceof Error
            ? `Signed in, but load failed: ${err.message}`
            : "Signed in, but board data failed to load",
        );
      }
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Login failed");
    } finally {
      setLoggingIn(false);
    }
  }

  async function onLogout() {
    previewAudio.current?.pause();
    await api.logout();
    setUser(null);
    setRooms([]);
    setSounds([]);
    setFavoriteIds([]);
    setCatalogTags([]);
    setSchedules([]);
    setManagedUsers([]);
    setNowPlaying(null);
    setStatus({ kind: "idle" });
  }

  function formatClock(sec: number | null): string {
    if (sec == null || !Number.isFinite(sec)) return "–:––";
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, "0")}`;
  }

  useEffect(() => {
    if (!nowPlaying || volumeDragging || ducking) return;
    setRoomVolume(nowPlaying.volume);
  }, [nowPlaying, volumeDragging, ducking]);

  async function onTransport(action: "toggle" | "next") {
    if (transportBusy) return;
    setTransportBusy(true);
    try {
      const result = await api.transport(action, roomId || undefined);
      setNowPlaying((prev) =>
        prev ? { ...prev, state: result.state } : prev,
      );
      // Spotify/VLI metadata can lag a beat after skip
      window.setTimeout(() => {
        void refreshNowPlaying();
      }, action === "next" ? 700 : 250);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Transport failed",
      );
    } finally {
      setTransportBusy(false);
    }
  }

  function onRoomVolumeInput(next: number) {
    const ceiling = maxBlast;
    const volume = Math.min(ceiling, Math.max(0, next));
    setRoomVolume(volume);
    setVolumeDragging(true);
    if (volumeTimer.current) window.clearTimeout(volumeTimer.current);
    volumeTimer.current = window.setTimeout(() => {
      void api
        .setVolume(volume, roomId || undefined)
        .then((res) => {
          setRoomVolume(res.volume);
          setNowPlaying((prev) =>
            prev ? { ...prev, volume: res.volume } : prev,
          );
        })
        .catch((err) => {
          showToast(
            "error",
            err instanceof Error ? err.message : "Volume failed",
          );
        })
        .finally(() => setVolumeDragging(false));
    }, 180);
  }

  async function onSingalong() {
    if (ducking || transportBusy) return;
    setDucking(true);
    const previous = roomVolume;
    // Optimistic duck (~25%), never show mute-at-0
    const optimistic = Math.max(
      5,
      Math.min(previous, Math.round(previous * 0.25)),
    );
    setRoomVolume(optimistic);
    setNowPlaying((prev) =>
      prev ? { ...prev, volume: optimistic } : prev,
    );
    try {
      const result = await api.duck({
        roomId: roomId || undefined,
        durationMs: 1000,
      });
      setRoomVolume(result.volume);
      setNowPlaying((prev) =>
        prev ? { ...prev, volume: result.volume } : prev,
      );
    } catch (err) {
      setRoomVolume(previous);
      showToast(
        "error",
        err instanceof Error ? err.message : "Singalong duck failed",
      );
    } finally {
      setDucking(false);
    }
  }

  function onPlay(sound: Sound) {
    if (!userCanPlaySounds(user)) return;
    const seq = ++playSeq.current;
    setActiveId(sound.id);
    setStatus({ kind: "sending", name: sound.name });

    if (activeTimer.current) window.clearTimeout(activeTimer.current);

    void api
      .play(sound.id, roomId || undefined, blastVolume)
      .then((result) => {
        if (seq !== playSeq.current) return;
        const speakers =
          typeof result.playersHit === "number" && result.playersHit > 0
            ? `${result.playersHit} speaker${result.playersHit === 1 ? "" : "s"}`
            : result.played.join(", ") || "Sonos";
        setStatus({ kind: "playing", name: sound.name, room: speakers });
        const holdMs = Math.max(600, Math.min(result.durationMs ?? 1200, 8000));
        activeTimer.current = window.setTimeout(() => {
          if (seq !== playSeq.current) return;
          setActiveId((id) => (id === sound.id ? null : id));
          setStatus({ kind: "idle" });
        }, holdMs);
      })
      .catch((err) => {
        if (seq !== playSeq.current) return;
        setActiveId(null);
        const message = err instanceof Error ? err.message : "Play failed";
        setStatus({ kind: "error", message });
        showToast("error", message);
      });
  }

  function onPreview(sound: Sound) {
    previewAudio.current?.pause();
    const audio = new Audio(mediaUrl(sound));
    previewAudio.current = audio;
    setPreviewId(sound.id);
    const scale = sound.volumeScale ?? 1;
    audio.volume = Math.min(1, Math.max(0, scale));
    const trimStart = sound.trimStartSec ?? 0;
    const trimEnd = sound.trimEndSec ?? 0;

    const clearPreview = () =>
      setPreviewId((id) => (id === sound.id ? null : id));

    audio.onloadedmetadata = () => {
      if (trimStart > 0 && Number.isFinite(audio.duration)) {
        audio.currentTime = Math.min(trimStart, Math.max(0, audio.duration - 0.05));
      }
    };
    audio.ontimeupdate = () => {
      if (trimEnd <= 0 || !Number.isFinite(audio.duration)) return;
      if (audio.currentTime >= audio.duration - trimEnd) {
        audio.pause();
        clearPreview();
      }
    };
    audio.onended = clearPreview;
    audio.onerror = () => {
      clearPreview();
      showToast("error", "Preview failed — is the bridge reachable?");
    };
    void audio.play().catch(() => {
      setPreviewId(null);
      showToast("error", "Browser blocked audio preview");
    });
  }

  async function onToggleFavorite(sound: Sound) {
    if (!user) return;
    if (publicBoard) {
      setFavoriteIds((prev) => {
        const next = prev.includes(sound.id)
          ? prev.filter((id) => id !== sound.id)
          : [...prev, sound.id];
        try {
          localStorage.setItem(
            favoriteStorageKey(user.username),
            JSON.stringify(next),
          );
        } catch {
          // ignore
        }
        return next;
      });
      return;
    }
    const prev = favoriteIds;
    const optimistic = prev.includes(sound.id)
      ? prev.filter((id) => id !== sound.id)
      : [...prev, sound.id];
    setFavoriteIds(optimistic);
    try {
      const res = await api.toggleFavorite(sound.id);
      setFavoriteIds(res.ids);
    } catch (err) {
      setFavoriteIds(prev);
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not update favorite",
      );
    }
  }

  function onChooseUpload(file: File | null) {
    setUploadFile(file);
    if (!file) return;
    if (!uploadNameTouched.current) setUploadName(nameFromFile(file));
  }

  async function onUpload() {
    if (!uploadFile || uploadBusy) return;
    setUploadBusy(true);
    try {
      const { sound } = await api.upload(uploadFile, {
        tags: uploadTags,
        name: uploadName,
      });
      setSounds((prev) =>
        [...prev.filter((s) => s.id !== sound.id), sound].sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
      );
      setUploadTags("");
      setUploadName("");
      setUploadFile(null);
      uploadNameTouched.current = false;
      if (uploadInputRef.current) uploadInputRef.current.value = "";
      setSourceTab("upload");
      setMainTab("board");
      showToast("ok", `Uploaded ${sound.name}`);
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploadBusy(false);
    }
  }

  async function onDelete(sound: Sound) {
    try {
      await api.deleteSound(sound.id);
      setSounds((prev) => prev.filter((s) => s.id !== sound.id));
      showToast("ok", `Deleted ${sound.name}`);
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Delete failed");
    }
  }

  function normalizeTagInput(raw: string): string {
    return raw
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^a-z0-9_-]/g, "")
      .slice(0, 32);
  }

  function beginEditTags(sound: Sound) {
    setMainTab("board");
    setEditingTagsId(sound.id);
    setDraftTags([...(sound.tags ?? [])]);
    setDraftName(sound.name);
    setDraftVolume(
      Math.round((sound.volumeScale ?? 1) * 50) / 5, // 0–10, step 0.2
    );
    setDraftTrimStart(sound.trimStartSec ?? 0);
    setDraftTrimEnd(sound.trimEndSec ?? 0);
    setNewTagInput("");
  }

  function cancelEditTags() {
    setEditingTagsId(null);
    setDraftTags([]);
    setDraftName("");
    setDraftVolume(10);
    setDraftTrimStart(0);
    setDraftTrimEnd(0);
    setNewTagInput("");
  }

  function addDraftTag(raw: string) {
    const tag = normalizeTagInput(raw);
    if (!tag) return;
    setDraftTags((prev) => (prev.includes(tag) ? prev : [...prev, tag]));
    setNewTagInput("");
  }

  function removeDraftTag(tag: string) {
    setDraftTags((prev) => prev.filter((t) => t !== tag));
  }

  async function saveEditTags(sound: Sound) {
    try {
      const { sound: updated } = await api.updateSound(sound.id, {
        name: draftName,
        tags: draftTags,
        volumeScale: draftVolume / 10,
        trimStartSec: draftTrimStart,
        trimEndSec: draftTrimEnd,
      });
      // Prefer server fields; fall back to drafts if an older bridge omits them.
      const merged: Sound = {
        ...updated,
        volumeScale: updated.volumeScale ?? draftVolume / 10,
        trimStartSec: updated.trimStartSec ?? draftTrimStart,
        trimEndSec: updated.trimEndSec ?? draftTrimEnd,
      };
      setSounds((prev) =>
        prev
          .map((s) => (s.id === merged.id ? merged : s))
          .sort((a, b) => a.name.localeCompare(b.name)),
      );
      cancelEditTags();
      showToast("ok", `Updated “${updated.name}”`);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not update sound",
      );
    }
  }

  async function onCreateCatalogTag(e: FormEvent) {
    e.preventDefault();
    const tag = normalizeTagInput(newCatalogTag);
    if (!tag) return;
    setCatalogBusy(true);
    try {
      const res = await api.createTag(tag);
      setCatalogTags(res.tags);
      setNewCatalogTag("");
      showToast("ok", `Tag “${res.tag}” ready — assign it via Edit on a sound`);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not create tag",
      );
    } finally {
      setCatalogBusy(false);
    }
  }

  async function onDeleteTag(tag: string) {
    const used = sounds.filter((s) => (s.tags ?? []).includes(tag)).length;
    const detail =
      used > 0
        ? ` It will be removed from ${used} sound${used === 1 ? "" : "s"}.`
        : "";
    if (!window.confirm(`Delete the tag “${tag}”?${detail}`)) return;
    setDeletingTag(tag);
    try {
      const res = await api.deleteCatalogTag(tag);
      setCatalogTags(res.tags);
      setSounds(
        [...res.sounds].sort((a, b) => a.name.localeCompare(b.name)),
      );
      setActiveTag((prev) => (prev === tag ? null : prev));
      setDraftTags((prev) => prev.filter((t) => t !== tag));
      const cleared =
        res.removedFromSounds > 0
          ? ` and ${res.removedFromSounds} sound${res.removedFromSounds === 1 ? "" : "s"}`
          : "";
      showToast("ok", `Deleted tag “${tag}”${cleared}`);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not delete tag",
      );
    } finally {
      setDeletingTag(null);
    }
  }

  function toggleSchedDay(day: number) {
    setSchedDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort(),
    );
  }

  function resetScheduleForm() {
    setSchedEditingId(null);
    setSchedTime("09:00");
    setSchedDays([1, 2, 3, 4, 5]);
    setSchedRoomId("");
    setSchedVolume("");
    setSchedLabel("");
    if (sounds[0]) setSchedSoundId(sounds[0].id);
  }

  function beginEditSchedule(schedule: SoundSchedule) {
    setMainTab("schedules");
    setSchedEditingId(schedule.id);
    setSchedSoundId(schedule.soundId);
    setSchedTime(schedule.time);
    setSchedDays([...schedule.days].sort((a, b) => a - b));
    setSchedRoomId(schedule.roomId ?? "");
    setSchedVolume(
      schedule.volume != null ? String(schedule.volume) : "",
    );
    setSchedLabel(schedule.label ?? "");
  }

  async function onSaveSchedule(e: FormEvent) {
    e.preventDefault();
    if (!schedSoundId || schedDays.length === 0) return;
    setSchedBusy(true);
    try {
      const vol = schedVolume.trim() === "" ? null : Number(schedVolume);
      const payload = {
        soundId: schedSoundId,
        time: schedTime,
        days: schedDays,
        roomId: schedRoomId || null,
        volume: vol != null && Number.isFinite(vol) ? vol : null,
        label: schedLabel.trim(),
      };
      if (schedEditingId) {
        const existing = schedules.find((s) => s.id === schedEditingId);
        await api.updateSchedule(schedEditingId, {
          ...payload,
          enabled: existing?.enabled ?? true,
        });
        showToast("ok", "Schedule updated");
      } else {
        await api.createSchedule({
          ...payload,
          enabled: true,
        });
        showToast("ok", "Schedule saved");
      }
      await refreshSchedules();
      resetScheduleForm();
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not save schedule",
      );
    } finally {
      setSchedBusy(false);
    }
  }

  async function onToggleSchedule(schedule: SoundSchedule) {
    try {
      const { schedule: updated } = await api.updateSchedule(schedule.id, {
        enabled: !schedule.enabled,
      });
      setSchedules((prev) =>
        prev.map((s) => (s.id === updated.id ? updated : s)),
      );
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not update schedule",
      );
    }
  }

  async function onDeleteSchedule(schedule: SoundSchedule) {
    try {
      await api.deleteSchedule(schedule.id);
      setSchedules((prev) => prev.filter((s) => s.id !== schedule.id));
      if (schedEditingId === schedule.id) resetScheduleForm();
      showToast("ok", "Schedule removed");
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not delete schedule",
      );
    }
  }

  async function onToggleSoundboard() {
    if (!user) return;
    setUsersBusy(true);
    try {
      const next = !user.soundboardEnabled;
      const { settings } = await api.setSoundboardEnabled(next);
      setUser((prev) =>
        prev
          ? {
              ...prev,
              soundboardEnabled: settings.soundboardEnabled,
              outputCap: settings.outputCap,
            }
          : prev,
      );
      showToast(
        "ok",
        settings.soundboardEnabled
          ? "Soundboard enabled"
          : "Soundboard disabled — transport only",
      );
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not update setting",
      );
    } finally {
      setUsersBusy(false);
    }
  }

  async function onSaveOutputCap(e: FormEvent) {
    e.preventDefault();
    const raw = outputCapDraft.trim();
    let outputCap: number | null = null;
    if (raw !== "") {
      const n = Number(raw);
      if (!Number.isFinite(n)) {
        showToast("error", "Output ceiling must be a number from 0 to 100");
        return;
      }
      outputCap = Math.min(100, Math.max(0, Math.round(n)));
    }
    setUsersBusy(true);
    try {
      const { settings } = await api.setOutputCap(outputCap);
      setOutputCapDraft(
        settings.outputCap == null ? "" : String(settings.outputCap),
      );
      setUser((prev) =>
        prev ? { ...prev, outputCap: settings.outputCap } : prev,
      );
      showToast(
        "ok",
        settings.outputCap == null
          ? "Output ceiling cleared"
          : `Other users cannot go above ${settings.outputCap}`,
      );
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not update output ceiling",
      );
    } finally {
      setUsersBusy(false);
    }
  }

  async function onToggleUserSounds(target: ManagedUser) {
    const soundsEnabled = target.soundsEnabled === false;
    setUsersBusy(true);
    try {
      const { user: updated } = await api.updateUser(target.id, {
        soundsEnabled,
      });
      setManagedUsers((prev) =>
        prev.map((u) => (u.id === updated.id ? updated : u)),
      );
      if (user?.username === updated.username) {
        setUser((prev) =>
          prev
            ? { ...prev, soundsEnabled: updated.soundsEnabled !== false }
            : prev,
        );
      }
      showToast(
        "ok",
        updated.soundsEnabled === false
          ? `${updated.username} cannot play sounds`
          : `${updated.username} can play sounds`,
      );
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not update user",
      );
    } finally {
      setUsersBusy(false);
    }
  }

  async function onCreateUser(e: FormEvent) {
    e.preventDefault();
    setUsersBusy(true);
    try {
      const maxRaw = newUserMaxVol.trim();
      const body: {
        username: string;
        password: string;
        role: Role;
        maxVolume?: number | null;
      } = {
        username: newUserName.trim(),
        password: newUserPass,
        role: newUserRole,
      };
      if (maxRaw !== "") {
        const n = Number(maxRaw);
        body.maxVolume = Number.isFinite(n) ? n : null;
      }
      await api.createUser(body);
      setNewUserName("");
      setNewUserPass("");
      setNewUserRole("user");
      setNewUserMaxVol("40");
      await refreshUsers();
      showToast("ok", "User created");
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not create user",
      );
    } finally {
      setUsersBusy(false);
    }
  }

  function openUserEdit(target: ManagedUser) {
    setEditingUserId(target.id);
    setUserNameDrafts((prev) => ({ ...prev, [target.id]: target.username }));
    setUserRoleDrafts((prev) => ({ ...prev, [target.id]: target.role }));
    setUserVolDrafts((prev) => ({
      ...prev,
      [target.id]:
        target.maxVolume == null ? "" : String(target.maxVolume),
    }));
    setUserPassDrafts((prev) => ({ ...prev, [target.id]: "" }));
  }

  function closeUserEdit(target: ManagedUser) {
    setEditingUserId((id) => (id === target.id ? null : id));
    setUserNameDrafts((prev) => ({ ...prev, [target.id]: target.username }));
    setUserRoleDrafts((prev) => ({ ...prev, [target.id]: target.role }));
    setUserVolDrafts((prev) => ({
      ...prev,
      [target.id]:
        target.maxVolume == null ? "" : String(target.maxVolume),
    }));
    setUserPassDrafts((prev) => ({ ...prev, [target.id]: "" }));
  }

  async function onSaveUserEdits(target: ManagedUser) {
    const username = (userNameDrafts[target.id] ?? target.username)
      .trim()
      .toLowerCase();
    if (username.length < 2) {
      showToast("error", "Username must be at least 2 characters");
      return;
    }

    const role = userRoleDrafts[target.id] ?? target.role;
    const rawVol = (userVolDrafts[target.id] ?? "").trim();
    let maxVolume: number | null = null;
    if (rawVol !== "") {
      const n = Number(rawVol);
      if (!Number.isFinite(n)) {
        showToast("error", "Max volume must be a number or empty (unlimited)");
        return;
      }
      maxVolume = Math.min(100, Math.max(1, Math.round(n)));
    }

    const password = userPassDrafts[target.id] ?? "";
    if (password !== "" && password.length < 4) {
      showToast("error", "Password must be at least 4 characters");
      return;
    }

    const patch: {
      username?: string;
      role?: Role;
      maxVolume?: number | null;
      password?: string;
    } = {};
    if (username !== target.username) patch.username = username;
    if (role !== target.role) patch.role = role;
    if (maxVolume !== target.maxVolume) patch.maxVolume = maxVolume;
    if (password.length >= 4) patch.password = password;

    if (Object.keys(patch).length === 0) {
      setEditingUserId(null);
      showToast("ok", "No changes");
      return;
    }

    const wasSelf = user?.username === target.username;
    try {
      setUsersBusy(true);
      const { user: updated } = await api.updateUser(target.id, patch);
      setManagedUsers((prev) =>
        prev.map((u) => (u.id === updated.id ? updated : u)),
      );
      setUserNameDrafts((prev) => ({
        ...prev,
        [updated.id]: updated.username,
      }));
      setUserRoleDrafts((prev) => ({ ...prev, [updated.id]: updated.role }));
      setUserVolDrafts((prev) => ({
        ...prev,
        [updated.id]:
          updated.maxVolume == null ? "" : String(updated.maxVolume),
      }));
      setUserPassDrafts((prev) => ({ ...prev, [updated.id]: "" }));
      if (wasSelf) {
        if (patch.username && user) {
          const oldKey = `carnival.blastVolume.${user.username}`;
          const newKey = `carnival.blastVolume.${updated.username}`;
          const saved = localStorage.getItem(oldKey);
          if (saved != null) {
            localStorage.setItem(newKey, saved);
            localStorage.removeItem(oldKey);
          }
        }
      setUser((prev) =>
        prev
          ? {
              ...prev,
              username: updated.username,
              role: updated.role,
              maxVolume: updated.maxVolume,
              soundsEnabled: updated.soundsEnabled !== false,
            }
          : prev,
      );
      }
      setEditingUserId(null);
      showToast("ok", `Saved ${updated.username}`);
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not save user",
      );
    } finally {
      setUsersBusy(false);
    }
  }

  async function onDeleteManagedUser(target: ManagedUser) {
    if (!window.confirm(`Delete user “${target.username}”?`)) return;
    try {
      await api.deleteUser(target.id);
      setManagedUsers((prev) => prev.filter((u) => u.id !== target.id));
      if (editingUserId === target.id) setEditingUserId(null);
      showToast("ok", "User deleted");
    } catch (err) {
      showToast(
        "error",
        err instanceof Error ? err.message : "Could not delete user",
      );
    }
  }

  const editingSound =
    editingTagsId == null
      ? null
      : (sounds.find((s) => s.id === editingTagsId) ?? null);

  const suggestionTags = useMemo(() => {
    if (!editingSound) return [];
    return allTags.filter((t) => !draftTags.includes(t));
  }, [allTags, draftTags, editingSound]);

  if (booting) {
    return (
      <div className="app-shell">
        <p className="loading">Loading soundboard…</p>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="app-shell">
        <BrandLockup />
        <p className="sub">
          Overlay clips on Sonos without stopping the room — music ducks, then
          keeps going.
        </p>
        <section className="panel login-panel">
          <form className="form" onSubmit={onLogin}>
            <label>
              Username
              <input
                type="text"
                autoComplete="username"
                value={loginUser}
                onChange={(e) => setLoginUser(e.target.value)}
                required
              />
            </label>
            <label>
              Password
              <input
                type="password"
                autoComplete="current-password"
                value={loginPass}
                onChange={(e) => setLoginPass(e.target.value)}
                required
              />
            </label>
            <button className="btn" type="submit" disabled={loggingIn}>
              {loggingIn ? "Signing in…" : "Sign in"}
            </button>
          </form>
        </section>
        <footer className="site-footer">
          <span>For the bold and the brave</span>
          <a href="https://www.hypersolid.com/" target="_blank" rel="noreferrer">
            hypersolid.com
          </a>
        </footer>
        {toast && <div className={`toast ${toast.kind}`}>{toast.message}</div>}
      </div>
    );
  }

  const sonosLive = !publicBoard && rooms.length > 0;
  const playbackActive =
    nowPlaying?.state === "playing" || nowPlaying?.state === "transitioning";
  // "Nothing playing" is the empty title shown when Spotify is disconnected.
  const trackLoaded = Boolean(nowPlaying?.title?.trim());

  const statusText =
    status.kind === "sending"
      ? `Sending “${status.name}”…`
      : status.kind === "playing"
        ? `Playing “${status.name}” on ${status.room}`
        : status.kind === "error"
          ? status.message
          : publicBoard
            ? "Tap a pad to play in this browser"
            : !sonosLive
            ? "Browser soundboard · tap a pad to hear it here (no Sonos on this network)"
            : `${rooms.length} room${rooms.length === 1 ? "" : "s"} ready · pad = Sonos overlay · Preview in ···`;

  return (
    <div className="app-shell">
      <div className="topbar">
        <div>
          <BrandLockup />
          <p className="meta">
            {publicBoard
              ? "Public soundboard · play in this browser"
            : `Signed in as ${user.username} · ${roleLabel(user.role)}${
                !user.soundboardEnabled
                  ? " · soundboard off"
                  : user.soundsEnabled === false
                    ? " · sounds disabled for you"
                    : ""
              }${
                user.role === "owner"
                  ? user.outputCap != null
                    ? ` · others ≤ ${user.outputCap}`
                    : ""
                  : user.maxVolume != null || user.outputCap != null
                    ? ` · max vol ${maxBlast}`
                    : ""
              }`}
          </p>
        </div>
        <div className="controls">
          {sonosLive && (
            <label>
              Target room
              <select
                value={roomId}
                onChange={(e) => setRoomId(e.target.value)}
              >
                <option value="">All rooms</option>
                {rooms.map((room) => (
                  <option key={room.id} value={room.id}>
                    {room.name}
                    {room.players && room.players.length > 1
                      ? ` (${room.players.length} speakers)`
                      : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          {sonosLive && (
            <label className="volume-label">
              Blast vol {blastVolume} / {maxBlast}
              <input
                type="range"
                min={1}
                max={maxBlast}
                value={Math.min(blastVolume, maxBlast)}
                onChange={(e) => {
                  const next = Math.min(maxBlast, Number(e.target.value));
                  setBlastVolume(next);
                  localStorage.setItem(
                    `carnival.blastVolume.${user.username}`,
                    String(next),
                  );
                }}
              />
            </label>
          )}
          {!publicBoard && (
            <button
              className="btn btn-ghost"
              type="button"
              onClick={() => void refreshBoard({ refreshRooms: true })}
            >
              Refresh
            </button>
          )}
          {publicBoard ? (
            <button
              className="btn btn-ghost"
              type="button"
              onClick={() => void refreshBoard()}
            >
              Refresh
            </button>
          ) : (
            <button className="btn btn-ghost" type="button" onClick={onLogout}>
              Log out
            </button>
          )}
        </div>
      </div>

      <section className="panel">
        <p
          className={`status-line${status.kind === "sending" || status.kind === "playing" ? " live" : ""}${status.kind === "error" ? " error" : ""}`}
        >
          {(status.kind === "sending" || status.kind === "playing") && (
            <span className="status-dot" aria-hidden />
          )}
          {statusText}
        </p>

        {sonosLive && nowPlaying && (
          <div className="now-playing">
            {nowPlaying.albumArtUrl ? (
              <img
                className="now-playing-art"
                src={nowPlaying.albumArtUrl}
                alt=""
              />
            ) : (
              <div className="now-playing-art placeholder" aria-hidden />
            )}
            <div className="now-playing-body">
              <div className="now-playing-top">
                <span className="now-playing-source">{nowPlaying.source}</span>
                <span className={`now-playing-state ${nowPlaying.state}`}>
                  {nowPlaying.state}
                </span>
              </div>
              <p className="now-playing-title">
                {nowPlaying.title || "Nothing playing"}
              </p>
              <p className="now-playing-artist">
                {[nowPlaying.artist, nowPlaying.album]
                  .filter(Boolean)
                  .join(" · ") || nowPlaying.roomName}
              </p>
              <p className="now-playing-meta">
                {nowPlaying.roomName} · vol {nowPlaying.volume}
                {nowPlaying.durationSec
                  ? ` · ${formatClock(nowPlaying.positionSec)} / ${formatClock(nowPlaying.durationSec)}`
                  : ""}
              </p>
              <div className="transport">
                {trackLoaded && (
                  <button
                    type="button"
                    className="transport-btn"
                    disabled={transportBusy || ducking}
                    onClick={() => void onTransport("toggle")}
                    aria-label={playbackActive ? "Pause" : "Play"}
                    title={playbackActive ? "Pause" : "Play"}
                  >
                    {playbackActive ? "Pause" : "Play"}
                  </button>
                )}
                {trackLoaded && (
                  <button
                    type="button"
                    className="transport-btn"
                    disabled={transportBusy || ducking}
                    onClick={() => void onTransport("next")}
                    aria-label="Next track"
                    title="Next track"
                  >
                    Next
                  </button>
                )}
                <button
                  type="button"
                  className={`transport-btn singalong${ducking ? " active" : ""}`}
                  disabled={ducking}
                  onClick={() => void onSingalong()}
                  aria-label="Duck volume for 1 second"
                  title="Lower room volume briefly for a singalong, then restore"
                >
                  {ducking ? "Ducking…" : "Singalong 1s"}
                </button>
              </div>
              <label className="room-volume">
                <span>
                  Room vol {roomVolume}
                  {maxBlast < 100 ? ` / ${maxBlast}` : ""}
                </span>
                <input
                  type="range"
                  min={0}
                  max={maxBlast}
                  value={Math.min(roomVolume, maxBlast)}
                  disabled={ducking}
                  onChange={(e) => onRoomVolumeInput(Number(e.target.value))}
                />
              </label>
            </div>
          </div>
        )}

        {(canEditSounds(user) || isOwner(user)) && (
          <div className="main-tabs" role="tablist" aria-label="Main sections">
            {(
              [
                ["board", "Board"],
                ...(canEditSounds(user)
                  ? ([
                      ["tags", "Tags"],
                      ["upload", "Upload"],
                      [
                        "schedules",
                        `Schedules${schedules.length ? ` (${schedules.length})` : ""}`,
                      ],
                    ] as const)
                  : []),
                ...(isOwner(user) ? ([["users", "Users"]] as const) : []),
              ] as Array<[MainTab, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={mainTab === id}
                className={`main-tab${mainTab === id ? " active" : ""}`}
                onClick={() => setMainTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {mainTab === "board" && (
          <>
            {!userCanPlaySounds(user) ? (
              <div className="tab-panel board-locked">
                <div className="tag-editor-header">
                  <h2 className="tag-editor-title">
                    {user.soundboardEnabled
                      ? "Sounds disabled for your account"
                      : "Soundboard disabled"}
                  </h2>
                  <p className="tag-editor-hint">
                    {user.soundboardEnabled
                      ? "You can still use play, pause, next, and room volume."
                      : "Only play / pause / next and room volume are available."}{" "}
                    {isOwner(user)
                      ? "Change this under the Users tab."
                      : "Ask a full admin to re-enable it."}
                  </p>
                </div>
              </div>
            ) : (
              <>
            <div className="board-toolbar">
              <div className="board-tools">
                <label className="board-search">
                  Search
                  <input
                    type="search"
                    value={nameQuery}
                    onChange={(e) => setNameQuery(e.target.value)}
                    placeholder="Filter by name"
                    autoComplete="off"
                  />
                </label>
                <label className="board-sort">
                  Sort
                  <select
                    value={sortKey}
                    onChange={(e) => {
                      const next = e.target.value as SortKey;
                      setSortKey(next);
                      setSortDir(next === "added" ? "desc" : "asc");
                    }}
                  >
                    <option value="title">Title</option>
                    <option value="added">Last added</option>
                  </select>
                </label>
                <button
                  type="button"
                  className="btn btn-ghost board-sort-dir"
                  onClick={() =>
                    setSortDir((dir) => (dir === "asc" ? "desc" : "asc"))
                  }
                  aria-label={
                    sortKey === "title"
                      ? sortDir === "asc"
                        ? "Title, A to Z. Switch to Z to A."
                        : "Title, Z to A. Switch to A to Z."
                      : sortDir === "desc"
                        ? "Last added, newest first. Switch to oldest first."
                        : "Last added, oldest first. Switch to newest first."
                  }
                >
                  {sortKey === "title"
                    ? sortDir === "asc"
                      ? "A → Z"
                      : "Z → A"
                    : sortDir === "asc"
                      ? "Oldest first"
                      : "Newest first"}
                </button>
              </div>
              <div className="source-tabs" role="tablist" aria-label="Sound source">
                {(
                  [
                    ["all", "All", sourceCounts.all],
                    ["favorites", "Favorites", sourceCounts.favorites],
                    ["preset", "Presaved", sourceCounts.preset],
                    ["upload", "Uploaded", sourceCounts.upload],
                  ] as const
                ).map(([id, label, count]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={sourceTab === id}
                    className={`source-tab${sourceTab === id ? " active" : ""}`}
                    onClick={() => setSourceTab(id)}
                  >
                    {label}
                    <span className="source-tab-count">{count}</span>
                  </button>
                ))}
              </div>

              {(availableTags.length > 0 || untaggedCount > 0) && (
                <div className="tag-filters" aria-label="Filter by tag">
                  <button
                    type="button"
                    className={`tag-chip${activeTag == null ? " active" : ""}`}
                    onClick={() => setActiveTag(null)}
                  >
                    All tags
                  </button>
                  <button
                    type="button"
                    className={`tag-chip${activeTag === NO_TAGS_FILTER ? " active" : ""}`}
                    onClick={() =>
                      setActiveTag((prev) =>
                        prev === NO_TAGS_FILTER ? null : NO_TAGS_FILTER,
                      )
                    }
                    title={`${untaggedCount} sound${untaggedCount === 1 ? "" : "s"} without tags`}
                  >
                    No tags
                    <span className="source-tab-count">{untaggedCount}</span>
                  </button>
                  {availableTags.map((tag) => {
                    const chip = tagChipProps(tag, { active: activeTag === tag });
                    return (
                      <button
                        key={tag}
                        type="button"
                        className={chip.className}
                        style={chip.style}
                        onClick={() =>
                          setActiveTag((prev) => (prev === tag ? null : tag))
                        }
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {canEditSounds(user) && editingSound && (
              <div className="tag-editor">
                <div className="tag-editor-header">
                  <h2 className="tag-editor-title">Edit sound</h2>
                  <p className="tag-editor-hint">
                    Title, tags, per-clip volume cap, and trim (skip start/end).
                  </p>
                </div>

                <label className="tag-editor-field">
                  Title
                  <input
                    type="text"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    placeholder="Sound title"
                    maxLength={64}
                    autoFocus
                  />
                </label>

                <label className="tag-editor-field">
                  Volume cap · {draftVolume.toFixed(1)} / 10 (
                  {Math.round(draftVolume * 10)}%)
                  <input
                    type="range"
                    min={0}
                    max={10}
                    step={0.2}
                    value={draftVolume}
                    onChange={(e) => setDraftVolume(Number(e.target.value))}
                  />
                  <span className="tag-editor-slider-hint">
                    Caps how loud this clip plays vs blast volume (0 = silent, 10 =
                    full).
                  </span>
                </label>

                <div className="tag-editor-trim">
                  <label className="tag-editor-field">
                    Skip start · {draftTrimStart.toFixed(1)}s
                    <input
                      type="range"
                      min={0}
                      max={5}
                      step={0.1}
                      value={draftTrimStart}
                      onChange={(e) => setDraftTrimStart(Number(e.target.value))}
                    />
                  </label>
                  <label className="tag-editor-field">
                    Skip end · {draftTrimEnd.toFixed(1)}s
                    <input
                      type="range"
                      min={0}
                      max={5}
                      step={0.1}
                      value={draftTrimEnd}
                      onChange={(e) => setDraftTrimEnd(Number(e.target.value))}
                    />
                  </label>
                  <span className="tag-editor-slider-hint">
                    Trim works for MP3/WAV. Preview uses these too.
                  </span>
                </div>

                <div className="tag-editor-chips">
                  {draftTags.length === 0 ? (
                    <span className="tag-editor-empty">No tags yet</span>
                  ) : (
                    draftTags.map((tag) => {
                      const chip = tagChipProps(tag, {
                        active: true,
                        extra: "removable",
                      });
                      return (
                        <button
                          key={tag}
                          type="button"
                          className={chip.className}
                          style={chip.style}
                          onClick={() => removeDraftTag(tag)}
                          title={`Remove ${tag}`}
                        >
                          {tag} ×
                        </button>
                      );
                    })
                  )}
                </div>

                {suggestionTags.length > 0 && (
                  <div className="tag-editor-suggestions">
                    <span className="tag-editor-label">Existing tags</span>
                    <div className="tag-filters">
                      {suggestionTags.map((tag) => {
                        const chip = tagChipProps(tag);
                        return (
                          <button
                            key={tag}
                            type="button"
                            className={chip.className}
                            style={chip.style}
                            onClick={() => addDraftTag(tag)}
                          >
                            + {tag}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <form
                  className="tag-editor-add"
                  onSubmit={(e) => {
                    e.preventDefault();
                    addDraftTag(newTagInput);
                  }}
                >
                  <label className="tag-editor-field">
                    New tag
                    <input
                      type="text"
                      value={newTagInput}
                      onChange={(e) => setNewTagInput(e.target.value)}
                      placeholder="e.g. kermis, office, meme"
                    />
                  </label>
                  <button
                    className="btn"
                    type="submit"
                    disabled={!normalizeTagInput(newTagInput)}
                  >
                    Add tag
                  </button>
                </form>

                <div className="tag-editor-actions">
                  <button
                    type="button"
                    className="btn"
                    disabled={!draftName.trim()}
                    onClick={() => void saveEditTags(editingSound)}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={cancelEditTags}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            <div className="board">
              {visibleSounds.length === 0 && (
                <p className="board-empty">
                  {sourceTab === "favorites" &&
                  favoriteIds.length === 0 &&
                  !nameQuery.trim() &&
                  !activeTag
                    ? "No favorites yet. Star a sound to keep it here."
                    : `No sounds in this view${
                        activeTag === NO_TAGS_FILTER
                          ? " without tags"
                          : activeTag
                            ? ` for tag “${activeTag}”`
                            : ""
                      }${
                        nameQuery.trim() ? ` matching “${nameQuery.trim()}”` : ""
                      }.`}
                </p>
              )}
              {visibleSounds.map((sound) => {
                const tags = sound.tags ?? [];
                const favorited = favoriteSet.has(sound.id);
                const speakersMissing = !sonosLive;
                const live =
                  activeId === sound.id
                    ? status.kind === "sending"
                      ? "Sending…"
                      : "On air"
                    : previewId === sound.id
                      ? "Preview"
                      : "\u00a0";
                return (
                <div
                  key={sound.id}
                  data-pad-id={sound.id}
                  className={`pad${activeId === sound.id ? " playing" : ""}${previewId === sound.id ? " previewing" : ""}${padMenuId === sound.id ? " menu-open" : ""}`}
                >
                  {/* Keep menu-row spacer on public board so pad grid rows stay aligned */}
                  {publicBoard ? (
                    <div className="pad-menu-anchor">
                      <button
                        type="button"
                        className={`pad-fav-btn${favorited ? " on" : ""}`}
                        aria-pressed={favorited}
                        aria-label={
                          favorited
                            ? `Remove ${sound.name} from favorites`
                            : `Favorite ${sound.name}`
                        }
                        title={favorited ? "Unfavorite" : "Favorite"}
                        onClick={(e) => {
                          e.stopPropagation();
                          void onToggleFavorite(sound);
                        }}
                      >
                        {favorited ? "★" : "☆"}
                      </button>
                    </div>
                  ) : (
                    <div className="pad-menu-anchor">
                      <button
                        type="button"
                        className={`pad-fav-btn${favorited ? " on" : ""}`}
                        aria-pressed={favorited}
                        aria-label={
                          favorited
                            ? `Remove ${sound.name} from favorites`
                            : `Favorite ${sound.name}`
                        }
                        title={favorited ? "Unfavorite" : "Favorite"}
                        onClick={(e) => {
                          e.stopPropagation();
                          setPadMenuId(null);
                          void onToggleFavorite(sound);
                        }}
                      >
                        {favorited ? "★" : "☆"}
                      </button>
                      <button
                        type="button"
                        className="pad-menu-btn"
                        aria-label={`Actions for ${sound.name}`}
                        aria-expanded={padMenuId === sound.id}
                        aria-haspopup="menu"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPadMenuId((prev) =>
                            prev === sound.id ? null : sound.id,
                          );
                        }}
                      >
                        ···
                      </button>
                      {padMenuId === sound.id && (
                        <div className="pad-menu" role="menu">
                          <button
                            type="button"
                            role="menuitem"
                            className={
                              previewId === sound.id ? "active" : undefined
                            }
                            onClick={() => {
                              setPadMenuId(null);
                              onPreview(sound);
                            }}
                          >
                            {previewId === sound.id
                              ? "Playing…"
                              : sonosLive
                                ? "Preview in browser"
                                : "Play in browser"}
                          </button>
                          {canEditSounds(user) && (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setPadMenuId(null);
                                beginEditTags(sound);
                              }}
                            >
                              Edit
                            </button>
                          )}
                          {sound.source === "upload" && canEditSounds(user) && (
                            <button
                              type="button"
                              role="menuitem"
                              className="danger"
                              onClick={() => {
                                setPadMenuId(null);
                                void onDelete(sound);
                              }}
                            >
                              Delete
                            </button>
                          )}
                          <span className="pad-menu-meta">
                            {sound.source === "upload" ? "Uploaded" : "Presaved"}
                            {formatAdded(sound.createdAt)
                              ? ` · ${formatAdded(sound.createdAt)}`
                              : ""}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="pad-button-wrap">
                    <span
                      className="pad-button-bg"
                      style={{
                        background: padFace(tags),
                        ["--pad-glow" as string]: padGlow(tags),
                      }}
                      aria-hidden
                    />
                    <button
                      type="button"
                      className="pad-button-sprite"
                      onClick={() => {
                        setPadMenuId(null);
                        if (speakersMissing) onPreview(sound);
                        else onPlay(sound);
                      }}
                      aria-label={
                        speakersMissing
                          ? `Preview ${sound.name}`
                          : `Play ${sound.name}`
                      }
                      title={
                        speakersMissing
                          ? `${sound.name} · play in this browser`
                          : `${sound.name} · Sonos (Preview in ···)`
                      }
                    />
                    <span className="pad-button-shadow" aria-hidden />
                  </div>
                  <span
                    className="pad-name"
                    title={
                      formatAdded(sound.createdAt)
                        ? `Added ${formatAdded(sound.createdAt)}`
                        : undefined
                    }
                  >
                    {sound.name}
                  </span>
                  <span
                    className={`pad-live${activeId === sound.id || previewId === sound.id ? " show" : ""}`}
                    aria-hidden={
                      activeId !== sound.id && previewId !== sound.id
                    }
                  >
                    {live}
                  </span>
                  <div className="pad-tags">
                    {tags.length === 0 ? (
                      <span className="pad-tags-empty">No tags</span>
                    ) : (
                      tags.map((tag) => {
                        const chip = tagChipProps(tag, {
                          active: activeTag === tag,
                          extra: "mini",
                        });
                        return (
                          <button
                            key={tag}
                            type="button"
                            className={chip.className}
                            style={chip.style}
                            onClick={() =>
                              setActiveTag((prev) =>
                                prev === tag ? null : tag,
                              )
                            }
                          >
                            {tag}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
                );
              })}
            </div>
              </>
            )}
          </>
        )}

        {canEditSounds(user) && mainTab === "tags" && (
          <div className="tab-panel">
            <div className="tag-editor-header">
              <h2 className="tag-editor-title">Tags</h2>
              <p className="tag-editor-hint">
                Create tags without uploading. Assign them from the Board via
                Edit. Click a tag here to delete it from the catalog and from
                every sound.
              </p>
            </div>
            <form className="tag-catalog-form" onSubmit={onCreateCatalogTag}>
              <label className="tag-editor-field">
                New tag
                <input
                  type="text"
                  value={newCatalogTag}
                  onChange={(e) => setNewCatalogTag(e.target.value)}
                  placeholder="e.g. kermis, office, meme"
                  autoFocus
                />
              </label>
              <button
                className="btn"
                type="submit"
                disabled={catalogBusy || !normalizeTagInput(newCatalogTag)}
              >
                {catalogBusy ? "Adding…" : "Add tag"}
              </button>
            </form>
            {allTags.length === 0 ? (
              <p className="meta">No tags yet.</p>
            ) : (
              <div className="tag-filters catalog-list">
                {allTags.map((tag) => {
                  const chip = tagChipProps(tag, {
                    active: true,
                    extra: "removable",
                  });
                  return (
                    <button
                      key={tag}
                      type="button"
                      className={chip.className}
                      style={chip.style}
                      title={`Delete ${tag}`}
                      disabled={deletingTag === tag}
                      onClick={() => void onDeleteTag(tag)}
                    >
                      {deletingTag === tag ? "Deleting…" : `${tag} ×`}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {canEditSounds(user) && mainTab === "upload" && (
          <div className="tab-panel">
            <div className="tag-editor-header">
              <h2 className="tag-editor-title">Upload</h2>
              <p className="tag-editor-hint">
                Set the board name before upload · prefer mp3 · tags optional
                (comma-separated) · max 15 MB
              </p>
            </div>
            <div className="upload-row">
              <label className="upload-tags-field">
                Name
                <input
                  type="text"
                  value={uploadName}
                  maxLength={64}
                  onChange={(e) => {
                    uploadNameTouched.current = true;
                    setUploadName(e.target.value);
                  }}
                  placeholder="Shown on the board"
                />
              </label>
              <label className="upload-tags-field">
                Tags on upload
                <input
                  type="text"
                  value={uploadTags}
                  onChange={(e) => setUploadTags(e.target.value)}
                  placeholder="new-tag, kermis (comma-separated)"
                />
              </label>
              <label className="btn btn-ghost">
                {uploadFile ? "Change file" : "Choose file"}
                <input
                  ref={uploadInputRef}
                  type="file"
                  accept="audio/mpeg,audio/wav,audio/ogg,audio/mp4,.mp3,.wav,.ogg,.m4a"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) onChooseUpload(file);
                  }}
                />
              </label>
              <button
                className="btn"
                type="button"
                disabled={!uploadFile || uploadBusy}
                onClick={() => void onUpload()}
              >
                {uploadBusy ? "Uploading…" : "Upload sound"}
              </button>
              {uploadFile && (
                <p className="meta upload-file-name">{uploadFile.name}</p>
              )}
            </div>
          </div>
        )}

        {canEditSounds(user) && mainTab === "schedules" && (
          <div className="schedule-panel tab-panel">
            <div className="tag-editor-header">
              <h2 className="tag-editor-title">Schedules</h2>
              <p className="tag-editor-hint">
                Play a sound at a fixed time on selected weekdays (
                {scheduleTimezone}). Bridge must stay running.
              </p>
            </div>

            {schedules.length > 0 && (
              <ul className="schedule-list">
                {schedules.map((schedule) => {
                  const soundName =
                    sounds.find((s) => s.id === schedule.soundId)?.name ??
                    schedule.soundId;
                  const roomName = schedule.roomId
                    ? (rooms.find((r) => r.id === schedule.roomId)?.name ??
                      schedule.roomId)
                    : "All rooms";
                  return (
                    <li
                      key={schedule.id}
                      className={`schedule-row${schedule.enabled ? "" : " off"}${schedEditingId === schedule.id ? " editing" : ""}`}
                    >
                      <div className="schedule-row-main">
                        <strong>
                          {schedule.time} · {soundName}
                        </strong>
                        <span className="meta">
                          {schedule.label ? `${schedule.label} · ` : ""}
                          {formatScheduleDays(schedule.days)} · {roomName}
                          {schedule.volume != null
                            ? ` · vol ${schedule.volume}`
                            : ""}
                        </span>
                      </div>
                      <div className="schedule-row-actions">
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() => beginEditSchedule(schedule)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() => void onToggleSchedule(schedule)}
                        >
                          {schedule.enabled ? "Disable" : "Enable"}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost danger"
                          onClick={() => void onDeleteSchedule(schedule)}
                        >
                          Delete
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            <form className="schedule-form" onSubmit={onSaveSchedule}>
              {schedEditingId && (
                <p className="schedule-editing-banner">
                  Editing schedule — change fields below, then Save.
                </p>
              )}
              <label className="tag-editor-field">
                Sound
                <select
                  value={schedSoundId}
                  onChange={(e) => setSchedSoundId(e.target.value)}
                  required
                >
                  {sounds.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="tag-editor-field">
                Time
                <input
                  type="time"
                  value={schedTime}
                  onChange={(e) => setSchedTime(e.target.value)}
                  required
                />
              </label>
              <label className="tag-editor-field">
                Room
                <select
                  value={schedRoomId}
                  onChange={(e) => setSchedRoomId(e.target.value)}
                >
                  <option value="">All rooms</option>
                  {rooms.map((room) => (
                    <option key={room.id} value={room.id}>
                      {room.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="tag-editor-field">
                Volume (optional)
                <input
                  type="number"
                  min={1}
                  max={100}
                  placeholder="default"
                  value={schedVolume}
                  onChange={(e) => setSchedVolume(e.target.value)}
                />
              </label>
              <label className="tag-editor-field schedule-label-field">
                Label (optional)
                <input
                  type="text"
                  maxLength={64}
                  placeholder="e.g. Morning horn"
                  value={schedLabel}
                  onChange={(e) => setSchedLabel(e.target.value)}
                />
              </label>
              <div className="schedule-days">
                <span className="tag-editor-label">Days</span>
                <div className="tag-filters">
                  {WEEKDAYS.map(({ day, label }) => (
                    <button
                      key={day}
                      type="button"
                      className={`tag-chip${schedDays.includes(day) ? " active" : ""}`}
                      onClick={() => toggleSchedDay(day)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="tag-editor-actions">
                <button
                  className="btn"
                  type="submit"
                  disabled={
                    schedBusy || !schedSoundId || schedDays.length === 0
                  }
                >
                  {schedBusy
                    ? "Saving…"
                    : schedEditingId
                      ? "Save changes"
                      : "Add schedule"}
                </button>
                {schedEditingId ? (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={resetScheduleForm}
                  >
                    Cancel edit
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => setSchedDays([1, 2, 3, 4, 5])}
                  >
                    Weekdays
                  </button>
                )}
              </div>
            </form>
          </div>
        )}

        {isOwner(user) && mainTab === "users" && (
          <div className="tab-panel users-panel">
            <div className="tag-editor-header">
              <h2 className="tag-editor-title">Users & access</h2>
              <p className="tag-editor-hint">
                Create accounts, rename users, set roles, change any password
                (including your own), set max blast volume per person, turn
                sounds off for one account, and set an output ceiling everyone
                else has to stay under. Passwords are hashed on the server and
                never shown.
              </p>
            </div>

            <div className="users-lock-row">
              <div>
                <strong>Soundboard</strong>
                <p className="meta" style={{ margin: "0.25rem 0 0" }}>
                  {user.soundboardEnabled
                    ? "Pads and scheduled clips are active"
                    : "Locked — play/pause/next/volume only"}
                </p>
              </div>
              <button
                type="button"
                className="btn"
                disabled={usersBusy}
                onClick={() => void onToggleSoundboard()}
              >
                {user.soundboardEnabled ? "Disable soundboard" : "Enable soundboard"}
              </button>
            </div>

            <form className="users-lock-row" onSubmit={onSaveOutputCap}>
              <div>
                <strong>Output ceiling</strong>
                <p className="meta" style={{ margin: "0.25rem 0 0" }}>
                  {user.outputCap == null
                    ? "No extra limit. Each person still has their own max."
                    : `Other users cannot play, schedule, or raise the room above ${user.outputCap}. You are not limited by this.`}
                </p>
              </div>
              <label className="users-cap-field">
                Max for others
                <input
                  type="number"
                  min={0}
                  max={100}
                  placeholder="No ceiling"
                  value={outputCapDraft}
                  onChange={(e) => setOutputCapDraft(e.target.value)}
                />
              </label>
              <button className="btn" type="submit" disabled={usersBusy}>
                {usersBusy ? "Saving…" : "Save ceiling"}
              </button>
            </form>

            <ul className="user-edit-list">
              {managedUsers.map((u) => {
                const isEditing = editingUserId === u.id;
                const isSelf = u.username === user.username;
                return (
                  <li
                    key={u.id}
                    className={`user-edit-card${isEditing ? " is-editing" : ""}`}
                  >
                    <div className="user-edit-summary">
                      <div className="user-edit-summary-text">
                        <strong>
                          {u.username}
                          {isSelf ? " (you)" : ""}
                        </strong>
                        <span className="user-edit-chips">
                          <span className="user-chip">{roleLabel(u.role)}</span>
                          <span className="user-chip">
                            {u.maxVolume == null
                              ? "unlimited vol"
                              : `max ${u.maxVolume}`}
                          </span>
                          {u.soundsEnabled === false && (
                            <span className="user-chip off">sounds off</span>
                          )}
                        </span>
                      </div>
                      <div className="user-edit-summary-actions">
                        <button
                          type="button"
                          className="btn btn-ghost"
                          disabled={usersBusy}
                          onClick={() => void onToggleUserSounds(u)}
                        >
                          {u.soundsEnabled === false
                            ? "Enable sounds"
                            : "Disable sounds"}
                        </button>
                        {!isEditing && (
                          <button
                            type="button"
                            className="btn btn-ghost"
                            onClick={() => openUserEdit(u)}
                          >
                            Edit
                          </button>
                        )}
                      </div>
                    </div>

                    {isEditing && (
                      <div className="user-edit-form">
                        <label className="tag-editor-field">
                          Username
                          <input
                            type="text"
                            autoComplete="off"
                            spellCheck={false}
                            value={userNameDrafts[u.id] ?? u.username}
                            onChange={(e) =>
                              setUserNameDrafts((prev) => ({
                                ...prev,
                                [u.id]: e.target.value,
                              }))
                            }
                          />
                        </label>
                        <label className="tag-editor-field">
                          Role
                          <select
                            value={userRoleDrafts[u.id] ?? u.role}
                            aria-label={`Role for ${u.username}`}
                            onChange={(e) =>
                              setUserRoleDrafts((prev) => ({
                                ...prev,
                                [u.id]: e.target.value as Role,
                              }))
                            }
                          >
                            <option value="user">User</option>
                            <option value="editor">Sound admin</option>
                            <option value="owner">Full admin</option>
                          </select>
                        </label>
                        <label className="tag-editor-field">
                          Max blast volume
                          <input
                            type="number"
                            min={1}
                            max={100}
                            placeholder="Unlimited"
                            value={userVolDrafts[u.id] ?? ""}
                            onChange={(e) =>
                              setUserVolDrafts((prev) => ({
                                ...prev,
                                [u.id]: e.target.value,
                              }))
                            }
                          />
                        </label>
                        <label className="tag-editor-field user-edit-pass">
                          New password
                          <input
                            type="password"
                            autoComplete="new-password"
                            placeholder="Leave blank to keep"
                            value={userPassDrafts[u.id] ?? ""}
                            onChange={(e) =>
                              setUserPassDrafts((prev) => ({
                                ...prev,
                                [u.id]: e.target.value,
                              }))
                            }
                          />
                        </label>
                        <div className="user-edit-actions">
                          <button
                            type="button"
                            className="btn"
                            disabled={usersBusy}
                            onClick={() => void onSaveUserEdits(u)}
                          >
                            {usersBusy ? "Saving…" : "Save"}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost"
                            disabled={usersBusy}
                            onClick={() => closeUserEdit(u)}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost danger"
                            disabled={usersBusy || isSelf}
                            onClick={() => void onDeleteManagedUser(u)}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>

            <form className="schedule-form" onSubmit={onCreateUser}>
              <label className="tag-editor-field">
                Username
                <input
                  type="text"
                  value={newUserName}
                  onChange={(e) => setNewUserName(e.target.value)}
                  autoComplete="off"
                  required
                />
              </label>
              <label className="tag-editor-field">
                Password
                <input
                  type="password"
                  value={newUserPass}
                  onChange={(e) => setNewUserPass(e.target.value)}
                  autoComplete="new-password"
                  required
                  minLength={4}
                />
              </label>
              <label className="tag-editor-field">
                Role
                <select
                  value={newUserRole}
                  onChange={(e) => setNewUserRole(e.target.value as Role)}
                >
                  <option value="user">User — play / transport</option>
                  <option value="editor">Sound admin — sounds & schedules</option>
                  <option value="owner">Full admin — everything</option>
                </select>
              </label>
              <label className="tag-editor-field">
                Max blast volume
                <input
                  type="text"
                  value={newUserMaxVol}
                  onChange={(e) => setNewUserMaxVol(e.target.value)}
                  placeholder="40 or empty for unlimited"
                />
              </label>
              <div className="tag-editor-actions">
                <button
                  className="btn"
                  type="submit"
                  disabled={usersBusy || !newUserName.trim() || newUserPass.length < 4}
                >
                  {usersBusy ? "Saving…" : "Create user"}
                </button>
              </div>
            </form>
          </div>
        )}
      </section>

      <footer className="site-footer">
        <span>Hackathon · Sonos overlay</span>
        <a href="https://www.hypersolid.com/" target="_blank" rel="noreferrer">
          hypersolid.com
        </a>
      </footer>

      {toast && <div className={`toast ${toast.kind}`}>{toast.message}</div>}
    </div>
  );
}
