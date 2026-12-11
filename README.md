# Workstream Sidebar

A minimal [Paseo](https://paseo.sh) sidebar that lets you sort each project's workspaces into your own groups, and put every workspace exactly where you drag it.

![Workstream Sidebar](media/sidebar-preview.png)

[Watch the 13-second demo](https://github.com/JuanRdBO/paseo-workstream-sidebar/raw/main/media/demo.mp4)

## Install

```bash
paseo plugin add juanrdbo/workstream-sidebar
```

Then pick the **Workstreams** view in the Paseo sidebar. Requires Paseo 0.20.0 or later.

## Why use it

- **Your own groups.** Make named groups inside any project, like `frontend`, `api` or `archive`, and file workspaces into them. Collapse a group to hide it.
- **Drag and drop.** Drag a workspace to the exact spot you want, onto another group, or onto Pinned. Drag group and project headers to reorder them.
- **Minimal design.** A clean indented tree: no boxes, hairlines only between projects, quiet timestamps, and status dots in Paseo's own colors.

Also:

- **Pinned** keeps pinned workspaces at the top.
- **Right-click** (long-press on touch) to pin, rename, move, archive, and manage groups.
- **Synced layout.** Groups, row order and project order follow you across desktop and mobile apps on the same host.
- **Real project icons**, the same as Paseo's built-in sidebar.
- **New workspace** from the **+** on each project header.
- **Safe archive.** On desktop, hover a workspace for an archive button. Archiving a workspace with uncommitted files or unmerged commits asks first.
- **Touch-sized** rows, headers and menus on iOS and Android.
- **Instant cold start.** Each device keeps a local copy of the last sidebar, so it draws at once while a remote host connects.

## Controls

Right-click (long-press on touch):

| On | Actions |
| --- | --- |
| Workspace | Pin / Unpin, Move to (group or Ungrouped), Rename, Archive |
| Group | Rename group, New group, Delete group |
| Project | New group, New workspace, Collapse / Expand |

Drag and drop (desktop):

- Drag a workspace to reorder it, or drop it on another group of the same project to move it.
- Drop a workspace on Pinned to pin it at that spot; drag a pinned workspace into a group or the ungrouped area of its own project to unpin it there.
- Drag a group header to reorder groups, or a project header to reorder projects.

## Where data lives

- Group membership: the workspace's `workstreamGroup` metadata.
- Group names, row order and project order: host plugin settings, shared by every app on that host (desktop, iPhone, iPad).
- Collapsed sections: per-device plugin settings.
- Cold-start cache: the last sidebar shown (titles, status, groups, small project icons), in a per-device plugin settings document and, on web and desktop, a `localStorage` copy without icons. Rows from the cache open on click; menus, drag and the **+** wait for live data. A disconnect never clears it.
- Project icons: read-only lookup of Paseo's `projects/projects.json` and the registered project folders. The client only sends a project ID; the daemon resolves the folder.
- Archive check: the client sends only a workspace ID. The daemon looks up its folder in Paseo's `projects/workspaces.json` and runs read-only `git status`, `rev-parse` and `rev-list` there, without a shell, with a 3-second timeout and repo `core.fsmonitor` turned off. Unmerged commits are counted against the saved base branch, else `origin/main`, `main`, `origin/master` or `master`. If the workspace is on another host, its diff stat decides. If the check fails (for example, git times out), archiving asks first.

Mobile apps cannot draw SVG, so for them the daemon converts SVG project icons to 64px PNG with `rsvg-convert` or `resvg` if one is on its PATH (`brew install librsvg`). It runs the tool without a shell, with a 3-second timeout, on a temporary copy, and caches the result in memory. Without either tool, mobile shows a folder icon.

No network requests.

## Development

```bash
npm install
npm run typecheck
npm test
paseo plugin add ./            # from a local checkout
paseo plugin reload workstream-sidebar
```

## License

MIT
