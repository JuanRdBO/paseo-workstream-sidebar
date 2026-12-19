import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Animated, AppState, Image, Platform, Pressable, Text, View } from "react-native";
// Namespace import: TurboModuleRegistry is missing on web, where a named import could fail to link.
import * as ReactNative from "react-native";
import { useQuery } from "@tanstack/react-query";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import {
  useAgents,
  usePaseo,
  useProject,
  useProjects,
  useRpc,
  useHosts,
  useSettings,
  useWorkspaces,
  type PluginHostSummary,
  type PluginSidebarViewProps,
  type ProjectRef,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import type { PluginProjectSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { projectIconRpc, workspaceGitRpc } from "../shared/rpc";
import { deviceLayoutSettings, hostLayoutSettings, sidebarCacheSettings, type CachedRow, type Layout } from "../shared/settings";
import {
  buildCache,
  cacheView,
  localStore,
  newerCache,
  plain,
  readLocalCache,
  resolveHydration,
  sameCachePayload,
  toCachedRow,
  withoutIcons,
  writeLocalCache,
  type Icon as CachedIcon,
} from "./cache";
import {
  Section,
  Chevron,
  Collapsible,
  Confirm,
  ConfirmArchive,
  Ctx,
  InlineInput,
  Menu,
  makeStyles,
  useCtx,
  useHover,
  type ArchiveRisk,
  type Drag,
  type Editing,
  type MenuItem,
  type MenuState,
  type Over,
  type SidebarCtx,
} from "./parts";
import { useWeb } from "./web";
import { archiveWorkspace, confirmArchive } from "./archive";
import { canDropRow, insertAt, moveProject, rowDropEffect, sortByOrder } from "./order";
import { mergedSourcesOf, mergeProjectInto, pruneRemovedProject, resolveProjectKey, unmergeProject } from "./merge";
import { removeProjectMessage, removeProjectOnHost, type RemoveImpact } from "./remove";
import { LINK_FIELDS, nestWorkspaceUnder, resolveWorkspaceParents, unnestWorkspace } from "./children";
import {
  getHostRuntimeStore,
  isDark,
  parseRegistry,
  readRuntimeMachineKinds,
  remoteHostBadges,
  REGISTRY_KEY,
  type RegistryHost,
} from "./host-badge";

// Buckets: "pinned", "overnight", "group:<id>", "loose:<projectKey>" (ungrouped).
const SETTLE_MS = 2500;
const SAVE_DELAY_MS = 1500;
const isEmpty = (record: object | undefined) => !record || Object.keys(record).length === 0;
const SCHEDULE_LABEL = "paseo.schedule-id";
const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item, i) => item === b[i]);

/**
 * Optimistic settings: edits stack on `pending`; one save runs at a time against the latest
 * revision. `update` changes return their input unchanged to skip a save.
 */
function useStored<T extends object>(settings: {
  status: string;
  values?: T;
  revision?: string;
  save(values: T, revision: string): Promise<boolean>;
}) {
  const stored = settings.status === "ready" ? (settings.values ?? null) : null;
  const revision = settings.status === "ready" ? (settings.revision ?? null) : null;
  const [pending, setPending] = useState<T | null>(null);
  const saving = useRef(false);
  useEffect(() => {
    if (!pending || saving.current || revision === null) return;
    saving.current = true;
    void settings.save(pending, revision).then((ok) => {
      saving.current = false;
      setPending((current) => (ok && current && current !== pending ? { ...current } : null));
    });
  }, [pending, revision]);
  const update = (change: (values: T) => T) => {
    if (stored)
      setPending((current) => {
        const base = current ?? stored;
        const next = change(base);
        return next === base ? current : next;
      });
  };
  return { stored, values: pending ?? stored, update };
}
const visible = (w: PluginWorkspaceSnapshot) => !w.archivingAt && !w.background;
const recency = (w: PluginWorkspaceSnapshot) => Date.parse(w.lastPromptAt ?? w.createdAt ?? "") || 0;

/** Rows not yet placed by hand come first (newest first), then the saved order. */
function ordered(items: readonly WorkspaceRef[], order: readonly string[] = []) {
  const pos = new Map(order.map((key, i) => [key, i]));
  return [
    ...items.filter((item) => !pos.has(item.key)),
    ...items
      .filter((item) => pos.has(item.key))
      .sort((a, b) => (pos.get(a.key) ?? 0) - (pos.get(b.key) ?? 0)),
  ];
}

// The plugin typechecks without the DOM library. Declare only what the host badges use.
interface Listeners {
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}
const dom = globalThis as Listeners & {
  document?: Listeners & { hidden?: boolean };
  // Paseo Desktop's IPC bridge; absent on web and mobile.
  paseoDesktop?: { invoke?(command: string): Promise<{ serverId?: unknown } | null | undefined> };
};

type Pairs = readonly (readonly [string, string | null])[];
interface AsyncStorageModule {
  multiGet?(keys: string[], callback?: (errors: unknown, pairs?: Pairs | null) => void): unknown;
}
/**
 * Paseo's saved hosts on iOS and Android, read straight from React Native's AsyncStorage module.
 * Null when nothing is saved; undefined when it can't be read. Never throws or rejects.
 */
function readNativeRegistry(): Promise<string | null | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: string | null | undefined) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const pick = (pairs: unknown) => {
      if (!Array.isArray(pairs)) return done(undefined);
      const value = (pairs as Pairs).find((pair) => Array.isArray(pair) && pair[0] === REGISTRY_KEY)?.[1];
      done(typeof value === "string" ? value : null);
    };
    try {
      const rn = ReactNative as unknown as {
        TurboModuleRegistry?: { get?(name: string): unknown };
        NativeModules?: Record<string, unknown>;
      };
      const store = (rn.TurboModuleRegistry?.get?.("RNCAsyncStorage") ??
        rn.NativeModules?.RNCAsyncStorage ??
        rn.NativeModules?.AsyncSQLiteDBStorage ??
        rn.NativeModules?.AsyncLocalStorage) as AsyncStorageModule | null | undefined;
      if (typeof store?.multiGet !== "function") return done(undefined);
      // Older modules answer through the callback, newer ones may return a promise.
      const result = store.multiGet([REGISTRY_KEY], (_errors, pairs) => pick(pairs));
      if (result && typeof (result as Promise<unknown>).then === "function")
        (result as Promise<unknown>).then(pick, () => done(undefined));
    } catch {
      done(undefined);
    }
  });
}

/**
 * Badges for rows on other machines, from Paseo's saved host settings. No polling: the registry
 * is re-read on mount, host changes, window focus, storage events, tab return and when the pointer
 * enters the sidebar (Paseo's Settings screen edits it in this same window); on iOS and Android,
 * when the app returns to the foreground. Paseo Desktop names this machine's host; on web a single
 * host saved with a local connection does; on a phone every host is another machine.
 */
function useHostBadges(hosts: readonly PluginHostSummary[], dark: boolean, muted: string, noLocalHost: boolean) {
  const raw = useRef<string | null>(null);
  const mounted = useRef(true);
  useEffect(
    () => {
      // StrictMode runs effects twice; the second run must undo the first cleanup.
      mounted.current = true;
      return () => {
        mounted.current = false;
      };
    },
    [],
  );
  const [registry, setRegistry] = useState<RegistryHost[]>([]);
  const machineKindsRef = useRef<Map<string, string>>(readRuntimeMachineKinds());
  const [kindsVersion, setKindsVersion] = useState(0);
  // Settled once the desktop shell answered (or failed); web and mobile have no shell to ask.
  const [desktop, setDesktop] = useState(() => ({ settled: !dom.paseoDesktop?.invoke, id: null as string | null }));
  // Set while a request runs, and for good once the shell names this machine.
  const asking = useRef(false);
  const refreshKinds = useCallback(() => {
    const next = readRuntimeMachineKinds();
    let changed = false;
    for (const [id, kind] of next) {
      if (machineKindsRef.current.get(id) !== kind) {
        machineKindsRef.current.set(id, kind);
        changed = true;
      }
    }
    if (changed && mounted.current) setKindsVersion((v) => v + 1);
  }, []);
  const refresh = useCallback(() => {
    refreshKinds();
    const apply = (next: string | null) => {
      if (!mounted.current || next === raw.current) return;
      raw.current = next;
      setRegistry(parseRegistry(next));
    };
    // A failed native read keeps the last registry rather than dropping custom icons.
    if (Platform.OS !== "web") return void readNativeRegistry().then((next) => next !== undefined && apply(next));
    let next: string | null = null;
    try {
      next = localStore()?.getItem(REGISTRY_KEY) ?? null;
    } catch {
      // Unreadable storage reads as no saved hosts.
    }
    apply(next);
  }, [refreshKinds]);
  // On mount and window focus only, so a failing shell is not asked on every hover.
  const askDesktop = useCallback(() => {
    if (asking.current || !dom.paseoDesktop?.invoke) return;
    asking.current = true;
    dom.paseoDesktop
      .invoke("desktop_daemon_status")
      .then(
        (status) => (typeof status?.serverId === "string" ? status.serverId.trim() : "") || null,
        () => null,
      )
      .then((id) => {
        asking.current = id !== null;
        if (mounted.current)
          setDesktop((current) => (current.settled && current.id === id ? current : { settled: true, id }));
      });
  }, []);
  const hostsKey = JSON.stringify(hosts.map((h) => [h.serverId, h.label]));
  useEffect(refresh, [hostsKey, refresh]);
  useEffect(() => {
    const doc = dom.document;
    const onFocus = () => {
      refresh();
      askDesktop();
    };
    const onVisible = () => {
      if (!doc?.hidden) refresh();
    };
    askDesktop();
    // Any storage key: the raw-string check makes other keys a no-op.
    dom.addEventListener?.("focus", onFocus);
    dom.addEventListener?.("storage", refresh);
    doc?.addEventListener?.("visibilitychange", onVisible);
    const app =
      Platform.OS === "web"
        ? null
        : AppState.addEventListener("change", (state) => {
            if (state === "active") refresh();
          });
    // Live updates from Paseo's host runtime store (for Auto-detected machine kinds and Settings edits).
    const runtimeStore = getHostRuntimeStore();
    const offHosts = runtimeStore?.subscribeHostList?.(refresh);
    const offAll = runtimeStore?.subscribeAll?.(refreshKinds);
    return () => {
      dom.removeEventListener?.("focus", onFocus);
      dom.removeEventListener?.("storage", refresh);
      doc?.removeEventListener?.("visibilitychange", onVisible);
      app?.remove();
      if (typeof offHosts === "function") offHosts();
      if (typeof offAll === "function") offAll();
    };
  }, [refresh, refreshKinds, askDesktop]);
  const rootRef = useWeb({
    onHover: (on) => {
      if (on) refresh();
    },
  });
  const hostBadges = useMemo(
    () =>
      remoteHostBadges({
        hosts,
        registry,
        desktopServerId: desktop.id,
        machineKinds: machineKindsRef.current,
        pending: !desktop.settled,
        noLocalHost,
        dark,
        muted,
      }),
    [hostsKey, registry, desktop, kindsVersion, dark, muted, noLocalHost],
  );
  return { hostBadges, rootRef };
}

export function WorkstreamSidebar(view: PluginSidebarViewProps) {
  const paseo = usePaseo();
  const toast = useToast();
  // Groups and order sync through the host; collapsed sections stay on this device.
  const hostSettings = useSettings(hostLayoutSettings);
  const deviceSettings = useSettings(deviceLayoutSettings);
  const host = useStored(hostSettings);
  const device = useStored(deviceSettings);
  // Last sidebar seen on this device. localStorage paints web and desktop on the first frame; the
  // device document (local storage on iOS and Android too) loads without the host.
  const cacheSettings = useSettings(sidebarCacheSettings);
  const [localCache, setLocalCache] = useState(readLocalCache);
  const nativeCache = cacheSettings.status === "ready" ? cacheSettings.values.cache : null;
  const cache = newerCache(nativeCache, localCache);
  // Icons are kept in the device document only; the localStorage mirror leaves them out.
  const cachedIcons = nativeCache?.icons ?? {};

  // Live supervisor agents per workspace, plus "running:<workspace>" for the running ones.
  const supervised = useAgents({
    where: (agent) => agent.status !== "closed" && Boolean(agent.labels.supervisorRun),
    groupBy: (agent) =>
      agent.status === "running"
        ? [agent.workspace.key, `running:${agent.workspace.key}`]
        : agent.workspace.key,
  });
  const agentCounts = new Map(supervised.map((group) => [group.key, group.items.length]));
  // Projects grouped one per group so each carries its display name for the cache.
  const projectGroups = useProjects({
    orderBy: "displayName",
    groupBy: (p) => ({ key: p.ref.key, title: p.displayName }),
  });

  // Child workspaces: each visible workspace's link metadata, and the schedule each agent runs for.
  // Group keys and titles only change when a link does, so other updates don't recompute these.
  const linkGroups = useWorkspaces({
    where: visible,
    groupBy: (w) => ({
      key: w.ref.key,
      title: JSON.stringify(Object.fromEntries(LINK_FIELDS.flatMap((field) => (field in w.metadata ? [[field, w.metadata[field]]] : [])))),
    }),
  });
  const scheduleGroups = useAgents({
    where: (agent) => typeof agent.labels[SCHEDULE_LABEL] === "string" && agent.labels[SCHEDULE_LABEL] !== "",
    groupBy: (agent) => JSON.stringify([agent.workspace.key, agent.hostId, agent.labels[SCHEDULE_LABEL]]),
  });
  // Same source as `layout` below: the cached host layout stands in until host settings load.
  const manualParents = (host.values ?? cache?.hostLayout)?.workspaceParents;
  const parentByChild = useMemo(() => {
    const workspaces = linkGroups.flatMap((group) =>
      group.items.slice(0, 1).map((ref) => ({ ...ref, metadata: JSON.parse(group.title ?? "{}") as Record<string, unknown> })),
    );
    const scheduleAgents = scheduleGroups.map((group) => {
      const [workspaceKey, hostId, scheduleId] = JSON.parse(group.key) as [string, string, string];
      return { workspaceKey, hostId, scheduleId };
    });
    return resolveWorkspaceParents({ workspaces, scheduleAgents, manualParents: manualParents ?? {} });
  }, [linkGroups, scheduleGroups, manualParents]);

  // One compact row per visible workspace, carried in the group title: the public hooks return
  // refs only, and this keeps the snapshot read inside Paseo's own projection. Child rows show
  // Overnight status only when they are Overnight supervisors themselves.
  const rowGroups = useWorkspaces({
    where: visible,
    groupBy: (w) => {
      const row = toCachedRow(w, agentCounts.get(`running:${w.ref.key}`) ?? 0);
      const child = parentByChild.has(w.ref.key) && w.metadata.group !== "overnight";
      return { key: w.ref.key, title: JSON.stringify(child ? plain(row) : row) };
    },
  });
  const liveRows = useMemo(
    () => new Map(rowGroups.map((group) => [group.key, JSON.parse(group.title ?? "") as CachedRow])),
    [rowGroups],
  );

  // Cold start: before live workspaces arrive, the cache stands in. Empty for real only while a host
  // is online: once live data was seen and went away (last workspace archived), or host settings
  // stayed ready with nothing live. A disconnect or laptop sleep keeps the cache.
  const hosts = useHosts();
  const hasOnlineHost = hosts.some((h) => h.status === "online");
  const liveEmpty = rowGroups.length === 0;
  const hadLiveData = useRef(false);
  if (!liveEmpty) hadLiveData.current = true;
  const hostReady = hostSettings.status === "ready";
  const [settledEmpty, setSettledEmpty] = useState(false);
  useEffect(() => {
    setSettledEmpty(false);
    if (!liveEmpty || !hostReady || !hasOnlineHost) return;
    const timer = setTimeout(() => setSettledEmpty(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [liveEmpty, hostReady, hasOnlineHost]);
  const hydration = resolveHydration({
    liveEmpty,
    hasProjects: projectGroups.length > 0,
    hadLiveData: hadLiveData.current,
    settledEmpty,
    hasOnlineHost,
    cache,
    hostValues: host.values,
    hostStatus: hostSettings.status,
  });
  const cached = useMemo(() => (hydration.usingCache && cache ? cacheView(cache) : null), [hydration.usingCache, cache]);
  // Until host settings load, the cached groups and order keep live rows from flashing ungrouped.
  const shared = cached ? { ...hydration.layout, groupsByProject: cached.groupsByProject } : hydration.layout;
  const layout: Layout = { ...shared, collapsed: device.values?.collapsed ?? [] };
  const update = (change: (layout: Layout) => Layout) => {
    host.update((h) => {
      const next = change({ ...h, collapsed: layout.collapsed });
      return next.groupsByProject === h.groupsByProject &&
        next.rowOrderByBucket === h.rowOrderByBucket &&
        next.projectOrder === h.projectOrder &&
        next.projectAliases === h.projectAliases &&
        next.workspaceParents === h.workspaceParents
        ? h
        : {
            groupsByProject: next.groupsByProject,
            rowOrderByBucket: next.rowOrderByBucket,
            projectOrder: next.projectOrder,
            projectAliases: next.projectAliases,
            workspaceParents: next.workspaceParents,
          };
    });
    device.update((d) => {
      const next = change({ ...shared, collapsed: d.collapsed });
      return sameList(next.collapsed, d.collapsed) ? d : { ...d, collapsed: next.collapsed };
    });
  };

  // One-time move of groups and order saved per device before 1.0. Copy them only into an empty
  // host layout, then drop them from this device once the host holds a layout.
  useEffect(() => {
    const h = host.stored;
    const d = device.stored;
    if (!h || !d || (d.groupsByProject === undefined && d.rowOrderByBucket === undefined)) return;
    const legacy = !isEmpty(d.groupsByProject) || !isEmpty(d.rowOrderByBucket);
    if (legacy && isEmpty(h.groupsByProject) && isEmpty(h.rowOrderByBucket))
      host.update((h) => ({ ...h, groupsByProject: d.groupsByProject ?? {}, rowOrderByBucket: d.rowOrderByBucket ?? {} }));
    else device.update(({ collapsed }) => ({ collapsed }));
  }, [host.stored, device.stored]);
  const settings = [hostSettings, deviceSettings].find(
    (doc) => doc.status === "error" || doc.status === "invalid" || doc.saveError,
  );

  const [menu, setMenu] = useState<MenuState | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [over, setOver] = useState<Over | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const overRef = useRef<Over | null>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const [pulse] = useState(() => new Animated.Value(1));
  useEffect(() => {
    const useNativeDriver = Platform.OS !== "web";
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.35, duration: 900, useNativeDriver }),
        Animated.timing(pulse, { toValue: 1, duration: 900, useNativeDriver }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);
  const touch = view.layout.platform !== "web";
  const compact = view.layout.compact;
  const s = useMemo(() => makeStyles(view.theme.colors, touch, compact), [view.theme, touch, compact]);
  const { hostBadges, rootRef } = useHostBadges(
    hosts,
    isDark(view.theme.colors.surface0),
    view.theme.colors.foregroundMuted,
    view.layout.platform !== "web",
  );

  // Combined projects: a merged project's rows show under its target's header, unless the target
  // is offline. Each top-level project lists its member refs, one per host.
  const projectByKey = new Map(projectGroups.flatMap((group) => group.items.slice(0, 1).map((ref) => [ref.key, ref] as const)));
  const names = new Map(projectGroups.map((group) => [group.key, group.title ?? ""]));
  const liveProjectKeys = new Set(projectByKey.keys());
  const canonical = (key: string) => resolveProjectKey(key, layout.projectAliases, liveProjectKeys);
  const membersOf = (ref: ProjectRef) => [
    ref,
    ...mergedSourcesOf(ref.key, layout.projectAliases, liveProjectKeys).flatMap((key) => projectByKey.get(key) ?? []),
  ];
  const hostLabel = (hostId: string) => hosts.find((h) => h.serverId === hostId)?.label || hostId;

  const groupProject = new Map(
    Object.entries(layout.groupsByProject).flatMap(([project, groups]) =>
      groups.map((group) => [group.id, project] as const),
    ),
  );
  const projectOf = (bucket: string) =>
    bucket.startsWith("loose:")
      ? bucket.slice(6)
      : bucket.startsWith("group:")
        ? (groupProject.get(bucket.slice(6)) ?? null)
        : null;

  // Each workspace lands in one bucket; "meta:<groupId>" also lists every holder of a group id.
  // A child lands in "child:<parentKey>" instead, newest first, and renders under its parent.
  const buckets = useWorkspaces({
    where: visible,
    orderBy: (a, b) => recency(b) - recency(a),
    groupBy: (w) => {
      const projectKey = canonical(w.project.key);
      const group = typeof w.metadata.workstreamGroup === "string" ? w.metadata.workstreamGroup : null;
      const overnight =
        w.metadata.overnightDismissed !== true &&
        (w.metadata.group === "overnight" || agentCounts.has(w.ref.key));
      const parent = parentByChild.get(w.ref.key);
      const bucket = parent
        ? `child:${parent}`
        : w.pinnedAt
          ? "pinned"
          : overnight
            ? "overnight"
            : group && groupProject.get(group) === projectKey
              ? `group:${group}`
              : `loose:${projectKey}`;
      // "meta:night" lists pinned rows that would land in Overnight once unpinned.
      const extra = [...(group ? [`meta:${group}`] : []), ...(w.pinnedAt && overnight ? ["meta:night"] : [])];
      return extra.length ? [bucket, ...extra] : bucket;
    },
  });
  const liveLists = useMemo(
    () =>
      new Map(
        buckets.map((group) => [
          group.key,
          group.key.startsWith("meta:")
            ? group.items
            : ordered(group.items, layout.rowOrderByBucket[group.key]),
        ]),
      ),
    [buckets, layout.rowOrderByBucket],
  );
  const lists: ReadonlyMap<string, readonly WorkspaceRef[]> = cached?.lists ?? liveLists;
  const projects = sortByOrder(
    cached?.projects ?? [...projectByKey.values()].filter((ref) => canonical(ref.key) === ref.key),
    layout.projectOrder,
  );
  // Same rule Project uses to hide itself, so only real sections get a divider above.
  const shownProjects = projects.filter(
    (ref) =>
      (layout.groupsByProject[ref.key]?.length ?? 0) > 0 ||
      (lists.get(`loose:${ref.key}`)?.length ?? 0) > 0 ||
      (editing?.kind === "new" && editing.project === ref.key),
  );

  const act = (promise: Promise<unknown>) =>
    void promise.catch((error: unknown) =>
      toast.error(error instanceof Error ? error.message : String(error)),
    );
  // Archive at once when clean; confirm first when there are uncommitted files or unmerged commits.
  const getGitStatus = useRpc(workspaceGitRpc);
  // Keys being checked or archived; a second click on the same workspace does nothing.
  const busy = useRef(new Set<string>());
  const [confirm, setConfirm] = useState<ArchiveRisk | null>(null);
  const archiveNow = (w: PluginWorkspaceSnapshot) => archiveWorkspace(() => paseo.workspaces.ref(w.ref).archive(), toast);
  const requestArchive = async (w: PluginWorkspaceSnapshot) => {
    const key = w.ref.key;
    if (busy.current.has(key)) return;
    busy.current.add(key);
    try {
      const base = { w, dirtyCount: 0, aheadCount: 0, branch: null, baseBranch: null, isWorktree: w.kind === "worktree" };
      let risk: ArchiveRisk;
      try {
        const status = await getGitStatus({ workspaceId: w.id });
        // Null: this host doesn't have the workspace (another host). The daemon's diff stat decides.
        const diff = (w.diffStat?.additions ?? 0) + (w.diffStat?.deletions ?? 0) > 0 ? w.diffStat : null;
        risk = status ? { w, ...status, diff: null, unknown: false } : { ...base, diff, unknown: false };
      } catch {
        // The check failed (git timed out, say): ask rather than archive blind.
        risk = { ...base, diff: null, unknown: true };
      }
      if (risk.unknown || risk.dirtyCount > 0 || risk.aheadCount > 0 || risk.diff) setConfirm(risk);
      else await archiveNow(w);
    } finally {
      busy.current.delete(key);
    }
  };
  const confirmRisky = () => {
    const w = confirm?.w;
    if (!w || busy.current.has(w.ref.key)) return setConfirm(null);
    busy.current.add(w.ref.key);
    void confirmArchive(() => setConfirm(null), () => paseo.workspaces.ref(w.ref).archive(), toast).finally(() =>
      busy.current.delete(w.ref.key),
    );
  };
  // Removing a project archives every active workspace in it (Pinned and Overnight ones too) and
  // their agents. useAgents leaves out archived agents, as Paseo's count does; "running:<workspace>"
  // counts the running ones.
  const projectWorkspaces = useWorkspaces({ where: (w) => !w.archivingAt, groupBy: (w) => w.project.key });
  const workspaceAgents = useAgents({
    groupBy: (agent) =>
      agent.status === "running" ? [agent.workspace.key, `running:${agent.workspace.key}`] : agent.workspace.key,
  });
  const [removal, setRemoval] = useState<({ ref: ProjectRef; title: string } & RemoveImpact) | null>(null);
  const removalTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(removalTimer.current), []);
  // The remove call can take seconds; prune with the layout current when it ends.
  const latestUpdate = useRef(update);
  latestUpdate.current = update;
  const requestRemoveProject = (ref: ProjectRef, label: string) => {
    const workspaces = projectWorkspaces.find((group) => group.key === ref.key)?.items ?? [];
    const agentCounts = new Map(workspaceAgents.map((group) => [group.key, group.items.length]));
    const agents = (prefix: string) => workspaces.reduce((n, w) => n + (agentCounts.get(`${prefix}${w.key}`) ?? 0), 0);
    const next = {
      ref,
      title: `Remove "${label}"?`,
      workspaceCount: workspaces.length,
      activeAgentCount: agents(""),
      runningAgentCount: agents("running:"),
    };
    clearTimeout(removalTimer.current);
    // iOS drops a Modal opened while the menu's Modal is still closing, so touch waits a moment.
    if (touch) removalTimer.current = setTimeout(() => setRemoval(next), 50);
    else setRemoval(next);
  };
  // Close first, like archive; the busy key stops a second removal of the same project.
  const confirmRemoveProject = () => {
    const ref = removal?.ref;
    setRemoval(null);
    const key = `remove:${ref?.key}`;
    if (!ref || busy.current.has(key)) return;
    busy.current.add(key);
    act(
      removeProjectOnHost(ref.hostId, ref.id)
        .then(() => latestUpdate.current((l) => pruneRemovedProject(l, ref.key)))
        .finally(() => busy.current.delete(key)),
    );
  };
  const setGroup = (ref: WorkspaceRef, bucket: string) =>
    act(
      paseo.workspaces
        .ref(ref)
        .setMetadata({ workstreamGroup: bucket.startsWith("group:") ? bucket.slice(6) : null }),
    );
  // Pin on a drop into Pinned. Out of Pinned, set the group first so the row never shows in its old one.
  const applyRowDrop = (ref: WorkspaceRef, from: string, to: string) => {
    const { pin, group } = rowDropEffect(from, to);
    const ws = paseo.workspaces.ref(ref);
    if (pin === true) return act(ws.setPinned(true));
    if (group === undefined) return;
    act(ws.setMetadata({ workstreamGroup: group }).then(() => (pin === false ? ws.setPinned(false) : undefined)));
  };
  const place = (bucket: string, keys: string[]) =>
    update((l) => ({
      ...l,
      rowOrderByBucket: { ...l.rowOrderByBucket, [bucket]: keys },
      collapsed: l.collapsed.filter((key) => key !== bucket),
    }));
  const keysOf = (bucket: string, without: string) =>
    (lists.get(bucket) ?? []).map((item) => item.key).filter((key) => key !== without);
  const moveTo = (ref: WorkspaceRef, bucket: string) => {
    setGroup(ref, bucket);
    place(bucket, [...keysOf(bucket, ref.key), ref.key]);
  };
  const toggle = (key: string) =>
    update((l) => ({
      ...l,
      collapsed: l.collapsed.includes(key)
        ? l.collapsed.filter((item) => item !== key)
        : [...l.collapsed, key],
    }));
  const newGroup = (project: string) => {
    setEditing({ kind: "new", project });
    update((l) => ({ ...l, collapsed: l.collapsed.filter((key) => key !== `project:${project}`) }));
  };
  const setGroups = (project: string, change: (groups: Layout["groupsByProject"][string]) => Layout["groupsByProject"][string]) =>
    update((l) => ({
      ...l,
      groupsByProject: { ...l.groupsByProject, [project]: change(l.groupsByProject[project] ?? []) },
    }));
  const deleteGroup = (project: string, id: string) => {
    setGroups(project, (groups) => groups.filter((group) => group.id !== id));
    for (const ref of lists.get(`meta:${id}`) ?? [])
      act(paseo.workspaces.ref(ref).setMetadata({ workstreamGroup: null }));
  };

  const endDrag = () => {
    dragRef.current = null;
    overRef.current = null;
    setDrag(null);
    setOver(null);
  };

  // Fresh icons this session; null means the project has none. Saved with the cache below.
  const [icons, setIcons] = useState<Record<string, CachedIcon | null>>({});
  const rememberIcon = (key: string, icon: CachedIcon | null) =>
    setIcons((current) =>
      key in current && current[key]?.data === icon?.data && current[key]?.mimeType === icon?.mimeType
        ? current
        : { ...current, [key]: icon },
    );

  const ctx: SidebarCtx = {
    cached: cached && { rows: cached.rows, names: cached.names },
    cachedIcons,
    rememberIcon,
    hostBadges,
    view,
    s,
    now,
    pulse,
    drag,
    over,
    menuOpen: menu !== null,
    editing,
    collapsed: new Set(layout.collapsed),
    toggle,
    setEditing,
    // Cached entries may be stale, so no menus (and no drags, see dragStart) until live data arrives.
    openMenu: (at, items) => {
      if (!cached) setMenu({ at, items });
    },
    rowMenu: (w, bucket) => {
      const key = w.ref.key;
      const ws = paseo.workspaces.ref(w.ref);
      const pin = { label: w.pinnedAt ? "Unpin" : "Pin", onPress: () => act(ws.setPinned(!w.pinnedAt)) };
      const rename = { label: "Rename", onPress: () => setEditing({ kind: "row", key }) };
      const archive = { label: "Archive", danger: true, onPress: () => requestArchive(w) };
      const project = canonical(w.project.key);
      // Top-level rows in sidebar order, Pinned, Overnight and this project's first.
      const parent = parentByChild.get(key);
      const near = (b: string) => b === "pinned" || b === "overnight" || projectOf(b) === project;
      const shownBuckets = [
        "pinned",
        "overnight",
        ...projects.flatMap((ref) => [...(layout.groupsByProject[ref.key] ?? []).map((g) => `group:${g.id}`), `loose:${ref.key}`]),
      ];
      const parents = [...shownBuckets.filter(near), ...shownBuckets.filter((b) => !near(b))]
        .flatMap((b) => lists.get(b) ?? [])
        .filter((ref) => ref.key !== key && ref.key !== parent);
      const titleOf = (ref: WorkspaceRef) => liveRows.get(ref.key)?.title ?? ref.key;
      const nest: MenuItem[] = parents.length
        ? [
            {
              label: "Nest under…",
              submenu: parents.map((ref) => ({
                label: parents.some((o) => o !== ref && titleOf(o) === titleOf(ref))
                  ? `${titleOf(ref)} (${hostLabel(ref.hostId)})`
                  : titleOf(ref),
                onPress: () => update((l) => nestWorkspaceUnder(l, key, ref.key)),
              })),
            },
          ]
        : [];
      if (Object.hasOwn(layout.workspaceParents, key))
        nest.unshift({ label: "Unnest", onPress: () => update((l) => unnestWorkspace(l, key)) });
      // Child rows stay under their parent, so pinning or moving them would look like a no-op.
      if (parent) return [...nest, rename, archive];
      if (bucket === "overnight")
        return [
          pin,
          {
            label: "Dismiss from Overnight",
            onPress: () => act(ws.setMetadata({ group: null, overnightDismissed: true })),
          },
          ...nest,
          rename,
          archive,
        ];
      const targets: MenuItem[] = [
        ...(layout.groupsByProject[project] ?? []).map((group) => ({
          label: group.name,
          onPress: () => moveTo(w.ref, `group:${group.id}`),
        })),
        { label: "Ungrouped", onPress: () => moveTo(w.ref, `loose:${project}`) },
      ];
      // Pinned rows stay in Pinned whatever their group, so moving them would look like a no-op.
      if (bucket === "pinned") return [pin, ...nest, rename, archive];
      return [pin, { label: "Move to", submenu: targets }, ...nest, rename, archive];
    },
    childrenOf: (key) => lists.get(`child:${key}`) ?? [],
    groupMenu: (project, id) => [
      { label: "Rename group", onPress: () => setEditing({ kind: "group", id }) },
      { label: "New group", onPress: () => newGroup(project) },
      { label: "Delete group", danger: true, onPress: () => deleteGroup(project, id) },
    ],
    projectMenu: (ref) => {
      const members = membersOf(ref);
      const others = shownProjects.filter((other) => other.key !== ref.key);
      const nameOf = (other: ProjectRef) => names.get(other.key) ?? other.key;
      const sameName = (other: ProjectRef) => others.some((o) => o !== other && nameOf(o) === nameOf(other));
      return [
        { label: "New group", onPress: () => newGroup(ref.key) },
        { label: "New workspace", onPress: () => view.navigation.openProject(ref) },
        ...(others.length
          ? [
              {
                label: "Combine into…",
                submenu: others.map((other) => ({
                  label: sameName(other) ? `${nameOf(other)} (${hostLabel(other.hostId)})` : nameOf(other),
                  onPress: () => update((l) => mergeProjectInto(l, ref.key, other.key)),
                })),
              },
            ]
          : []),
        ...(members.length > 1
          ? [
              {
                label: "Split out…",
                submenu: members.slice(1).map((m) => ({
                  label: `${nameOf(m)} (${hostLabel(m.hostId)})`,
                  onPress: () => update((l) => unmergeProject(l, m.key)),
                })),
              },
            ]
          : []),
        {
          label: layout.collapsed.includes(`project:${ref.key}`) ? "Expand project" : "Collapse project",
          onPress: () => toggle(`project:${ref.key}`),
        },
        members.length > 1
          ? {
              label: "Remove project…",
              danger: true,
              submenu: members.map((m) => {
                const label = `${nameOf(m)} (${hostLabel(m.hostId)})`;
                return { label, danger: true, onPress: () => requestRemoveProject(m, label) };
              }),
            }
          : { label: "Remove project", danger: true, onPress: () => requestRemoveProject(ref, nameOf(ref)) },
      ];
    },
    canonicalProject: canonical,
    rename: (w, title) => act(paseo.workspaces.ref(w.ref).setTitle(title)),
    requestArchive: (w) => requestArchive(w),
    renameGroup: (project, id, name) =>
      setGroups(project, (groups) => groups.map((group) => (group.id === id ? { ...group, name } : group))),
    addGroup: (project, name) =>
      setGroups(project, (groups) => [
        ...groups,
        { id: `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name },
      ]),
    dragStart: (next) => {
      if (cached) return;
      dragRef.current =
        next.kind === "row" ? { ...next, night: lists.get("meta:night")?.some((item) => item.key === next.key) } : next;
      overRef.current = null;
      // Re-render after the browser has captured the drag image; DOM changes in dragstart cancel it.
      setTimeout(() => setDrag(dragRef.current), 0);
    },
    dragOver: (next) => {
      const current = dragRef.current;
      if (!current) return false;
      // Projects drop on projects, groups on groups of their project, rows on row buckets.
      const project = projectOf(next.bucket);
      const accepted =
        current.kind === "project"
          ? next.key === null && next.bucket.startsWith("project:")
          : current.kind === "group"
            ? next.key === null && next.bucket.startsWith("group:") && project === current.project
            : canDropRow(current, { bucket: next.bucket, project });
      if (!accepted) return false;
      const prev = overRef.current;
      if (!prev || prev.bucket !== next.bucket || prev.key !== next.key || prev.after !== next.after) {
        overRef.current = next;
        setOver(next);
      }
      return true;
    },
    drop: () => {
      const current = dragRef.current;
      const target = overRef.current;
      endDrag();
      if (!current || !target) return false;
      if (current.kind === "project") {
        const targetKey = target.bucket.slice(8);
        const shown = projects.map((ref) => ref.key);
        if (targetKey !== current.key)
          update((l) => ({
            ...l,
            projectOrder: moveProject(shown, l.projectOrder, current.key, targetKey, target.after),
          }));
        return true;
      }
      if (current.kind === "group") {
        const targetId = target.bucket.slice(6);
        if (targetId !== current.key)
          setGroups(current.project, (groups) => {
            const moving = groups.find((group) => group.id === current.key);
            const rest = groups.filter((group) => group.id !== current.key);
            const at = rest.findIndex((group) => group.id === targetId);
            if (moving && at >= 0) rest.splice(at + (target.after ? 1 : 0), 0, moving);
            return moving && at >= 0 ? rest : groups;
          });
        return true;
      }
      if (target.key === current.key) return true;
      place(target.bucket, insertAt(keysOf(target.bucket, current.key), current.key, target.key, target.after));
      applyRowDrop(current.ref, current.bucket, target.bucket);
      return true;
    },
    dragEnd: endDrag,
  };

  const pinned = lists.get("pinned") ?? [];
  const overnight = lists.get("overnight") ?? [];

  // What the cache should hold now: nothing to write while loading, null once confirmed empty.
  const next = !hydration.canWrite
    ? undefined
    : hydration.confirmedEmpty
      ? null
      : buildCache({
          savedAt: 0,
          hostLayout: shared,
          lists,
          rows: liveRows,
          projects: shownProjects.map((ref) => ({ ref, displayName: names.get(ref.key) ?? "" })),
          icons: { ...cachedIcons, ...icons },
        });
  const nextJson = next === undefined ? undefined : JSON.stringify(next);
  // An invalid document (older schema, corrupt) is overwritten in place.
  const nativeRevision =
    cacheSettings.status === "ready" || cacheSettings.status === "invalid" ? cacheSettings.revision : null;
  // Debounced, and only when the content changed, so an idle sidebar never writes.
  useEffect(() => {
    if (next === undefined) return;
    const local = localStore() !== null && !sameCachePayload(withoutIcons(next), localCache);
    const native = nativeRevision !== null && !sameCachePayload(next, nativeCache);
    if (!local && !native) return;
    const timer = setTimeout(() => {
      const saved = next && { ...next, savedAt: Date.now() };
      if (local) {
        writeLocalCache(saved);
        setLocalCache(withoutIcons(saved));
      }
      if (native && nativeRevision !== null) void cacheSettings.save({ cache: saved }, nativeRevision);
    }, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [nextJson, nativeRevision]);

  return (
    <Ctx.Provider value={ctx}>
      <View ref={rootRef} style={s.root}>
        <ScrollView
          style={s.root}
          contentContainerStyle={s.content}
          bounces={false} alwaysBounceVertical={false} overScrollMode="never"
          showsVerticalScrollIndicator={!touch}
          showsHorizontalScrollIndicator={false}
        >
          {settings ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => void (settings.status === "invalid" ? settings.reset() : settings.reload())}
            >
              <Text style={s.notice}>
                {`${settings.status === "error" || settings.status === "invalid" ? settings.error : settings.saveError} · ${settings.status === "invalid" ? "Reset layout" : "Reload"}`}
              </Text>
            </Pressable>
          ) : null}
          {pinned.length ? (
            <Section bucket="pinned" project={null} items={pinned} header={{ title: "Pinned", icon: "Pin" }} first />
          ) : null}
          {overnight.length ? (
            <Section
              bucket="overnight"
              project={null}
              items={overnight}
              header={{ title: "Overnight", icon: "Moon" }}
              agents={agentCounts}
              first={pinned.length === 0}
            />
          ) : null}
          {shownProjects.map((ref, i) => (
            <Project
              key={ref.key}
              projectRef={ref}
              lists={lists}
              layout={layout}
              divider={i > 0 || pinned.length > 0 || overnight.length > 0}
            />
          ))}
        </ScrollView>
      </View>
      <Menu menu={menu} setMenu={setMenu} />
      <ConfirmArchive
        risk={confirm}
        onCancel={() => setConfirm(null)}
        onConfirm={confirmRisky}
      />
      {removal ? (
        <Confirm
          title={removal.title}
          body={removeProjectMessage(removal)}
          action="Remove project"
          onCancel={() => setRemoval(null)}
          onConfirm={confirmRemoveProject}
        />
      ) : null}
    </Ctx.Provider>
  );
}

function Project({
  projectRef,
  lists,
  layout,
  divider,
}: {
  projectRef: ProjectRef;
  lists: ReadonlyMap<string, readonly WorkspaceRef[]>;
  layout: Layout;
  divider: boolean;
}) {
  const c = useCtx();
  const { s, view } = c;
  const project = useProject(projectRef);
  const key = projectRef.key;
  const name = project?.displayName ?? c.cached?.names.get(key);
  const web = view.layout.platform === "web";
  // The header (not the +) drags the project; the whole section is the drop target.
  const ref = useWeb({
    draggable: web && !c.cached,
    onContextMenu: c.cached ? undefined : (at) => c.openMenu(at, c.projectMenu(projectRef)),
    onDragStart: () => c.dragStart({ kind: "project", key }),
    onDragEnd: c.dragEnd,
  });
  const sectionRef = useWeb({
    onDragOver: (y, top, height) => c.dragOver({ bucket: `project:${key}`, key: null, after: y > top + height / 2 }),
    onDrop: c.drop,
  });
  const { hovered, hoverProps } = useHover(c.drag !== null || c.menuOpen);
  const groups = layout.groupsByProject[key] ?? [];
  const loose = lists.get(`loose:${key}`) ?? [];
  const adding = c.editing?.kind === "new" && c.editing.project === key;
  if (name === undefined || (!groups.length && !loose.length && !adding)) return null;
  const collapsed = c.collapsed.has(`project:${key}`);
  const line = c.drag?.kind === "project" && c.over?.bucket === `project:${key}` ? c.over.after : null;
  return (
    <View ref={sectionRef} style={[divider && s.projectSection, c.drag?.kind === "project" && c.drag.key === key && s.dragging]}>
      {divider ? <View style={s.divider} /> : null}
      {/* The + is a sibling of the toggle, so pressing it never collapses the project. */}
      <View style={s.projectHeader}>
        <Pressable
          ref={ref}
          accessibilityRole="button"
          accessibilityLabel={`Toggle ${name}`}
          onPress={() => c.toggle(`project:${key}`)}
          onLongPress={web || c.cached ? undefined : () => c.openMenu(null, c.projectMenu(projectRef))}
          {...hoverProps}
          style={[s.project, s.projectToggle]}
        >
          <ProjectIcon projectRef={projectRef} project={project} />
          <Text numberOfLines={1} style={[s.projectText, hovered && s.projectTextHovered]}>
            {name}
          </Text>
          <Chevron collapsed={collapsed} hovered={hovered} faint />
        </Pressable>
        {/* openProject throws "project unavailable" until the live project loads. */}
        {c.cached ? null : (
          <NewWorkspaceButton
            name={name}
            headerHovered={hovered}
            onPress={() => view.navigation.openProject(projectRef)}
          />
        )}
      </View>
      <Collapsible open={!collapsed}>
        <View>
          {groups.map((group, i) => (
            <Section
              key={group.id}
              bucket={`group:${group.id}`}
              project={key}
              items={lists.get(`group:${group.id}`) ?? []}
              header={{ title: group.name, groupId: group.id }}
              first={i === 0}
            />
          ))}
          {adding ? (
            <View style={[s.newGroup, !groups.length && s.firstGroupSection]}>
              <InlineInput
                value=""
                placeholder="Group name, then Enter"
                onSave={(name) => c.addGroup(key, name)}
              />
            </View>
          ) : null}
          <Section
            bucket={`loose:${key}`}
            project={key}
            items={loose}
            first={!groups.length && !adding}
          />
        </View>
      </Collapsible>
      {line === null ? null : <View style={[s.line, line ? s.projectLineAfter : s.projectLineBefore]} />}
    </View>
  );
}

/**
 * Paseo's per-project "New workspace" +. Desktop hides it until the header is hovered, like
 * Paseo's own sidebar; touch shows it at all times in a 36px target.
 */
function NewWorkspaceButton({
  name,
  headerHovered,
  onPress,
}: {
  name: string;
  headerHovered: boolean;
  onPress(): void;
}) {
  const c = useCtx();
  const { s, view } = c;
  const { hovered, hoverProps } = useHover(c.drag !== null || c.menuOpen);
  const touch = view.layout.platform !== "web";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`New workspace in ${name}`}
      onPress={onPress}
      {...hoverProps}
      style={({ pressed }) => [
        s.plus,
        touch
          ? pressed && s.plusActive
          : [!headerHovered && !hovered && s.plusHidden, (hovered || pressed) && s.plusActive],
      ]}
    >
      <Icon name="Plus" size={s.plusIconSize} color={view.theme.colors.foreground} />
    </Pressable>
  );
}

/**
 * The project's Paseo icon (custom or found in the repo), else the folder glyph. The cached icon
 * paints at once and the host's answer replaces it; fresh answers go back into the cache.
 */
function ProjectIcon({ projectRef, project }: { projectRef: ProjectRef; project: PluginProjectSnapshot | null }) {
  const { s, view, cachedIcons, rememberIcon } = useCtx();
  const getIcon = useRpc(projectIconRpc);
  // Native clients ask the daemon for a PNG; web draws the SVG itself.
  const web = view.layout.platform === "web";
  const query = useQuery({
    queryKey: ["project-icon", projectRef.key, project?.iconRevision ?? null, !web],
    queryFn: () => getIcon({ projectId: projectRef.id, rasterizeSvg: !web }),
    enabled: project !== null,
    staleTime: Infinity,
    placeholderData: cachedIcons[projectRef.key],
  });
  const icon = query.data;
  const fresh = query.isSuccess && !query.isPlaceholderData;
  useEffect(() => {
    if (fresh) rememberIcon(projectRef.key, icon ?? null);
  }, [fresh, icon, projectRef.key]);
  // Native Image decodes neither SVG nor ICO containers.
  const drawable =
    icon && (web || !["image/svg+xml", "image/x-icon"].includes(icon.mimeType));
  return drawable ? (
    <Image
      source={{ uri: `data:${icon.mimeType};base64,${icon.data}` }}
      style={s.projectIcon}
      resizeMode="contain"
    />
  ) : (
    <Icon name="Folder" size={s.iconSize} color={view.theme.colors.foregroundMuted} />
  );
}
