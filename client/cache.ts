// Pure helpers for the cold-start cache and row labels; no React, so `node --test` can load them.
import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import type { ProjectRef, WorkspaceRef } from "@getpaseo/plugin/client";
import {
  sidebarCacheSchema,
  type CachedProject,
  type CachedRow,
  type HostLayout,
  type SidebarCache,
} from "../shared/settings.ts";

export const CACHE_KEY = "workstream-sidebar:cache:v1";
const MAX_ICON_CHARS = 24_000;
const MAX_ICONS = 16;
const MAX_ROWS = 100;
export const EMPTY_HOST: HostLayout = { groupsByProject: {}, rowOrderByBucket: {}, projectOrder: [], projectAliases: {}, workspaceParents: {} };

export type Icon = { data: string; mimeType: string };
type RowSource = Pick<
  PluginWorkspaceSnapshot,
  "ref" | "title" | "name" | "indicator" | "status" | "statusEnteredAt" | "lastPromptAt" | "createdAt" | "metadata"
>;

/** Relative time ("5m", "3h", "Dec 4") from an ISO string or epoch ms; empty when unknown. */
export function ago(at: string | number | null, now: number): string {
  const t = typeof at === "number" ? at : at ? Date.parse(at) : NaN;
  if (!Number.isFinite(t) || t <= 0) return "";
  const minutes = Math.max(0, Math.floor((now - t) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function clock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const minutes = String(d.getMinutes()).padStart(2, "0");
  return ` · ${d.getHours() % 12 || 12}:${minutes}${d.getHours() < 12 ? "a" : "p"}`;
}

/**
 * Overnight right-column text: live state ("2 active", "running") in blue, "done · 3:04p", or
 * `text: null` for the plain relative time. A stale overnightStatus "running" after a crash must
 * not keep the live badge, so only agents and the daemon status count as live.
 */
export function overnightStatus(w: RowSource, agents: number): { text: string | null; live: boolean } {
  if (agents > 0 || w.status === "running") return { text: agents > 0 ? `${agents} active` : "running", live: true };
  if (w.metadata.overnightStatus !== "done") return { text: null, live: false };
  const finished = w.metadata.overnightFinishedAt;
  const at = (typeof finished === "string" ? finished : null) ?? w.statusEnteredAt ?? w.lastPromptAt;
  return { text: `done${at ? clock(at) : ""}`, live: false };
}

/** The compact row the cache keeps. Overnight fields are left out when there is nothing to show. */
export function toCachedRow(w: RowSource, agents: number): CachedRow {
  const time = Date.parse(w.lastPromptAt ?? w.createdAt ?? "");
  const night = overnightStatus(w, agents);
  return {
    key: w.ref.key,
    hostId: w.ref.hostId,
    id: w.ref.id,
    title: w.title ?? w.name,
    timeMs: Number.isNaN(time) ? 0 : time,
    indicator: w.indicator,
    ...(night.text === null ? {} : { overnightText: night.text }),
    ...(night.live ? { overnightActive: true } : {}),
  };
}

export const workspaceRef = (row: CachedRow): WorkspaceRef => ({ kind: "workspace", key: row.key, hostId: row.hostId, id: row.id });
const projectRef = (p: CachedProject): ProjectRef => ({ kind: "project", key: p.key, hostId: p.hostId, id: p.id });
/** The row without its Overnight status, for buckets and child rows that show the plain time. */
export const plain = ({ overnightText: _text, overnightActive: _active, ...row }: CachedRow): CachedRow => row;

/**
 * Snapshot of what the sidebar shows now. `lists` holds the ordered refs per bucket ("pinned",
 * "overnight", "group:<id>", "loose:<projectKey>") and each parent's children ("child:<key>"),
 * which follow their parent with `parentKey` set; `rows` the compact rows by workspace key;
 * `projects` the shown projects in order. Lists, icons and icon sizes are capped.
 */
export function buildCache(input: {
  savedAt: number;
  hostLayout: HostLayout;
  lists: ReadonlyMap<string, readonly { key: string }[]>;
  rows: ReadonlyMap<string, CachedRow>;
  projects: readonly { ref: ProjectRef; displayName: string }[];
  icons: Readonly<Record<string, Icon | null | undefined>>;
}): SidebarCache {
  const rowOf = (key: string) => [input.rows.get(key)].filter((row) => row !== undefined);
  const rowsOf = (bucket: string) =>
    (input.lists.get(bucket) ?? [])
      .flatMap((item) =>
        rowOf(item.key).flatMap((row) => [
          row,
          ...(input.lists.get(`child:${item.key}`) ?? []).flatMap((child) => rowOf(child.key).map((c) => ({ ...c, parentKey: item.key }))),
        ]),
      )
      .slice(0, MAX_ROWS);
  const icons: Record<string, Icon> = {};
  for (const { ref } of input.projects) {
    const icon = input.icons[ref.key];
    if (Object.keys(icons).length >= MAX_ICONS) break;
    if (icon && icon.data.length <= MAX_ICON_CHARS) icons[ref.key] = { data: icon.data, mimeType: icon.mimeType };
  }
  return {
    savedAt: input.savedAt,
    hostLayout: {
      groupsByProject: input.hostLayout.groupsByProject,
      rowOrderByBucket: input.hostLayout.rowOrderByBucket,
      projectOrder: input.hostLayout.projectOrder ?? [],
      projectAliases: input.hostLayout.projectAliases ?? {},
      workspaceParents: input.hostLayout.workspaceParents ?? {},
    },
    pinned: rowsOf("pinned").map(plain),
    overnight: rowsOf("overnight"),
    projects: input.projects.map(({ ref, displayName }) => ({
      key: ref.key,
      hostId: ref.hostId,
      id: ref.id,
      displayName,
      groups: (input.hostLayout.groupsByProject[ref.key] ?? []).map((group) => ({
        id: group.id,
        name: group.name,
        rows: rowsOf(`group:${group.id}`).map(plain),
      })),
      loose: rowsOf(`loose:${ref.key}`).map(plain),
    })),
    icons,
  };
}

/** What the sidebar renders from a cache: the same buckets, refs and layout the live data gives. */
export function cacheView(cache: SidebarCache) {
  const lists = new Map<string, WorkspaceRef[]>();
  const rows = new Map<string, CachedRow>();
  const add = (bucket: string, items: CachedRow[]) => {
    lists.set(bucket, []);
    for (const row of items) {
      const list = row.parentKey === undefined ? bucket : `child:${row.parentKey}`;
      lists.set(list, [...(lists.get(list) ?? []), workspaceRef(row)]);
      if (!rows.has(row.key)) rows.set(row.key, row);
    }
  };
  add("pinned", cache.pinned);
  add("overnight", cache.overnight);
  const groupsByProject: HostLayout["groupsByProject"] = {};
  for (const p of cache.projects) {
    groupsByProject[p.key] = p.groups.map(({ id, name }) => ({ id, name }));
    for (const group of p.groups) add(`group:${group.id}`, group.rows);
    add(`loose:${p.key}`, p.loose);
  }
  return {
    lists,
    rows,
    groupsByProject,
    projects: cache.projects.map(projectRef),
    names: new Map(cache.projects.map((p) => [p.key, p.displayName])),
  };
}

/** Schema-checked cache, or null for anything malformed. Never throws. */
export function parseCache(raw: unknown): SidebarCache | null {
  const result = sidebarCacheSchema.safeParse(raw);
  return result.success ? result.data : null;
}

interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
/** Web and desktop only; iOS and Android have no localStorage. Reading it can throw in private mode. */
export function localStore(): KeyValueStorage | null {
  try {
    return (globalThis as { localStorage?: KeyValueStorage }).localStorage ?? null;
  } catch {
    return null;
  }
}

export function readLocalCache(storage = localStore()): SidebarCache | null {
  try {
    const raw = storage?.getItem(CACHE_KEY);
    return raw ? parseCache(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** The localStorage mirror leaves icons out; they live only in the device settings document. */
export const withoutIcons = (cache: SidebarCache | null): SidebarCache | null => cache && { ...cache, icons: {} };

/** Best effort: quota and private-mode errors are ignored. Null removes the entry. Icons are left out. */
export function writeLocalCache(cache: SidebarCache | null, storage = localStore()): void {
  try {
    if (cache) storage?.setItem(CACHE_KEY, JSON.stringify(withoutIcons(cache)));
    else storage?.removeItem(CACHE_KEY);
  } catch {
    // The device store still holds the cache.
  }
}

const payload = (cache: SidebarCache | null) => (cache ? JSON.stringify({ ...cache, savedAt: 0 }) : null);
/** Same content, whenever it was saved. */
export const sameCachePayload = (a: SidebarCache | null, b: SidebarCache | null) => payload(a) === payload(b);
export const newerCache = (a: SidebarCache | null, b: SidebarCache | null) =>
  a && b ? (b.savedAt > a.savedAt ? b : a) : (a ?? b);

/**
 * Which layout to draw and whether the cache stands in for live data.
 * - `liveEmpty`: no live workspaces yet (projects can arrive first).
 * - `hasProjects`: live projects arrived; rows without their projects are half-hydrated.
 * - `hadLiveData`: live data showed up earlier this session, so empty now means really empty.
 * - `settledEmpty`: host settings have been ready for a while and still nothing live arrived.
 * - `hasOnlineHost`: some host is online. Offline (disconnect, laptop sleep), empty is never
 *   trusted: the cache keeps showing and is never written.
 * The cache may be rewritten only once host settings stopped loading, so a half-loaded layout
 * never replaces a good one; a confirmed-empty sidebar clears it.
 */
export function resolveHydration(input: {
  liveEmpty: boolean;
  hasProjects: boolean;
  hadLiveData: boolean;
  settledEmpty: boolean;
  hasOnlineHost: boolean;
  cache: SidebarCache | null;
  hostValues: HostLayout | null;
  hostStatus: "loading" | "ready" | "error" | "invalid";
}) {
  const confirmedEmpty = input.hasOnlineHost && input.liveEmpty && (input.hadLiveData || input.settledEmpty);
  const usingCache = input.liveEmpty && !confirmedEmpty && input.cache !== null;
  return {
    confirmedEmpty,
    usingCache,
    layout: input.hostValues ?? input.cache?.hostLayout ?? EMPTY_HOST,
    canWrite:
      input.hasOnlineHost && input.hostStatus !== "loading" && (input.liveEmpty ? confirmedEmpty : input.hasProjects),
  };
}
