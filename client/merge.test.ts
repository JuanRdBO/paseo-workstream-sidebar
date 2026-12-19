import { test } from "node:test";
import assert from "node:assert/strict";
import { mergedSourcesOf, mergeProjectInto, pruneRemovedProject, resolveProjectKey, unmergeProject } from "./merge.ts";
import { hostLayoutSettings, sidebarCacheSchema, type HostLayout, type Layout } from "../shared/settings.ts";

// "box:od" is ourdream on the dev box, "mac:od" the same repo on the laptop.
const layout = (extra: Partial<HostLayout> = {}): HostLayout => ({
  groupsByProject: {},
  rowOrderByBucket: {},
  projectOrder: [],
  projectAliases: {},
  workspaceParents: {},
  ...extra,
});

test("host layouts and caches saved before combining load with no combined projects", () => {
  const old = { groupsByProject: {}, rowOrderByBucket: {}, projectOrder: ["web"] };
  assert.deepEqual(hostLayoutSettings.schema.parse(old).projectAliases, {});
  const cache = { savedAt: 1, hostLayout: old, pinned: [], overnight: [], projects: [], icons: {} };
  assert.deepEqual(sidebarCacheSchema.parse(cache).hostLayout.projectAliases, {});
});

test("resolveProjectKey follows direct and chained aliases", () => {
  assert.equal(resolveProjectKey("mac:od", {}), "mac:od");
  assert.equal(resolveProjectKey("mac:od", { "mac:od": "box:od" }), "box:od");
  assert.equal(resolveProjectKey("a", { a: "b", b: "c" }), "c");
  // Keys that are Object.prototype members are not aliases.
  assert.equal(resolveProjectKey("constructor", {}), "constructor");
});

test("resolveProjectKey leaves every project in an alias cycle on its own", () => {
  const aliases = { a: "b", b: "a", c: "c", d: "e", e: "f", f: "e" };
  assert.equal(resolveProjectKey("a", aliases), "a");
  assert.equal(resolveProjectKey("b", aliases), "b");
  assert.equal(resolveProjectKey("c", aliases), "c");
  assert.equal(resolveProjectKey("d", aliases), "d");
  assert.equal(resolveProjectKey("a", aliases, new Set(["a", "b"])), "a");
});

test("resolveProjectKey keeps a project on its own header while its target's host is offline", () => {
  const aliases = { "mac:od": "box:od" };
  assert.equal(resolveProjectKey("mac:od", aliases, new Set(["mac:od", "box:od"])), "box:od");
  assert.equal(resolveProjectKey("mac:od", aliases, new Set(["mac:od"])), "mac:od");
  // A chain stops at its last live project.
  assert.equal(resolveProjectKey("a", { a: "b", b: "c" }, new Set(["a", "b"])), "b");
  // Cold start: nothing live yet, so the saved alias is trusted.
  assert.equal(resolveProjectKey("mac:od", aliases, new Set()), "box:od");
});

test("mergeProjectInto moves groups and ungrouped order to the target, without duplicate groups", () => {
  const before = layout({
    groupsByProject: {
      "mac:od": [
        { id: "g1", name: "Bugs" },
        { id: "shared", name: "Old copy" },
      ],
      "box:od": [{ id: "shared", name: "Infra" }],
      web: [{ id: "g9", name: "Web" }],
    },
    rowOrderByBucket: { "loose:mac:od": ["m1", "b1"], "loose:box:od": ["b1", "b2"], "group:g1": ["m2"] },
    projectOrder: ["web", "mac:od", "box:od"],
  });
  const after = mergeProjectInto(before, "mac:od", "box:od");
  assert.deepEqual(after.projectAliases, { "mac:od": "box:od" });
  assert.deepEqual(after.groupsByProject, {
    "box:od": [
      { id: "shared", name: "Infra" },
      { id: "g1", name: "Bugs" },
    ],
    web: [{ id: "g9", name: "Web" }],
  });
  assert.deepEqual(after.rowOrderByBucket, { "loose:box:od": ["b1", "b2", "m1"], "group:g1": ["m2"] });
  assert.deepEqual(after.projectOrder, ["web", "box:od"]);
  // The input is left untouched.
  assert.deepEqual(before.projectAliases, {});
});

test("mergeProjectInto keeps other layout fields, such as collapsed sections", () => {
  const after = mergeProjectInto({ ...layout(), collapsed: ["pinned"] }, "mac:od", "box:od");
  assert.deepEqual(after.collapsed, ["pinned"]);
});

test("mergeProjectInto into a project with nothing saved creates its groups", () => {
  const after = mergeProjectInto(layout({ groupsByProject: { a: [{ id: "g1", name: "Bugs" }] } }), "a", "b");
  assert.deepEqual(after.groupsByProject, { b: [{ id: "g1", name: "Bugs" }] });
  assert.deepEqual(after.rowOrderByBucket, {});
});

test("mergeProjectInto flattens chains: merging into a merged project lands on its target", () => {
  const once = mergeProjectInto(layout(), "a", "b");
  assert.deepEqual(mergeProjectInto(once, "c", "a").projectAliases, { a: "b", c: "b" });
  // Merging a target elsewhere moves its sources along.
  assert.deepEqual(mergeProjectInto(once, "b", "d").projectAliases, { a: "d", b: "d" });
});

test("mergeProjectInto ignores self-merges and merges that would form a cycle", () => {
  const base = layout({ projectAliases: { a: "b" } });
  assert.equal(mergeProjectInto(base, "a", "a"), base);
  assert.equal(mergeProjectInto(base, "b", "a"), base);
});

test("mergeProjectInto repairs a corrupt cycle instead of keeping a self-alias", () => {
  const after = mergeProjectInto(layout({ projectAliases: { a: "b", b: "a" } }), "a", "b");
  assert.deepEqual(after.projectAliases, { a: "b" });
});

test("unmergeProject removes only that project's alias", () => {
  const base = layout({ projectAliases: { a: "t", b: "t" } });
  assert.deepEqual(unmergeProject(base, "a").projectAliases, { b: "t" });
  assert.equal(unmergeProject(base, "missing"), base);
  assert.equal(unmergeProject(base, "constructor"), base);
});

test("mergedSourcesOf lists only live projects shown under the target", () => {
  const aliases = { "mac:od": "box:od", "old:od": "box:od", web: "api" };
  const live = new Set(["box:od", "mac:od", "web", "api"]);
  assert.deepEqual(mergedSourcesOf("box:od", aliases, live), ["mac:od"]);
  assert.deepEqual(mergedSourcesOf("api", aliases, live), ["web"]);
  assert.deepEqual(mergedSourcesOf("mac:od", aliases, live), []);
  // Target offline: its sources show on their own, so it has none.
  assert.deepEqual(mergedSourcesOf("box:od", aliases, new Set(["mac:od"])), []);
});

const full = (extra: Partial<Layout> = {}): Layout => ({ ...layout(), collapsed: [], ...extra });

test("pruneRemovedProject forgets a standalone project's groups, order and collapsed state", () => {
  const before = full({
    projectOrder: ["web", "api"],
    groupsByProject: { web: [{ id: "g1", name: "ui" }], api: [{ id: "g2", name: "db" }] },
    rowOrderByBucket: { "loose:web": ["w1"], "group:g1": ["w2"], "loose:api": ["w3"], "group:g2": ["w4"], pinned: ["w5"] },
    collapsed: ["project:web", "group:g1", "project:api", "group:g2", "pinned"],
  });
  assert.deepEqual(pruneRemovedProject(before, "web"), {
    ...before,
    projectOrder: ["api"],
    groupsByProject: { api: [{ id: "g2", name: "db" }] },
    rowOrderByBucket: { "loose:api": ["w3"], "group:g2": ["w4"], pinned: ["w5"] },
    collapsed: ["project:api", "group:g2", "pinned"],
  });
});

test("pruneRemovedProject drops a removed source's alias and leaves its target alone", () => {
  const before = full({
    projectOrder: ["box:od"],
    projectAliases: { "mac:od": "box:od", "mac:web": "box:web" },
    groupsByProject: { "box:od": [{ id: "g1", name: "ui" }] },
    rowOrderByBucket: { "loose:box:od": ["w1"] },
  });
  const after = pruneRemovedProject(before, "mac:od");
  assert.deepEqual(after.projectAliases, { "mac:web": "box:web" });
  assert.equal(after.groupsByProject, before.groupsByProject);
  assert.equal(after.rowOrderByBucket, before.rowOrderByBucket);
  assert.equal(after.projectOrder, before.projectOrder);
});

test("pruneRemovedProject on a combined target gives its sources their own header back", () => {
  const before = full({
    projectOrder: ["box:od", "web"],
    projectAliases: { "mac:od": "box:od", "pi:od": "box:od", "mac:web": "web" },
    groupsByProject: { "box:od": [{ id: "g1", name: "ui" }] },
    rowOrderByBucket: { "loose:box:od": ["w1"], "group:g1": ["w2"] },
    collapsed: ["project:box:od", "group:g1"],
  });
  const after = pruneRemovedProject(before, "box:od");
  assert.deepEqual(after, {
    ...before,
    projectOrder: ["web"],
    projectAliases: { "mac:web": "web" },
    groupsByProject: {},
    rowOrderByBucket: {},
    collapsed: [],
  });
  assert.equal(resolveProjectKey("mac:od", after.projectAliases), "mac:od");
});

test("pruneRemovedProject returns the same layout when there is nothing to forget", () => {
  const before = full({ projectOrder: ["web"], groupsByProject: { web: [] }, collapsed: ["project:web"] });
  assert.equal(pruneRemovedProject(before, "gone"), before);
});
