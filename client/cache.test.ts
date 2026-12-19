import { test } from "node:test";
import assert from "node:assert/strict";
import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import {
  CACHE_KEY,
  EMPTY_HOST,
  buildCache,
  cacheView,
  parseCache,
  readLocalCache,
  resolveHydration,
  sameCachePayload,
  toCachedRow,
  writeLocalCache,
} from "./cache.ts";
import { hostLayoutSettings, sidebarCacheSettings, type HostLayout, type SidebarCache } from "../shared/settings.ts";

const HOST = "host-1";
const workspace = (id: string, extra: Partial<PluginWorkspaceSnapshot> = {}) =>
  ({
    ref: { kind: "workspace", key: `${HOST}:${id}`, hostId: HOST, id },
    title: null,
    name: `ws ${id}`,
    indicator: "done",
    status: "done",
    statusEnteredAt: null,
    lastPromptAt: "2026-12-09T10:00:00.000Z",
    createdAt: "2026-12-01T10:00:00.000Z",
    metadata: {},
    ...extra,
  }) as PluginWorkspaceSnapshot;
const project = (id: string, displayName: string) => ({
  ref: { kind: "project" as const, key: `${HOST}:p:${id}`, hostId: HOST, id },
  displayName,
});
const refs = (...ids: string[]) => ids.map((id) => ({ key: `${HOST}:${id}` }));

function sample(icons: Record<string, { data: string; mimeType: string } | null> = {}) {
  const app = project("app", "app");
  const web = project("web", "web");
  const hostLayout: HostLayout = {
    groupsByProject: { [app.ref.key]: [{ id: "g1", name: "Bugs" }] },
    rowOrderByBucket: { "group:g1": [`${HOST}:b`, `${HOST}:a`] },
    projectOrder: [web.ref.key, app.ref.key],
    projectAliases: { "laptop:app": app.ref.key },
    workspaceParents: {},
  };
  const ws = [
    workspace("pin", { title: "Pinned one", pinnedAt: "2026-12-09T00:00:00.000Z" }),
    workspace("night", { status: "running", indicator: "running" }),
    workspace("a", { title: "Fix login" }),
    workspace("b", { indicator: "needs_input" }),
    workspace("c", { lastPromptAt: null, createdAt: null }),
  ];
  const agents: Record<string, number> = { [`${HOST}:night`]: 2 };
  const rows = new Map(ws.map((w) => [w.ref.key, toCachedRow(w, agents[w.ref.key] ?? 0)]));
  const lists = new Map([
    ["pinned", refs("pin")],
    ["overnight", refs("night")],
    ["group:g1", refs("b", "a")],
    [`loose:${app.ref.key}`, refs("c")],
    [`loose:${web.ref.key}`, refs("missing")],
  ]);
  return buildCache({ savedAt: 1, hostLayout, lists, rows, projects: [app, web], icons });
}

test("builds pinned, overnight, grouped and ungrouped rows in sidebar order", () => {
  const cache = sample();
  assert.deepEqual(cache.pinned.map((r) => r.title), ["Pinned one"]);
  assert.deepEqual(cache.overnight, [
    {
      key: `${HOST}:night`,
      hostId: HOST,
      id: "night",
      title: "ws night",
      timeMs: Date.parse("2026-12-09T10:00:00.000Z"),
      indicator: "running",
      overnightText: "2 active",
      overnightActive: true,
    },
  ]);
  const [app, web] = cache.projects;
  assert.equal(app?.displayName, "app");
  assert.deepEqual(app?.groups.map((g) => [g.name, g.rows.map((r) => r.title)]), [["Bugs", ["ws b", "Fix login"]]]);
  assert.equal(app?.groups[0]?.rows[0]?.indicator, "needs_input");
  assert.deepEqual(app?.loose.map((r) => [r.title, r.timeMs]), [["ws c", 0]]);
  // Rows without a live snapshot are dropped rather than invented.
  assert.deepEqual(web?.loose, []);
  // The cache always passes its own schema, so the device store accepts it.
  assert.ok(sidebarCacheSettings.schema.safeParse({ cache }).success);
});

test("overnight rows keep done times; other buckets drop overnight fields", () => {
  const done = workspace("d", {
    metadata: { overnightStatus: "done", overnightFinishedAt: "2026-12-09T15:04:00" },
  });
  assert.equal(toCachedRow(done, 0).overnightText, "done · 3:04p");
  assert.equal(toCachedRow(workspace("e"), 0).overnightText, undefined);
  const cache = buildCache({
    savedAt: 1,
    hostLayout: EMPTY_HOST,
    lists: new Map([["pinned", refs("d")]]),
    rows: new Map([[done.ref.key, toCachedRow(done, 0)]]),
    projects: [],
    icons: {},
  });
  assert.equal("overnightText" in (cache.pinned[0] ?? {}), false);
});

test("keeps small icons, drops oversized and missing ones, caps the count", () => {
  const app = project("app", "app").ref.key;
  const web = project("web", "web").ref.key;
  const cache = sample({
    [app]: { data: "a".repeat(24_000), mimeType: "image/png" },
    [web]: { data: "a".repeat(24_001), mimeType: "image/png" },
  });
  assert.deepEqual(Object.keys(cache.icons), [app]);
  assert.deepEqual(Object.keys(sample({ [app]: null }).icons), []);

  const many = Array.from({ length: 40 }, (_, i) => project(`p${i}`, `p${i}`));
  const capped = buildCache({
    savedAt: 1,
    hostLayout: EMPTY_HOST,
    lists: new Map(),
    rows: new Map(),
    projects: many,
    icons: Object.fromEntries(many.map((p) => [p.ref.key, { data: "x", mimeType: "image/png" }])),
  });
  assert.equal(Object.keys(capped.icons).length, 16);
});

test("cacheView rebuilds refs, buckets and groups for rendering", () => {
  const view = cacheView(sample());
  assert.deepEqual(view.lists.get("pinned"), [{ kind: "workspace", key: `${HOST}:pin`, hostId: HOST, id: "pin" }]);
  assert.deepEqual(view.lists.get("group:g1")?.map((r) => r.id), ["b", "a"]);
  assert.deepEqual(view.projects[0], { kind: "project", key: `${HOST}:p:app`, hostId: HOST, id: "app" });
  assert.equal(view.names.get(`${HOST}:p:web`), "web");
  assert.equal(view.rows.get(`${HOST}:night`)?.overnightText, "2 active");
  assert.deepEqual(view.groupsByProject[`${HOST}:p:app`], [{ id: "g1", name: "Bugs" }]);
});

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

test("localStorage round-trips without icons and rejects corrupt or malformed entries with null", () => {
  const storage = memoryStorage();
  const cache = sample({ [project("app", "app").ref.key]: { data: "x", mimeType: "image/png" } });
  assert.equal(Object.keys(cache.icons).length, 1);
  writeLocalCache(cache, storage);
  // Icons stay in the device document only, so the mirror holds everything else.
  assert.deepEqual(readLocalCache(storage), { ...cache, icons: {} });
  writeLocalCache(null, storage);
  assert.equal(storage.data.has(CACHE_KEY), false);

  for (const raw of ["{not json", "null", "42", '{"savedAt":"yesterday"}', JSON.stringify({ ...cache, pinned: [{ key: 1 }] })])
    assert.equal(readLocalCache(memoryStorage({ [CACHE_KEY]: raw })), null, raw);
  assert.equal(readLocalCache(null), null);

  const throwing = {
    getItem: () => {
      throw new Error("SecurityError");
    },
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
    removeItem: () => {},
  };
  assert.equal(readLocalCache(throwing), null);
  assert.doesNotThrow(() => writeLocalCache(cache, throwing));
});

test("sameCachePayload ignores savedAt only", () => {
  const a = sample();
  assert.ok(sameCachePayload(a, { ...a, savedAt: 999 }));
  assert.ok(sameCachePayload(null, null));
  assert.equal(sameCachePayload(a, null), false);
  assert.equal(sameCachePayload(a, { ...a, pinned: [] }), false);
});

test("combined projects survive the cache; caches saved before combining load with none", () => {
  const cache = sample();
  assert.deepEqual(cache.hostLayout.projectAliases, { "laptop:app": `${HOST}:p:app` });
  assert.deepEqual(parseCache(JSON.parse(JSON.stringify(cache)))?.hostLayout.projectAliases, { "laptop:app": `${HOST}:p:app` });
  const { projectAliases: _aliases, ...oldLayout } = cache.hostLayout;
  const old = parseCache({ ...cache, hostLayout: oldLayout });
  assert.deepEqual(old?.hostLayout.projectAliases, {});
  // An old cache and a fresh one with no aliases hold the same content, so loading never rewrites.
  assert.equal(sameCachePayload(old, { ...cache, hostLayout: { ...cache.hostLayout, projectAliases: {} } }), true);
});

test("child rows follow their parent in the cache and come back as child lists", () => {
  const night = workspace("night", { status: "running", indicator: "running" });
  const audit = workspace("audit", { title: "Holiday lab audit" });
  const fix = workspace("fix", { title: "Fix" });
  const app = project("app", "app");
  const rows = new Map([night, audit, fix].map((w) => [w.ref.key, toCachedRow(w, 0)]));
  const hostLayout: HostLayout = { ...EMPTY_HOST, workspaceParents: { [`${HOST}:fix`]: `${HOST}:c` } };
  const cache = buildCache({
    savedAt: 1,
    hostLayout,
    lists: new Map([
      ["overnight", refs("night")],
      [`child:${HOST}:night`, refs("audit")],
      [`loose:${app.ref.key}`, refs("c")],
      [`child:${HOST}:c`, refs("fix")],
    ]),
    rows: new Map([...rows, [`${HOST}:c`, toCachedRow(workspace("c"), 0)]]),
    projects: [app],
    icons: {},
  });
  assert.deepEqual(cache.overnight.map((r) => [r.id, r.parentKey]), [["night", undefined], ["audit", `${HOST}:night`]]);
  assert.deepEqual(cache.projects[0]?.loose.map((r) => [r.id, r.parentKey]), [["c", undefined], ["fix", `${HOST}:c`]]);

  const parsed = parseCache(JSON.parse(JSON.stringify(cache)));
  assert.deepEqual(parsed?.hostLayout.workspaceParents, { [`${HOST}:fix`]: `${HOST}:c` });
  const view = cacheView(parsed!);
  // Children never paint at top level: only under their parent.
  assert.deepEqual(view.lists.get("overnight")?.map((r) => r.id), ["night"]);
  assert.deepEqual(view.lists.get(`child:${HOST}:night`)?.map((r) => r.id), ["audit"]);
  assert.deepEqual(view.lists.get(`loose:${app.ref.key}`)?.map((r) => r.id), ["c"]);
  assert.deepEqual(view.lists.get(`child:${HOST}:c`)?.map((r) => r.id), ["fix"]);
  assert.equal(view.rows.get(`${HOST}:audit`)?.title, "Holiday lab audit");
});

test("caches and host layouts saved before nesting load with no children", () => {
  const cache = sample();
  const { workspaceParents: _parents, ...oldLayout } = cache.hostLayout;
  const old = parseCache({ ...cache, hostLayout: oldLayout });
  assert.deepEqual(old?.hostLayout.workspaceParents, {});
  assert.equal(sameCachePayload(old, cache), true);
  assert.equal([...cacheView(old!).lists.keys()].some((key) => key.startsWith("child:")), false);
  assert.deepEqual(hostLayoutSettings.schema.parse({ projectOrder: ["a"] }).workspaceParents, {});
});

test("hydration: cold start, live before host settings, live ready, confirmed empty", () => {
  const cache: SidebarCache = sample();
  const live: HostLayout = { groupsByProject: {}, rowOrderByBucket: { pinned: ["x"] }, projectOrder: [], projectAliases: {}, workspaceParents: {} };
  const base = {
    liveEmpty: true,
    hasProjects: false,
    hadLiveData: false,
    settledEmpty: false,
    hasOnlineHost: true,
    cache,
    hostValues: null,
    hostStatus: "loading" as const,
  };

  // Cold start: nothing live yet, so the cache stands in and nothing is written.
  assert.deepEqual(resolveHydration(base), { confirmedEmpty: false, usingCache: true, layout: cache.hostLayout, canWrite: false });
  // No cache yet: nothing to show, still nothing written.
  assert.equal(resolveHydration({ ...base, cache: null }).usingCache, false);
  assert.equal(resolveHydration({ ...base, cache: null }).layout, EMPTY_HOST);

  // Live rows before host settings: live data, cached layout, no write yet.
  const early = resolveHydration({ ...base, liveEmpty: false, hasProjects: true, hadLiveData: true });
  assert.deepEqual(early, { confirmedEmpty: false, usingCache: false, layout: cache.hostLayout, canWrite: false });
  // Host settings failed: still cache what is live.
  assert.equal(resolveHydration({ ...base, liveEmpty: false, hasProjects: true, hostStatus: "error" }).canWrite, true);

  // Live and ready: the host layout wins and the cache may be refreshed.
  const ready = resolveHydration({
    ...base,
    liveEmpty: false,
    hasProjects: true,
    hadLiveData: true,
    hostValues: live,
    hostStatus: "ready",
  });
  assert.deepEqual(ready, { confirmedEmpty: false, usingCache: false, layout: live, canWrite: true });

  // Last workspace archived while connected: empty for real, cache cleared.
  const archived = resolveHydration({ ...base, hadLiveData: true, hostValues: live, hostStatus: "ready" });
  assert.deepEqual(archived, { confirmedEmpty: true, usingCache: false, layout: live, canWrite: true });
  // New host with nothing on it: host settings ready but nothing live after the wait.
  const fresh = resolveHydration({ ...base, settledEmpty: true, hostValues: EMPTY_HOST, hostStatus: "ready" });
  assert.equal(fresh.confirmedEmpty, true);
  assert.equal(fresh.usingCache, false);
  // Ready but not settled yet: keep showing the cache.
  assert.equal(resolveHydration({ ...base, hostValues: EMPTY_HOST, hostStatus: "ready" }).usingCache, true);
});

test("hydration: projects before workspaces keep the cache; rows before projects are never saved", () => {
  const cache: SidebarCache = sample();
  const ready = {
    hadLiveData: false,
    settledEmpty: false,
    hasOnlineHost: true,
    cache,
    hostValues: EMPTY_HOST,
    hostStatus: "ready" as const,
  };
  // Projects arrived, workspaces not yet: still the cache, no empty project headers.
  const projectsFirst = resolveHydration({ ...ready, liveEmpty: true, hasProjects: true });
  assert.equal(projectsFirst.usingCache, true);
  assert.equal(projectsFirst.canWrite, false);
  // Workspaces arrived, projects not yet: live rows, but this half-hydrated state is not saved.
  const rowsFirst = resolveHydration({ ...ready, liveEmpty: false, hasProjects: false });
  assert.equal(rowsFirst.usingCache, false);
  assert.equal(rowsFirst.canWrite, false);
});

test("hydration: a disconnect or laptop sleep never clears the cache", () => {
  const cache: SidebarCache = sample();
  const emptied = {
    liveEmpty: true,
    hasProjects: false,
    hadLiveData: true,
    settledEmpty: true,
    cache,
    hostValues: EMPTY_HOST,
    hostStatus: "ready" as const,
  };
  // Offline: live data vanished, but the cache keeps showing and is never written.
  const offline = resolveHydration({ ...emptied, hasOnlineHost: false });
  assert.equal(offline.confirmedEmpty, false);
  assert.equal(offline.usingCache, true);
  assert.equal(offline.canWrite, false);
  // Offline with live data still on screen: nothing is written either.
  assert.equal(resolveHydration({ ...emptied, liveEmpty: false, hasProjects: true, hasOnlineHost: false }).canWrite, false);
  // Online: the same empty state is real, so the cache is cleared.
  const online = resolveHydration({ ...emptied, hasOnlineHost: true });
  assert.equal(online.confirmedEmpty, true);
  assert.equal(online.usingCache, false);
  assert.equal(online.canWrite, true);
});
