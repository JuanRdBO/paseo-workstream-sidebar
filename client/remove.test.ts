import { test } from "node:test";
import assert from "node:assert/strict";
import { removeProjectMessage, removeProjectOnHost } from "./remove.ts";
import type { PaseoHostRuntimeStoreLike } from "./host-badge.ts";

const impact = (workspaceCount: number, activeAgentCount = 0, runningAgentCount = 0) =>
  removeProjectMessage({ workspaceCount, activeAgentCount, runningAgentCount });

test("confirm text with nothing to archive", () => {
  assert.equal(impact(0), "This will remove the project from Paseo. Files on disk will not be changed.");
});

test("confirm text with workspaces only", () => {
  assert.equal(impact(1), "This will archive 1 workspace and close terminals. Files on disk will not be changed.");
  assert.equal(impact(3), "This will archive 3 workspaces and close terminals. Files on disk will not be changed.");
});

test("confirm text with idle agents", () => {
  assert.equal(
    impact(1, 1),
    "This will archive 1 workspace and 1 agent, and close terminals. Files on disk will not be changed.",
  );
  assert.equal(
    impact(2, 3),
    "This will archive 2 workspaces and 3 agents, and close terminals. Files on disk will not be changed.",
  );
});

test("confirm text with running agents", () => {
  assert.equal(
    impact(1, 1, 1),
    "This will archive 1 workspace and stop 1 running agent (archiving 1 agent and closing terminals). Files on disk will not be changed.",
  );
  assert.equal(
    impact(2, 4, 2),
    "This will archive 2 workspaces and stop 2 running agents (archiving 4 agents and closing terminals). Files on disk will not be changed.",
  );
});

test("removes the project on its own host", async () => {
  const calls: string[] = [];
  const store: PaseoHostRuntimeStoreLike = {
    getClient: (serverId) => ({
      async removeProject(projectId) {
        calls.push(`${serverId}/${projectId}`);
        return { removedWorkspaceIds: ["w1"] };
      },
    }),
  };
  await removeProjectOnHost("box", "proj_1", store);
  assert.deepEqual(calls, ["box/proj_1"]);
});

test("keeps the client as `this` for removeProject", async () => {
  const client = {
    seen: "",
    async removeProject(this: { seen: string }, projectId: string) {
      this.seen = projectId;
    },
  };
  await removeProjectOnHost("box", "proj_1", { getClient: () => client });
  assert.equal(client.seen, "proj_1");
});

test("a disconnected host or missing runtime store rejects", async () => {
  await assert.rejects(removeProjectOnHost("box", "p", { getClient: () => null }), /Host is disconnected\./);
  await assert.rejects(removeProjectOnHost("box", "p", {}), /Host is disconnected\./);
  await assert.rejects(removeProjectOnHost("box", "p", null), /Host is disconnected\./);
});

test("a host without removeProject rejects", async () => {
  await assert.rejects(
    removeProjectOnHost("box", "p", { getClient: () => ({}) }),
    /This host doesn't support removing projects\./,
  );
});

test("a refused removal rejects with the daemon's error", async () => {
  const store: PaseoHostRuntimeStoreLike = {
    getClient: () => ({ removeProject: async () => Promise.reject(new Error("Project not found")) }),
  };
  await assert.rejects(removeProjectOnHost("box", "p", store), /Project not found/);
});
