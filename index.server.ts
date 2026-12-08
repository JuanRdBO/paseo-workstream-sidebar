import type { PluginServerContext, PluginServerContribution } from "@getpaseo/plugin/server";
import { readProjectIcon } from "./server/icon";
import { projectIconRpc } from "./shared/rpc";
import { hostLayoutSettings } from "./shared/settings";

export default function contribute(server: PluginServerContext): ReturnType<PluginServerContribution> {
  server.registerSettings(hostLayoutSettings);
  server.handle(projectIconRpc, ({ projectId, rasterizeSvg }) => readProjectIcon(projectId, rasterizeSvg ?? false));
  return () => {};
}
