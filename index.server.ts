import type { PluginServerContext, PluginServerContribution } from "@getpaseo/plugin/server";
import { readWorkspaceGitStatus } from "./server/git";
import { readProjectIcon } from "./server/icon";
import { projectIconRpc, workspaceGitRpc } from "./shared/rpc";
import { hostLayoutSettings } from "./shared/settings";

export default function contribute(server: PluginServerContext): ReturnType<PluginServerContribution> {
  server.registerSettings(hostLayoutSettings);
  server.handle(projectIconRpc, ({ projectId, rasterizeSvg }) => readProjectIcon(projectId, rasterizeSvg ?? false));
  server.handle(workspaceGitRpc, ({ workspaceId }) => readWorkspaceGitStatus(workspaceId));
  return () => {};
}
