import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

const groups = z.record(z.string(), z.array(z.object({ id: z.string(), name: z.string() })));
const order = z.record(z.string(), z.array(z.string()));

/**
 * Groups, row order, project order, combined projects (`projectAliases`: source project key →
 * the project whose header shows it) and nested workspaces (`workspaceParents`: child workspace
 * key → parent workspace key), shared by every client of this host (Mac, iPhone, iPad).
 */
export const hostLayoutSettings = defineSettings({
  id: "workstream-layout-host",
  scope: "host",
  version: 1,
  schema: z.object({
    groupsByProject: groups.default({}),
    rowOrderByBucket: order.default({}),
    projectOrder: z.array(z.string()).default([]),
    projectAliases: z.record(z.string(), z.string()).default({}),
    workspaceParents: z.record(z.string(), z.string()).default({}),
  }),
});

/**
 * Collapsed sections, kept per device. Before 1.0 this document also held groups and row order;
 * those optional fields remain only so the sidebar can move them to the host document once.
 */
export const deviceLayoutSettings = defineSettings({
  id: "workstream-layout",
  scope: "device",
  version: 1,
  schema: z.object({
    collapsed: z.array(z.string()).default([]),
    groupsByProject: groups.optional(),
    rowOrderByBucket: order.optional(),
  }),
});

export type HostLayout = z.output<typeof hostLayoutSettings.schema>;
export type DeviceLayout = z.output<typeof deviceLayoutSettings.schema>;
export type Layout = HostLayout & { collapsed: string[] };

const cachedRow = z.object({
  key: z.string(),
  hostId: z.string(),
  id: z.string(),
  title: z.string(),
  timeMs: z.number(),
  indicator: z.string(),
  overnightText: z.string().optional(),
  overnightActive: z.boolean().optional(),
  /** Set on a child row, which the cache lists right after its parent. */
  parentKey: z.string().optional(),
});
const cachedProject = z.object({
  key: z.string(),
  hostId: z.string(),
  id: z.string(),
  displayName: z.string(),
  groups: z.array(z.object({ id: z.string(), name: z.string(), rows: z.array(cachedRow) })),
  loose: z.array(cachedRow),
});
/** Last sidebar seen on this device, painted on cold start until the host's live data arrives. */
export const sidebarCacheSchema = z.object({
  savedAt: z.number(),
  hostLayout: hostLayoutSettings.schema,
  pinned: z.array(cachedRow),
  overnight: z.array(cachedRow),
  projects: z.array(cachedProject),
  icons: z.record(z.string(), z.object({ data: z.string(), mimeType: z.string() })),
});

/** Its own document, so cache writes never race the collapsed-state revisions. */
export const sidebarCacheSettings = defineSettings({
  id: "workstream-cache",
  scope: "device",
  version: 1,
  schema: z.object({ cache: sidebarCacheSchema.nullable().default(null) }),
});

export type SidebarCache = z.output<typeof sidebarCacheSchema>;
export type CachedRow = z.output<typeof cachedRow>;
export type CachedProject = z.output<typeof cachedProject>;
