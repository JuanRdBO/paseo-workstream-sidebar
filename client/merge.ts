// Pure rules for combining projects (say the same repo on two machines) under one header.
import type { HostLayout, Layout } from "../shared/settings.ts";

type Aliases = Readonly<Record<string, string>>;
const aliasOf = (aliases: Aliases, key: string) => (Object.hasOwn(aliases, key) ? aliases[key] : undefined);

/**
 * The project whose header shows `projectKey`'s rows. With `liveKeys`, an offline target is
 * skipped so its merged sources keep their own header; an empty set (cold-start cache) trusts
 * every alias. Corrupt cyclic aliases leave the project on its own.
 */
export function resolveProjectKey(projectKey: string, aliases: Aliases, liveKeys?: ReadonlySet<string>): string {
  const seen = new Set([projectKey]);
  let resolved = projectKey;
  for (let next = aliasOf(aliases, projectKey); next !== undefined; next = aliasOf(aliases, next)) {
    if (seen.has(next)) return projectKey;
    seen.add(next);
    if (!liveKeys?.size || liveKeys.has(next)) resolved = next;
  }
  return resolved;
}

/** Shows `sourceKey` under `targetKey`'s header, moving its groups and ungrouped order there. */
export function mergeProjectInto<T extends HostLayout>(layout: T, sourceKey: string, targetKey: string): T {
  if (sourceKey === targetKey) return layout;
  const target = resolveProjectKey(targetKey, layout.projectAliases);
  if (target === sourceKey) return layout;
  const projectAliases: Record<string, string> = {};
  for (const [key, value] of Object.entries(layout.projectAliases)) {
    const to = value === sourceKey ? target : value;
    if (key !== to) projectAliases[key] = to;
  }
  projectAliases[sourceKey] = target;

  const { [sourceKey]: sourceGroups = [], ...groupsByProject } = layout.groupsByProject;
  const targetGroups = groupsByProject[target] ?? [];
  const groupIds = new Set(targetGroups.map((group) => group.id));
  if (sourceGroups.length)
    groupsByProject[target] = [...targetGroups, ...sourceGroups.filter((group) => !groupIds.has(group.id))];

  const { [`loose:${sourceKey}`]: sourceRows = [], ...rowOrderByBucket } = layout.rowOrderByBucket;
  const targetRows = rowOrderByBucket[`loose:${target}`] ?? [];
  if (sourceRows.length)
    rowOrderByBucket[`loose:${target}`] = [...targetRows, ...sourceRows.filter((key) => !targetRows.includes(key))];

  return {
    ...layout,
    projectAliases,
    groupsByProject,
    rowOrderByBucket,
    projectOrder: layout.projectOrder.filter((key) => key !== sourceKey),
  };
}

/** Gives `sourceKey` its own header again. Groups moved by the merge stay with the target. */
export function unmergeProject<T extends HostLayout>(layout: T, sourceKey: string): T {
  if (!Object.hasOwn(layout.projectAliases, sourceKey)) return layout;
  const { [sourceKey]: _removed, ...projectAliases } = layout.projectAliases;
  return { ...layout, projectAliases };
}

/** Live projects shown under `targetKey`'s header, besides the target itself. */
export function mergedSourcesOf(targetKey: string, aliases: Aliases, liveKeys: ReadonlySet<string>): string[] {
  return [...liveKeys].filter((key) => key !== targetKey && resolveProjectKey(key, aliases, liveKeys) === targetKey);
}

const dropKeys = <V>(record: Readonly<Record<string, V>>, drop: (key: string, value: V) => boolean) =>
  Object.keys(record).some((key) => drop(key, record[key]!))
    ? Object.fromEntries(Object.entries(record).filter(([key, value]) => !drop(key, value)))
    : record;
const dropItems = (list: string[], gone: ReadonlySet<string>) => (list.some((key) => gone.has(key)) ? list.filter((key) => !gone.has(key)) : list);

/**
 * Forgets a project removed from Paseo: its groups, order and collapsed state. Projects combined
 * into it get their own header back. Unchanged fields keep their reference; nothing to drop
 * returns `layout` itself.
 */
export function pruneRemovedProject(layout: Layout, removedKey: string): Layout {
  const groups = (layout.groupsByProject[removedKey] ?? []).map((group) => `group:${group.id}`);
  const buckets = new Set([`loose:${removedKey}`, ...groups]);
  const next = {
    projectOrder: dropItems(layout.projectOrder, new Set([removedKey])),
    groupsByProject: dropKeys(layout.groupsByProject, (key) => key === removedKey),
    rowOrderByBucket: dropKeys(layout.rowOrderByBucket, (key) => buckets.has(key)),
    collapsed: dropItems(layout.collapsed, new Set([`project:${removedKey}`, ...groups])),
    projectAliases: dropKeys(layout.projectAliases, (key, value) => key === removedKey || value === removedKey),
  };
  return (Object.keys(next) as (keyof typeof next)[]).every((key) => next[key] === layout[key]) ? layout : { ...layout, ...next };
}
