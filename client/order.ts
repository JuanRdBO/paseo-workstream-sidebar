/** Pure ordering rules for drag and drop. Buckets: "pinned", "overnight", "group:<id>", "loose:<projectKey>". */

/** Saved keys first in saved order; unlisted items keep their incoming order at the end. */
export function sortByOrder<T extends { key: string }>(items: readonly T[], order: readonly string[] = []): T[] {
  const pos = new Map(order.map((key, i) => [key, i]));
  const listed = items.filter((item) => pos.has(item.key));
  listed.sort((a, b) => (pos.get(a.key) ?? 0) - (pos.get(b.key) ?? 0));
  return [...listed, ...items.filter((item) => !pos.has(item.key))];
}

/** `keys` with `moving` placed before or after `target`, or at the end when there is no target. */
export function insertAt(keys: readonly string[], moving: string, target: string | null, after: boolean): string[] {
  if (target === moving && keys.includes(moving)) return [...keys];
  const rest = keys.filter((key) => key !== moving);
  const at = target === null ? -1 : rest.indexOf(target);
  rest.splice(at < 0 ? rest.length : at + (after ? 1 : 0), 0, moving);
  return rest;
}

/**
 * New saved project order after dropping `moving` next to `target`. `shown` is the current
 * on-screen order; saved keys not on screen (another host offline, say) stay at the end.
 */
export function moveProject(
  shown: readonly string[],
  saved: readonly string[],
  moving: string,
  target: string,
  after: boolean,
): string[] {
  const next = insertAt(shown, moving, target, after);
  return [...next, ...saved.filter((key) => !next.includes(key))];
}

/**
 * Where a dragged row may land. Any row can be pinned by dropping it on Pinned. Otherwise a row
 * only moves inside its own project (a pinned row dropped there is unpinned); Overnight rows stay
 * in Overnight. `from.project` is the workspace's own project; `to.project` the target bucket's.
 * `from.night`: a pinned row that would show in Overnight once unpinned, so it cannot leave Pinned.
 */
export function canDropRow(
  from: { bucket: string; project: string; night?: boolean },
  to: { bucket: string; project: string | null },
): boolean {
  if (to.bucket === from.bucket || to.bucket === "pinned") return true;
  if (from.bucket === "overnight" || from.night || to.bucket === "overnight") return false;
  return to.project === from.project;
}

/** What a row drop changes in the workspace itself, besides the target bucket's order. */
export function rowDropEffect(from: string, to: string): { pin?: boolean; group?: string | null } {
  if (from === to) return {};
  if (to === "pinned") return { pin: true };
  const group = to.startsWith("group:") ? to.slice(6) : null;
  return from === "pinned" ? { pin: false, group } : { group };
}
