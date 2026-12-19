import { test } from "node:test";
import assert from "node:assert/strict";
import { nestWorkspaceUnder, resolveWorkspaceParents, unnestWorkspace, type LinkedWorkspace } from "./children.ts";
import { EMPTY_HOST } from "./cache.ts";

// Keys are opaque: the rules must match ids through (hostId, id), never by building a key.
const ws = (hostId: string, id: string, metadata: Record<string, unknown> = {}): LinkedWorkspace => ({
  key: `${hostId}|${id}`,
  id,
  hostId,
  metadata,
});
const resolve = (
  workspaces: LinkedWorkspace[],
  { manualParents = {}, scheduleAgents = [] }: Partial<Parameters<typeof resolveWorkspaceParents>[0]> = {},
) => Object.fromEntries(resolveWorkspaceParents({ workspaces, manualParents, scheduleAgents }));

test("manual parent nests a live workspace", () => {
  assert.deepEqual(resolve([ws("h", "a"), ws("h", "b")], { manualParents: { "h|b": "h|a" } }), { "h|b": "h|a" });
});

test("parentWorkspaceId matches on the same host only; parentWorkspaceKey matches by key", () => {
  const workspaces = [
    ws("h", "chat"),
    ws("other", "chat"),
    ws("h", "audit", { parentWorkspaceId: "chat" }),
    ws("other", "keyed", { parentWorkspaceKey: "h|chat" }),
  ];
  assert.deepEqual(resolve(workspaces), { "h|audit": "h|chat", "other|keyed": "h|chat" });
});

test("a schedule agent nests its workspace under the workspace naming that schedule", () => {
  const workspaces = [
    ws("h", "w1", { group: "overnight", metaScheduleId: "s-meta" }),
    ws("h", "w2", { childScheduleIds: ["s-a", "s-b"] }),
    ws("h", "audit"),
    ws("h", "lint"),
    ws("h", "other"),
    ws("h2", "remote"),
  ];
  const scheduleAgents = [
    { workspaceKey: "h|audit", hostId: "h", scheduleId: "s-meta" },
    { workspaceKey: "h|lint", hostId: "h", scheduleId: "s-b" },
    { workspaceKey: "h|other", hostId: "h", scheduleId: "s-unknown" },
    // Same schedule id on another host never links across hosts.
    { workspaceKey: "h2|remote", hostId: "h2", scheduleId: "s-meta" },
    // The parent's own scheduled agent doesn't nest it under itself.
    { workspaceKey: "h|w1", hostId: "h", scheduleId: "s-meta" },
  ];
  assert.deepEqual(resolve(workspaces, { scheduleAgents }), { "h|audit": "h|w1", "h|lint": "h|w2" });
});

test("manual beats child metadata, which beats the schedule link", () => {
  const workspaces = [
    ws("h", "manual"),
    ws("h", "meta"),
    ws("h", "sched", { metaScheduleId: "s" }),
    ws("h", "c", { parentWorkspaceId: "meta" }),
  ];
  const scheduleAgents = [{ workspaceKey: "h|c", hostId: "h", scheduleId: "s" }];
  assert.deepEqual(resolve(workspaces, { scheduleAgents, manualParents: { "h|c": "h|manual" } }), { "h|c": "h|manual" });
  assert.deepEqual(resolve(workspaces, { scheduleAgents }), { "h|c": "h|meta" });
  assert.deepEqual(resolve(workspaces.slice(0, 3).concat(ws("h", "c")), { scheduleAgents }), { "h|c": "h|sched" });
});

test("chains flatten to the top-level workspace", () => {
  const workspaces = [ws("h", "a"), ws("h", "b", { parentWorkspaceId: "a" }), ws("h", "c")];
  assert.deepEqual(resolve(workspaces, { manualParents: { "h|c": "h|b" } }), { "h|b": "h|a", "h|c": "h|a" });
});

test("self-links are ignored and cycles stay top-level instead of disappearing", () => {
  assert.deepEqual(resolve([ws("h", "a", { parentWorkspaceId: "a" })], { manualParents: { "h|a": "h|a" } }), {});
  const cycle = [ws("h", "a"), ws("h", "b"), ws("h", "c")];
  assert.deepEqual(resolve(cycle, { manualParents: { "h|a": "h|b", "h|b": "h|a", "h|c": "h|a" } }), {});
});

test("an offline parent falls through to the next rule, then to top level", () => {
  const workspaces = [ws("h", "meta"), ws("h", "c", { parentWorkspaceId: "meta" }), ws("h", "d", { parentWorkspaceKey: "h|gone" })];
  assert.deepEqual(resolve(workspaces, { manualParents: { "h|c": "h|gone" } }), { "h|c": "h|meta" });
  // No other rule applies: the child shows at top level.
  assert.deepEqual(resolve([ws("h", "c")], { manualParents: { "h|c": "h|gone" } }), {});
});

test("ignores non-string and empty link metadata", () => {
  const workspaces = [
    ws("h", "p", { metaScheduleId: 7, childScheduleIds: "s" }),
    ws("h", "c", { parentWorkspaceId: "", parentWorkspaceKey: 3 }),
  ];
  const scheduleAgents = [{ workspaceKey: "h|c", hostId: "h", scheduleId: "s" }];
  assert.deepEqual(resolve(workspaces, { scheduleAgents }), {});
});

const layout = (workspaceParents: Record<string, string>) => ({ ...EMPTY_HOST, collapsed: [], workspaceParents });

test("nestWorkspaceUnder nests under the parent's top-level workspace and keeps one level", () => {
  assert.deepEqual(nestWorkspaceUnder(layout({}), "c", "a").workspaceParents, { c: "a" });
  // Nesting under a child goes to that child's parent.
  assert.deepEqual(nestWorkspaceUnder(layout({ b: "a" }), "c", "b").workspaceParents, { b: "a", c: "a" });
  // The nested workspace's own children move up with it.
  assert.deepEqual(nestWorkspaceUnder(layout({ x: "c", y: "c" }), "c", "a").workspaceParents, { x: "a", y: "a", c: "a" });
});

test("nestWorkspaceUnder leaves self-nesting and cycles unchanged", () => {
  const plain = layout({});
  assert.equal(nestWorkspaceUnder(plain, "a", "a"), plain);
  const cyclic = layout({ a: "b", b: "a" });
  assert.equal(nestWorkspaceUnder(cyclic, "c", "a"), cyclic);
  // The target's top-level workspace is the one being nested.
  const under = layout({ p: "c" });
  assert.equal(nestWorkspaceUnder(under, "c", "p"), under);
  const chain = layout({ p: "q", q: "c" });
  assert.equal(nestWorkspaceUnder(chain, "c", "p"), chain);
});

test("unnestWorkspace removes a manual nesting and is a no-op when there is none", () => {
  const nested = layout({ c: "a", d: "a" });
  assert.deepEqual(unnestWorkspace(nested, "c").workspaceParents, { d: "a" });
  assert.equal(unnestWorkspace(nested, "x"), nested);
});
