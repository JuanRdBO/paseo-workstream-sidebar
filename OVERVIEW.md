Workstream Sidebar adds a sidebar view that sorts your workspaces into a tree: Pinned, Overnight, then each project with its own named groups and its ungrouped workspaces.

## How it works

- **Pinned** lists every pinned workspace, whatever its project or group.
- **Overnight** lists workspaces whose metadata has `group: "overnight"`, or that have open agents labelled `supervisorRun`. The header shows how many of those agents are running. A workspace leaves Overnight when you dismiss it.
- **Projects** show the same icon as the built-in sidebar, then your named groups, then ungrouped workspaces. The **+** on a project header starts a new workspace in that project.

Right-click a workspace, group or project for its actions; on touch devices, long-press. Workspaces can be pinned, renamed, archived and moved between groups. On desktop, hovering a workspace shows an archive button. If a workspace has uncommitted files or unmerged commits, archiving asks you to confirm first. Groups can be created, renamed and deleted. Projects can be collapsed.

On iOS and Android, rows and menus use larger touch targets.

On desktop, drag workspaces to reorder them or to move them between groups of the same project, and drag group headers to reorder groups.

## Setup

Requires Paseo 0.20.0 or later. There are no settings. After you enable the plugin, choose the Workstreams view in the sidebar.

The iOS and Android apps cannot draw SVG project icons. If `rsvg-convert` (from librsvg) or `resvg` is installed on the daemon host, the plugin converts those icons to PNG for them. Without either tool, mobile shows a folder icon for SVG projects. The plugin does not install these tools.

## Data and permissions

- A workspace's group is stored in its `workstreamGroup` metadata. Dismissing a workspace from Overnight sets its `overnightDismissed` metadata.
- Group names and row order are stored on the host, so every app connected to it shows the same layout. Collapsed sections are stored on each device.
- To show project icons, the daemon reads Paseo's project list and searches each registered project folder for an icon file, as the built-in sidebar does. The plugin reads these files and never writes them.
- For mobile clients, the daemon may run `rsvg-convert` or `resvg` without a shell, with a 3-second timeout, on a temporary copy of an SVG project icon. The copy is deleted right after.
- Before archiving, the daemon runs read-only `git` commands (`status`, `rev-parse`, `rev-list`) in that workspace's folder, without a shell and with a 3-second timeout. The client sends only the workspace ID; the folder comes from Paseo's own workspace list.
- The plugin makes no network requests and sends nothing to agent providers.
