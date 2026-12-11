import { test } from "node:test";
import assert from "node:assert/strict";
import { confirmArchive } from "./archive.ts";

const toasts = () => {
  const seen: { error: string[]; warning: string[] } = { error: [], warning: [] };
  return { seen, toast: { error: (m: string) => seen.error.push(m), show: (m: string) => seen.warning.push(m) } };
};

// Regression: "Archive anyway" left the dialog open, button dimmed, until the daemon finished
// deleting the worktree (7.5 s for "AWS Terraform"). The dialog must close before archive settles.
test("closes the dialog before a slow archive settles", () => {
  let closed = false;
  void confirmArchive(() => (closed = true), () => new Promise(() => {}), toasts().toast);
  assert.equal(closed, true);
});

// The daemon reports a failed archive in `error`; it does not reject.
test("shows an { error } result", async () => {
  const { seen, toast } = toasts();
  await confirmArchive(() => {}, async () => ({ error: "Workspace not found: wks_1", archivedAt: null }), toast);
  assert.deepEqual(seen.error, ["Workspace not found: wks_1"]);
});

test("shows a rejected archive", async () => {
  const { seen, toast } = toasts();
  await confirmArchive(() => {}, async () => Promise.reject(new Error("Host disconnected")), toast);
  assert.deepEqual(seen.error, ["Host disconnected"]);
});

// Plugins can't pass { force }, so the daemon archives a dirty worktree but keeps its folder.
test("warns when the daemon keeps the folder", async () => {
  const { seen, toast } = toasts();
  const result = { error: null, archivedAt: "t", directoryLeftBehind: { path: "/w", reason: "The worktree has uncommitted changes." } };
  await confirmArchive(() => {}, async () => result, toast);
  assert.deepEqual(seen.error, []);
  assert.equal(seen.warning.length, 1);
  assert.match(seen.warning[0]!, /kept its folder.*uncommitted changes/);
});

test("stays quiet on success", async () => {
  const { seen, toast } = toasts();
  await confirmArchive(() => {}, async () => ({ error: null, archivedAt: "t" }), toast);
  assert.deepEqual(seen, { error: [], warning: [] });
});
