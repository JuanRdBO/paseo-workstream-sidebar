// "Remove project", as Paseo's own sidebar does it. Pure: no React Native, so `node --test` loads it.
import { getHostRuntimeStore } from "./host-badge.ts";

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What removing a project archives or stops, counted like Paseo's own sidebar. */
export interface RemoveImpact {
  workspaceCount: number;
  activeAgentCount: number;
  runningAgentCount: number;
}

/** Paseo's own confirm text. */
export function removeProjectMessage({ workspaceCount, activeAgentCount, runningAgentCount }: RemoveImpact): string {
  const tail = "Files on disk will not be changed.";
  if (!workspaceCount && !activeAgentCount) return `This will remove the project from Paseo. ${tail}`;
  const workspaces = plural(workspaceCount, "workspace");
  const agents = plural(activeAgentCount, "agent");
  if (!activeAgentCount) return `This will archive ${workspaces} and close terminals. ${tail}`;
  if (!runningAgentCount) return `This will archive ${workspaces} and ${agents}, and close terminals. ${tail}`;
  return `This will archive ${workspaces} and stop ${plural(runningAgentCount, "running agent")} (archiving ${agents} and closing terminals). ${tail}`;
}

/** Archives the project's workspaces, closes their terminals and drops it from Paseo. Files stay. */
export async function removeProjectOnHost(hostId: string, projectId: string, store = getHostRuntimeStore()): Promise<void> {
  const client = store?.getClient?.(hostId);
  if (!client) throw new Error("Host is disconnected.");
  if (typeof client.removeProject !== "function") throw new Error("This host doesn't support removing projects.");
  await client.removeProject(projectId);
}
