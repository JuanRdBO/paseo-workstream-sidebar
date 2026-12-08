# Workstream Sidebar

A [Paseo](https://paseo.sh) sidebar view that sorts workspaces into a tree: **Pinned**, **Overnight**, then each project with its own named groups.

![Workstream Sidebar](media/sidebar-preview.png)

## Install

```bash
paseo plugin add git:JuanRdBO/paseo-workstream-sidebar
```

Then pick the **Workstreams** view in the Paseo sidebar. Requires Paseo 0.20.0 or later.

## Features

- **Pinned** keeps pinned workspaces at the top, whatever their project or group.
- **Overnight** collects long-running work (see below) and shows how many agents are still running.
- **Project groups**: make named groups inside a project and file workspaces into them.
- **Project icons** match the built-in sidebar, including custom icons.
- **New workspace**: the **+** on each project header starts a new workspace in that project. On desktop it shows when you hover the header.
- **Quick archive**: on desktop, hovering a workspace swaps its time for an archive button.
- **Safe archive**: archiving a workspace with uncommitted files or unmerged commits asks first. Clean workspaces archive at once.
- **Collapsible sections**, remembered per device.
- **Synced layout**: groups and order follow you across desktop and mobile apps on the same host.
- **Touch-sized** rows, headers and menus on iOS and Android.

## Controls

Right-click (long-press on touch):

| On | Actions |
| --- | --- |
| Workspace | Pin / Unpin, Move to (group or Ungrouped), Rename, Archive |
| Pinned workspace | Unpin, Rename, Archive |
| Overnight workspace | Pin, Dismiss from Overnight, Rename, Archive |
| Group | Rename group, New group, Delete group |
| Project | New group, New workspace, Collapse / Expand |

Drag and drop (desktop):

- Drag a workspace to reorder it, or drop it on another group of the same project to move it.
- Drag a group header to reorder groups.

## Overnight convention

A workspace shows in Overnight when either is true:

- its metadata has `group: "overnight"`, or
- it has an open agent with the label `supervisorRun`.

Dismissing it sets `overnightDismissed: true` in its metadata, which keeps it out of Overnight.

## Where data lives

- Group membership: the workspace's `workstreamGroup` metadata.
- Group names and row order: host plugin settings, shared by every app on that host (desktop, iPhone, iPad).
- Collapsed sections: per-device plugin settings.
- Project icons: read-only lookup of Paseo's `projects/projects.json` and the registered project folders. The client only sends a project ID; the daemon resolves the folder.

- Archive check: the client sends only a workspace ID. The daemon looks up its folder in Paseo's `projects/workspaces.json` and runs read-only `git status`, `rev-parse` and `rev-list` there, without a shell, with a 3-second timeout and repo `core.fsmonitor` turned off. Unmerged commits are counted against the saved base branch, else `origin/main`, `main`, `origin/master` or `master`. If the workspace is on another host, its diff stat decides. If the check fails (for example, git times out), archiving asks first.

Mobile apps cannot draw SVG, so for them the daemon converts SVG project icons to 64px PNG with `rsvg-convert` or `resvg` if one is on its PATH (`brew install librsvg`). It runs the tool without a shell, with a 3-second timeout, on a temporary copy, and caches the result in memory. Without either tool, mobile shows a folder icon.

No network requests.

## Development

```bash
npm install
npm run typecheck
paseo plugin add ./            # from a local checkout
paseo plugin reload workstream-sidebar
```

## License

MIT
