import { test } from "node:test";
import assert from "node:assert/strict";
import { canDropRow, insertAt, moveProject, rowDropEffect, sortByOrder } from "./order.ts";
import { hostLayoutSettings, sidebarCacheSchema } from "../shared/settings.ts";

test("host layouts and caches saved before project order load with an empty order", () => {
  const old = { groupsByProject: { web: [{ id: "g1", name: "Bugs" }] }, rowOrderByBucket: { pinned: ["a"] } };
  assert.deepEqual(hostLayoutSettings.schema.parse(old).projectOrder, []);
  const cache = { savedAt: 1, hostLayout: old, pinned: [], overnight: [], projects: [], icons: {} };
  assert.deepEqual(sidebarCacheSchema.parse(cache).hostLayout.projectOrder, []);
});

const keys = (items: { key: string }[]) => items.map((item) => item.key);
const projects = ["api", "random", "web"].map((key) => ({ key }));

test("projects follow the saved order; new projects keep their order at the end", () => {
  assert.deepEqual(keys(sortByOrder(projects, ["web", "api"])), ["web", "api", "random"]);
  assert.deepEqual(keys(sortByOrder(projects, [])), ["api", "random", "web"]);
  assert.deepEqual(keys(sortByOrder(projects)), ["api", "random", "web"]);
  // A saved key with no project on screen is ignored.
  assert.deepEqual(keys(sortByOrder(projects, ["gone", "random"])), ["random", "api", "web"]);
});

test("moving a project down and up", () => {
  const shown = ["api", "random", "web"];
  assert.deepEqual(moveProject(shown, [], "api", "web", true), ["random", "web", "api"]);
  assert.deepEqual(moveProject(shown, [], "api", "web", false), ["random", "api", "web"]);
  assert.deepEqual(moveProject(shown, [], "web", "api", false), ["web", "api", "random"]);
  assert.deepEqual(moveProject(shown, [], "web", "random", false), ["api", "web", "random"]);
});

test("moving a project keeps saved projects that are not on screen", () => {
  assert.deepEqual(moveProject(["api", "web"], ["offline", "web", "api"], "api", "web", false), [
    "api",
    "web",
    "offline",
  ]);
});

test("a project dropped on itself stays put", () => {
  assert.deepEqual(moveProject(["api", "web"], [], "api", "api", true), ["api", "web"]);
});

test("reordering a row within its bucket", () => {
  const rows = ["a", "b", "c", "d"];
  assert.deepEqual(insertAt(rows, "a", "c", true), ["b", "c", "a", "d"]);
  assert.deepEqual(insertAt(rows, "d", "b", false), ["a", "d", "b", "c"]);
  assert.deepEqual(insertAt(rows, "b", null, false), ["a", "c", "d", "b"]);
  assert.deepEqual(insertAt(rows, "b", "b", true), rows);
});

test("moving a row into another bucket inserts it at the exact slot", () => {
  assert.deepEqual(insertAt(["x", "y"], "a", "y", false), ["x", "a", "y"]);
  assert.deepEqual(insertAt(["x", "y"], "a", "x", true), ["x", "a", "y"]);
  assert.deepEqual(insertAt([], "a", null, false), ["a"]);
  // Target row gone since the drag began: append.
  assert.deepEqual(insertAt(["x"], "a", "gone", false), ["x", "a"]);
});

test("rows move between buckets of their own project only", () => {
  const row = { bucket: "group:g1", project: "web" };
  assert.equal(canDropRow(row, { bucket: "group:g1", project: "web" }), true);
  assert.equal(canDropRow(row, { bucket: "group:g2", project: "web" }), true);
  assert.equal(canDropRow(row, { bucket: "loose:web", project: "web" }), true);
  assert.equal(canDropRow(row, { bucket: "group:g3", project: "api" }), false);
  assert.equal(canDropRow(row, { bucket: "loose:api", project: "api" }), false);
  assert.equal(canDropRow(row, { bucket: "overnight", project: null }), false);
});

test("any row can be pinned; a pinned row unpins only into its own project", () => {
  assert.equal(canDropRow({ bucket: "loose:web", project: "web" }, { bucket: "pinned", project: null }), true);
  assert.equal(canDropRow({ bucket: "overnight", project: "web" }, { bucket: "pinned", project: null }), true);
  const pinned = { bucket: "pinned", project: "web" };
  assert.equal(canDropRow(pinned, { bucket: "pinned", project: null }), true);
  assert.equal(canDropRow(pinned, { bucket: "group:g1", project: "web" }), true);
  assert.equal(canDropRow(pinned, { bucket: "loose:web", project: "web" }), true);
  assert.equal(canDropRow(pinned, { bucket: "group:g3", project: "api" }), false);
  assert.equal(canDropRow(pinned, { bucket: "overnight", project: null }), false);
});

test("a pinned row with a running overnight agent cannot be unpinned by dragging", () => {
  const night = { bucket: "pinned", project: "web", night: true };
  assert.equal(canDropRow(night, { bucket: "pinned", project: null }), true);
  assert.equal(canDropRow(night, { bucket: "group:g1", project: "web" }), false);
  assert.equal(canDropRow(night, { bucket: "loose:web", project: "web" }), false);
});

test("overnight rows stay in Overnight unless pinned", () => {
  const night = { bucket: "overnight", project: "web" };
  assert.equal(canDropRow(night, { bucket: "overnight", project: null }), true);
  assert.equal(canDropRow(night, { bucket: "loose:web", project: "web" }), false);
});

test("what a row drop changes on the workspace", () => {
  assert.deepEqual(rowDropEffect("group:g1", "group:g1"), {});
  assert.deepEqual(rowDropEffect("group:g1", "group:g2"), { group: "g2" });
  assert.deepEqual(rowDropEffect("group:g1", "loose:web"), { group: null });
  assert.deepEqual(rowDropEffect("loose:web", "pinned"), { pin: true });
  assert.deepEqual(rowDropEffect("pinned", "group:g2"), { pin: false, group: "g2" });
  assert.deepEqual(rowDropEffect("pinned", "loose:web"), { pin: false, group: null });
});
