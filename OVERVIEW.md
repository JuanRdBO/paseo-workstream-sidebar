Workstream Sidebar is a minimal sidebar view that lets you sort each project's workspaces into your own groups, and put every workspace exactly where you drag it.

## Why use it

- **Your own groups.** Make named groups inside any project, like `frontend`, `api` or `archive`, and file workspaces into them. Collapse a group to hide it.
- **Drag and drop.** On desktop, drag a workspace to the exact spot you want, or onto another group of the same project. Drop it on Pinned to pin it, or drag a pinned one back into its project to unpin it. Drag group headers to reorder groups, and project headers to reorder projects.
- **Minimal design.** A clean indented tree: no boxes, hairlines only between projects, quiet timestamps, and status dots in Paseo's own colors.

## Also included

- **Pinned** keeps pinned workspaces at the top, whatever their project or group.
- **Combine projects across machines.** Right-click a project and choose **Combine into…** to show it under another project's header, such as the same repo on your laptop and a dev box. Its workspaces then share that project's groups, each row's host icon shows where it runs, and **Split out…** separates them again.
- **Child workspaces.** A workspace shows indented under its parent row, one level deep, and collapses with it. This happens on its own for workspaces whose metadata names a parent (`parentWorkspaceId` or `parentWorkspaceKey`), and for scheduled runs, such as an hourly audit, whose schedule a parent lists in `metaScheduleId` or `childScheduleIds`. To nest one by hand, right-click it and choose **Nest under…**; **Unnest** undoes that.
- Right-click a workspace, group or project for its actions; on touch devices, long-press. Workspaces can be pinned, renamed, archived and moved between groups. Groups can be created, renamed and deleted. **Remove project** asks first, then archives the project's workspaces and agents (stopping running ones), closes their terminals and removes it from Paseo, like the built-in sidebar. Files on disk are not changed.
- Groups and order follow you across desktop and mobile apps on the same host. Collapsed sections stay per device.
- Projects show the same icon as the built-in sidebar. The **+** on a project header starts a new workspace in that project.
- On desktop, hovering a workspace shows an archive button. If a workspace has uncommitted files or unmerged commits, archiving asks you to confirm first.
- On iOS and Android, rows and menus use larger touch targets.
- **Instant cold start.** Each device keeps a small local copy of the last sidebar it showed, so opening Paseo from another computer or your phone draws the sidebar at once while the host connects.

## Setup

Requires Paseo 0.20.0 or later. There are no settings. After you enable the plugin, choose the Workstreams view in the sidebar.

The iOS and Android apps cannot draw SVG project icons. If `rsvg-convert` (from librsvg) or `resvg` is installed on the daemon host, the plugin converts those icons to PNG for them. Without either tool, mobile shows a folder icon for SVG projects. The plugin does not install these tools.

## Data and permissions

- A workspace's group is stored in its `workstreamGroup` metadata.
- Group names, row order, project order, combined projects and hand-nested workspaces are stored on the host, so every app connected to it shows the same layout. Collapsed sections are stored on each device.
- Each device also keeps a local copy of the last sidebar it showed (titles, status, groups and small project icons) for instant cold starts. It never leaves the device.
- To show project icons, the daemon reads Paseo's project list and searches each registered project folder for an icon file, as the built-in sidebar does. The plugin reads these files and never writes them.
- For mobile clients, the daemon may run `rsvg-convert` or `resvg` without a shell, with a 3-second timeout, on a temporary copy of an SVG project icon. The copy is deleted right after.
- Before archiving, the daemon runs read-only `git` commands (`status`, `rev-parse`, `rev-list`) in that workspace's folder, without a shell and with a 3-second timeout. The client sends only the workspace ID; the folder comes from Paseo's own workspace list.
- The plugin makes no network requests and sends nothing to agent providers.
