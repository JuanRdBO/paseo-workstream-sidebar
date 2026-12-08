import type { PluginClientContext } from "@getpaseo/plugin/client";
import { WorkstreamSidebar } from "./client/sidebar";

export default function contribute(client: PluginClientContext) {
  return client.addSidebarView({
    id: "workstreams",
    title: "Workstreams",
    description: "Soft elevated workstream cards with drag reordering and automatic Overnight runs",
    Component: WorkstreamSidebar,
  });
}
