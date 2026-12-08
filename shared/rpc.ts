import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const projectIconRpc = defineRpc({
  name: "project-icon.get",
  input: z.object({ projectId: z.string(), rasterizeSvg: z.boolean().optional() }),
  output: z.object({ data: z.string(), mimeType: z.string() }).nullable(),
});

/** Read-only git state of a workspace on this host. Takes an ID only, never a path. */
export const workspaceGitRpc = defineRpc({
  name: "workspace-git.status",
  input: z.object({ workspaceId: z.string().min(1).max(200) }),
  output: z
    .object({
      dirtyCount: z.number(),
      aheadCount: z.number(),
      branch: z.string().nullable(),
      baseBranch: z.string().nullable(),
      isWorktree: z.boolean(),
    })
    .nullable(),
});
