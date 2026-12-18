// Pure rules for child workspaces shown indented under a parent row, one level deep.
import type { HostLayout } from "../shared/settings.ts";

type Parents = Readonly<Record<string, string>>;
export interface LinkedWorkspace {
  key: string;
  id: string;
  hostId: string;
  metadata: Readonly<Record<string, unknown>>;
}
export interface ScheduleAgent {
  workspaceKey: string;
  hostId: string;
  scheduleId: string;
}

/** The metadata fields that link workspaces, so the sidebar only re-renders when one changes. */
export const LINK_FIELDS = ["parentWorkspaceKey", "parentWorkspaceId", "metaScheduleId", "childScheduleIds"] as const;

const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
const parentOf = (parents: Parents, key: string) => (Object.hasOwn(parents, key) ? parents[key] : undefined);

/** Follows `parents` from `key` to its top; undefined on a cycle. */
function rootOf(parents: Parents, key: string): string | undefined {
  const seen = new Set([key]);
  let root = key;
  for (let next = parentOf(parents, root); next !== undefined; next = parentOf(parents, root)) {
    if (seen.has(next)) return undefined;
    seen.add(next);
    root = next;
  }
  return root;
}

/**
 * Child workspace key → the top-level workspace it shows under. A workspace's own parent is, in
 * order: the manual one, its `parentWorkspaceKey` / `parentWorkspaceId` metadata (same host), then
 * a workspace on its host whose `metaScheduleId` or `childScheduleIds` names the schedule one of its
 * agents runs for. Only live parents count. Chains flatten to their top; cycles stay top-level.
 */
export function resolveWorkspaceParents(input: {
  workspaces: readonly LinkedWorkspace[];
  scheduleAgents: readonly ScheduleAgent[];
  manualParents: Parents;
}): Map<string, string> {
  const live = new Set(input.workspaces.map((w) => w.key));
  const pair = (hostId: string, id: string) => JSON.stringify([hostId, id]);
  const byId = new Map(input.workspaces.map((w) => [pair(w.hostId, w.id), w.key]));
  const bySchedule = new Map<string, string>();
  for (const w of input.workspaces) {
    const ids = Array.isArray(w.metadata.childScheduleIds) ? w.metadata.childScheduleIds : [];
    for (const id of [w.metadata.metaScheduleId, ...ids]) {
      const schedule = text(id);
      if (schedule && !bySchedule.has(pair(w.hostId, schedule))) bySchedule.set(pair(w.hostId, schedule), w.key);
    }
  }
  const schedulesOf = new Map<string, string[]>();
  for (const a of input.scheduleAgents)
    schedulesOf.set(a.workspaceKey, [...(schedulesOf.get(a.workspaceKey) ?? []), pair(a.hostId, a.scheduleId)]);

  const direct: Record<string, string> = {};
  for (const w of input.workspaces) {
    const parentId = text(w.metadata.parentWorkspaceId);
    const parent = [
      parentOf(input.manualParents, w.key),
      text(w.metadata.parentWorkspaceKey),
      parentId && byId.get(pair(w.hostId, parentId)),
      ...(schedulesOf.get(w.key) ?? []).map((schedule) => bySchedule.get(schedule)),
    ].find((key) => key && key !== w.key && live.has(key));
    if (parent) direct[w.key] = parent;
  }
  const result = new Map<string, string>();
  for (const child of Object.keys(direct)) {
    const root = rootOf(direct, child);
    if (root && root !== child) result.set(child, root);
  }
  return result;
}

/**
 * Nests `childKey` under `parentKey`'s top-level workspace, and moves `childKey`'s own children up
 * to it, so nesting stays one level deep. Self-nesting and cycles return `layout` unchanged.
 */
export function nestWorkspaceUnder<T extends Pick<HostLayout, "workspaceParents">>(layout: T, childKey: string, parentKey: string): T {
  if (childKey === parentKey) return layout;
  const root = rootOf(layout.workspaceParents, parentKey);
  if (root === undefined || root === childKey) return layout;
  const workspaceParents: Record<string, string> = {};
  for (const [key, value] of Object.entries(layout.workspaceParents)) {
    const to = value === childKey ? root : value;
    if (key !== to) workspaceParents[key] = to;
  }
  workspaceParents[childKey] = root;
  return { ...layout, workspaceParents };
}

/** Removes a manual nesting; `layout` itself when there is none. */
export function unnestWorkspace<T extends Pick<HostLayout, "workspaceParents">>(layout: T, childKey: string): T {
  if (!Object.hasOwn(layout.workspaceParents, childKey)) return layout;
  const { [childKey]: _removed, ...workspaceParents } = layout.workspaceParents;
  return { ...layout, workspaceParents };
}
