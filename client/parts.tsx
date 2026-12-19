import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Animated,
  Easing,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  type StyleProp,
  type ViewStyle,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import {
  useWorkspace,
  type PluginSidebarViewProps,
  type ProjectRef,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import type { PluginWorkspaceSnapshot, WorkspaceIndicator } from "@getpaseo/plugin";
import type { CachedRow } from "../shared/settings";
import { ago, overnightStatus, type Icon as CachedIcon } from "./cache";
import { isDark, type RemoteHostBadge } from "./host-badge";
import { canDropRow } from "./order";
import { plural } from "./remove";
import { menuShadow, useWeb } from "./web";

/**
 * `project` is the workspace's top-level project for rows (its target when combined), and the owning project for groups. `night`
 * marks a pinned row that would show in Overnight once unpinned (set by the sidebar).
 */
export type Drag =
  | { kind: "row"; key: string; ref: WorkspaceRef; bucket: string; project: string; night?: boolean }
  | { kind: "group"; key: string; bucket: string; project: string }
  | { kind: "project"; key: string };
/** `bucket` is a row bucket, or "project:<key>" while a project header is dragged. */
export interface Over {
  bucket: string;
  key: string | null;
  after: boolean;
}
export type Editing =
  | { kind: "row"; key: string }
  | { kind: "group"; id: string }
  | { kind: "new"; project: string };
export interface MenuItem {
  label: string;
  onPress?: () => void;
  submenu?: MenuItem[];
  danger?: boolean;
}
export interface MenuState {
  at: { x: number; y: number } | null;
  items: MenuItem[];
}

export interface SidebarCtx {
  view: PluginSidebarViewProps;
  s: Styles;
  now: number;
  pulse: Animated.Value;
  drag: Drag | null;
  over: Over | null;
  menuOpen: boolean;
  editing: Editing | null;
  collapsed: ReadonlySet<string>;
  toggle(key: string): void;
  setEditing(editing: Editing | null): void;
  openMenu(at: MenuState["at"], items: MenuItem[]): void;
  rowMenu(w: PluginWorkspaceSnapshot, bucket: string): MenuItem[];
  groupMenu(project: string, id: string): MenuItem[];
  projectMenu(ref: ProjectRef): MenuItem[];
  /** Child workspaces shown under a top-level row, newest first; empty when none. */
  childrenOf(parentKey: string): readonly WorkspaceRef[];
  /** The top-level project a project's rows show under (itself unless combined into another). */
  canonicalProject(projectKey: string): string;
  rename(w: PluginWorkspaceSnapshot, title: string): void;
  requestArchive(w: PluginWorkspaceSnapshot): void;
  renameGroup(project: string, id: string, name: string): void;
  addGroup(project: string, name: string): void;
  dragStart(drag: Drag): void;
  dragOver(over: Over): boolean;
  drop(): boolean;
  dragEnd(): void;
  /** Set while the cold-start cache stands in for live data: rows by key and project names. */
  cached: { rows: ReadonlyMap<string, CachedRow>; names: ReadonlyMap<string, string> } | null;
  cachedIcons: Readonly<Record<string, CachedIcon>>;
  rememberIcon(projectKey: string, icon: CachedIcon | null): void;
  /** Badges for rows on other machines, by host id; rows on this machine have none. */
  hostBadges: ReadonlyMap<string, RemoteHostBadge>;
}

/** What the archive confirmation shows; `diff` is the fallback when git could not be read. */
export interface ArchiveRisk {
  w: PluginWorkspaceSnapshot;
  dirtyCount: number;
  aheadCount: number;
  branch: string | null;
  baseBranch: string | null;
  isWorktree: boolean;
  diff: { additions: number; deletions: number } | null;
  /** The git check failed, so nothing is known. */
  unknown: boolean;
}

export function archiveMessage(r: ArchiveRisk): string {
  if (r.unknown) return "Couldn't check for uncommitted or unmerged code.";
  const parts: string[] = [];
  if (r.dirtyCount > 0) parts.push(plural(r.dirtyCount, "uncommitted file"));
  else if (r.diff) parts.push(`uncommitted changes (+${r.diff.additions} −${r.diff.deletions})`);
  if (r.aheadCount > 0) parts.push(plural(r.aheadCount, "unmerged commit"));
  const text = parts.join(" and ");
  const on = r.branch ? ` on ${r.branch}` : "";
  const vs = r.aheadCount > 0 && r.baseBranch ? ` (vs ${r.baseBranch})` : "";
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${on}${vs}.`;
}

/** Centered confirm. Escape (onRequestClose) and the backdrop cancel. */
export function Confirm({
  title,
  body,
  note,
  action,
  onCancel,
  onConfirm,
}: {
  title: string;
  body: string;
  note?: string | null;
  action: string;
  onCancel(): void;
  onConfirm(): void;
}) {
  const { s } = useCtx();
  return (
    <Modal transparent visible animationType="none" onRequestClose={onCancel}>
      <Pressable accessibilityLabel="Cancel" style={[s.backdrop, s.backdropCenter, s.dim]} onPress={onCancel}>
        <Pressable accessibilityRole="alert" style={s.dialog}>
          <Text style={s.dialogTitle}>{title}</Text>
          <Text style={s.dialogBody}>{body}</Text>
          {note ? <Text style={s.dialogNote}>{note}</Text> : null}
          <View style={s.dialogButtons}>
            <Pressable accessibilityRole="button" onPress={onCancel} style={({ pressed }) => [s.button, s.buttonCancel, pressed && s.buttonPressed]}>
              <Text style={s.buttonCancelText}>Cancel</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={onConfirm}
              style={({ pressed }) => [s.button, s.buttonDanger, pressed && s.buttonPressed]}
            >
              <Text style={s.buttonDangerText}>{action}</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

export function ConfirmArchive({
  risk,
  onCancel,
  onConfirm,
}: {
  risk: ArchiveRisk | null;
  onCancel(): void;
  onConfirm(): void;
}) {
  if (!risk) return null;
  return (
    <Confirm
      title={`Archive "${risk.w.title ?? risk.w.name}"?`}
      body={archiveMessage(risk)}
      note={risk.isWorktree ? "Archiving a worktree deletes its local copy." : null}
      action="Archive anyway"
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

export const Ctx = createContext<SidebarCtx | null>(null);
export function useCtx(): SidebarCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("Workstream sidebar context missing");
  return ctx;
}

/**
 * Hover from RNW Pressable's onHoverIn/onHoverOut. Cleared while a drag or a menu is active, since
 * the browser sends no pointer leave during HTML5 drag and the menu backdrop covers the row.
 */
export function useHover(busy: boolean) {
  const [hovered, setHovered] = useState(false);
  useEffect(() => {
    if (busy) setHovered(false);
  }, [busy]);
  return {
    hovered: hovered && !busy,
    setHovered,
    hoverProps: { onHoverIn: () => setHovered(true), onHoverOut: () => setHovered(false) },
  };
}

/** Tint layered under a pressable's content; foreground at low opacity works on any theme. */
export function Hover({ style }: { style?: StyleProp<ViewStyle> }) {
  const { s } = useCtx();
  return <View style={[s.hover, style]} />;
}

const EXPAND_MS = 180;
const easeOut = Easing.out(Easing.cubic);

/** Animated 0 (open) → 1 (collapsed), following `collapsed`. */
function useCollapse(collapsed: boolean, useNativeDriver: boolean) {
  const [progress] = useState(() => new Animated.Value(collapsed ? 1 : 0));
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    Animated.timing(progress, {
      toValue: collapsed ? 1 : 0,
      duration: EXPAND_MS,
      easing: easeOut,
      useNativeDriver,
    }).start();
  }, [collapsed, progress, useNativeDriver]);
  return progress;
}

export function Chevron({
  collapsed,
  hovered,
  faint,
}: {
  collapsed: boolean;
  hovered?: boolean;
  /** Top-level and project headers use a quieter chevron than groups. */
  faint?: boolean;
}) {
  const { s, view } = useCtx();
  const progress = useCollapse(collapsed, Platform.OS !== "web");
  const rotate = progress.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "-90deg"] });
  return (
    <Animated.View
      style={[faint ? s.chevFaint : s.chev, hovered && (faint ? s.chevFaintHovered : s.chevHovered), { transform: [{ rotate }] }]}
    >
      <Icon name="ChevronDown" size={s.chevronSize} color={view.theme.colors.foregroundMuted} />
    </Animated.View>
  );
}

/**
 * Height + opacity expand/collapse. The body is measured, animated with `overflow: hidden` only
 * while moving, then left at natural height, so open cards grow with their rows and never clip
 * insertion lines. Collapsed bodies unmount.
 */
export function Collapsible({ open, children }: { open: boolean; children: ReactNode }) {
  const progress = useCollapse(!open, false);
  const [height, setHeight] = useState(0);
  const [moving, setMoving] = useState(false);
  const [mounted, setMounted] = useState(open);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setMounted(true);
    setMoving(true);
    const timer = setTimeout(() => {
      setMoving(false);
      if (!open) setMounted(false);
    }, EXPAND_MS);
    return () => clearTimeout(timer);
  }, [open]);
  if (!mounted) return null;
  return (
    <Animated.View
      style={
        moving
          ? {
              overflow: "hidden",
              height: progress.interpolate({ inputRange: [0, 1], outputRange: [height, 0] }),
              opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
            }
          : undefined
      }
    >
      <View onLayout={(e) => setHeight(e.nativeEvent.layout.height)}>{children}</View>
    </Animated.View>
  );
}

function Dot({ indicator }: { indicator: WorkspaceIndicator }) {
  const { s, view, pulse } = useCtx();
  const colors = view.theme.colors;
  // Paseo's own sidebar dot colors; `accent` is white on some themes, such as Zinc.
  const color =
    indicator === "needs_input"
      ? colors.statusWarning
      : indicator === "failed"
        ? colors.statusDanger
        : indicator === "attention"
          ? colors.statusSuccess
          : indicator === "done"
            ? colors.foregroundMuted
            : s.runningColor;
  return (
    <Animated.View
      style={[
        s.dot,
        { backgroundColor: color },
        indicator === "running" ? { opacity: pulse } : indicator === "done" ? s.dotIdle : null,
      ]}
    />
  );
}

export function InlineInput({
  value,
  placeholder,
  onSave,
}: {
  value: string;
  placeholder?: string;
  onSave(text: string): void;
}) {
  const { s, view, setEditing } = useCtx();
  const [text, setText] = useState(value);
  const input = useRef<TextInput>(null);
  const done = useRef(false);
  // Focus after a closing Modal has restored focus to its opener.
  useEffect(() => {
    const timer = setTimeout(() => input.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);
  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    setEditing(null);
    const next = text.trim();
    if (commit && next && next !== value) onSave(next);
  };
  return (
    <TextInput
      ref={input}
      selectTextOnFocus
      value={text}
      placeholder={placeholder}
      placeholderTextColor={view.theme.colors.foregroundMuted}
      onChangeText={setText}
      onSubmitEditing={() => finish(true)}
      onKeyPress={(e) => {
        if (e.nativeEvent.key === "Escape") finish(false);
      }}
      onBlur={() => finish(true)}
      style={s.input}
    />
  );
}

interface RowProps {
  item: WorkspaceRef;
  bucket: string;
  agents: number;
  /** Left padding: 24 inside a group, 16 elsewhere, 14 more for a child row. */
  indent: number;
  /** A child row: its parent's key, and whether it is the parent's last child. */
  child?: { parent: string; last: boolean };
}

/** A live row, or its cached copy before live data arrives (open only: no menu, drag or archive). */
export function Row(props: RowProps) {
  const w = useWorkspace(props.item);
  const cached = useCtx().cached?.rows.get(props.item.key) ?? null;
  return w || cached ? <RowBody {...props} w={w} cached={cached} /> : null;
}

function RowBody({
  item,
  w,
  cached,
  bucket,
  agents,
  indent,
  child,
}: RowProps & { w: PluginWorkspaceSnapshot | null; cached: CachedRow | null }) {
  const c = useCtx();
  const { s, view } = c;
  const key = item.key;
  const editing = w !== null && c.editing?.kind === "row" && c.editing.key === key;
  const menu = (at: MenuState["at"]) => {
    if (w) c.openMenu(at, c.rowMenu(w, bucket));
  };
  const { hovered, setHovered } = useHover(c.drag !== null || c.menuOpen);
  // Hover, right-click and drag live on the outer row, so they cover the archive button too.
  // Child rows don't drag; a drop on one lands after its parent's block.
  const ref = useWeb({
    draggable: w !== null && !editing && !child,
    onContextMenu: w ? menu : undefined,
    onHover: setHovered,
    onDragStart: () => {
      if (w) c.dragStart({ kind: "row", key, ref: w.ref, bucket, project: c.canonicalProject(w.project.key) });
    },
    onDragOver: (y, top, height) =>
      c.dragOver(child ? { bucket, key: child.parent, after: true } : { bucket, key, after: y > top + height / 2 }),
    onDrop: c.drop,
    onDragEnd: c.dragEnd,
  });
  const hostBadge = c.hostBadges.get(w?.ref.hostId ?? item.hostId) ?? null;
  const badgeRef = useWeb({ title: hostBadge?.label });
  const selected = view.active.workspace?.key === key;
  // A parent with children draws its "after" line below its last child instead.
  const over =
    c.drag?.kind === "row" && c.over?.bucket === bucket && c.over.key === (child?.parent ?? key) ? c.over.after : null;
  const line = child ? (over && child.last ? true : null) : over && c.childrenOf(key).length ? null : over;
  const title = w ? (w.title ?? w.name) : (cached?.title ?? "");
  const indicator = w?.indicator ?? (cached?.indicator as WorkspaceIndicator);
  // Desktop hover swaps the time for an archive button; touch keeps the time.
  const archive = w !== null && view.layout.platform === "web" && hovered && !editing;
  // A child shows Overnight status only when it is an Overnight supervisor itself.
  const night =
    bucket !== "overnight" || (child && w && w.metadata.group !== "overnight")
      ? null
      : w
        ? overnightStatus(w, agents)
        : { text: cached?.overnightText ?? null, live: cached?.overnightActive === true };
  const time = night?.text ?? ago(w ? (w.lastPromptAt ?? w.createdAt) : (cached?.timeMs ?? 0), c.now);
  return (
    <View
      ref={ref}
      style={[s.row, selected && s.rowSelected, c.drag?.kind === "row" && c.drag.key === key && s.dragging]}
    >
      {hovered && !selected && !editing ? <Hover style={s.hoverRow} /> : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open ${title}`}
        disabled={editing}
        onPress={() => view.navigation.openWorkspace(w?.ref ?? item)}
        onLongPress={view.layout.platform === "web" || !w ? undefined : () => menu(null)}
        style={[s.rowMain, { paddingLeft: indent }, archive && s.rowMainShort]}
      >
        {child ? <View style={[s.branch, { left: indent - 8 }]} /> : null}
        {hostBadge ? (
          <View style={s.lead}>
            <Dot indicator={indicator} />
            <View ref={badgeRef} accessibilityLabel={hostBadge.label}>
              <Icon name={hostBadge.glyph} size={s.hostIconSize} color={hostBadge.color} />
            </View>
          </View>
        ) : (
          <Dot indicator={indicator} />
        )}
        {editing && w ? (
          <InlineInput value={title} onSave={(text) => c.rename(w, text)} />
        ) : (
          <Text numberOfLines={1} style={[s.rowText, (selected || hovered) && s.rowTextSelected]}>
            {title}
          </Text>
        )}
        {archive ? null : (
          <Text style={[s.time, night?.live ? s.timeLive : (selected || hovered) && s.timeActive]}>{time}</Text>
        )}
      </Pressable>
      {/* A sibling of the open Pressable, so archiving never opens the workspace. */}
      {archive && w ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Archive workspace"
          onPress={() => c.requestArchive(w)}
          style={({ hovered: on, pressed }: { hovered?: boolean; pressed: boolean }) => [
            s.archive,
            (on || pressed) && s.archiveActive,
          ]}
        >
          <Icon name="Archive" size={s.archiveIconSize} color={view.theme.colors.foreground} />
        </Pressable>
      ) : null}
      {line === null ? null : (
        <View style={[s.line, { left: child ? indent - 14 : indent }, line ? s.lineAfter : s.lineBefore]} />
      )}
    </View>
  );
}

/**
 * Clean Indented Tree. Top level (Pinned, Overnight) gets a hairline above when not first; groups
 * sit under their project with a left chevron and no hairlines; ungrouped rows close the project.
 */
export function Section({
  bucket,
  items,
  project,
  header,
  agents,
  first,
}: {
  bucket: string;
  items: readonly WorkspaceRef[];
  project: string | null;
  /** Omit for the headerless ungrouped section. */
  header?: { title: string; icon?: string; groupId?: string };
  agents?: ReadonlyMap<string, number>;
  first: boolean;
}) {
  const c = useCtx();
  const { s, view } = c;
  const groupId = header?.groupId;
  const level = project === null ? "top" : groupId ? "group" : "loose";
  const indent = level === "group" ? 24 : 16;
  const renaming = !!groupId && c.editing?.kind === "group" && c.editing.id === groupId;
  const groupMenu = (at: MenuState["at"]) => {
    if (groupId && project) c.openMenu(at, c.groupMenu(project, groupId));
  };
  const sectionRef = useWeb({
    onDragOver: (y, top, height) => c.dragOver({ bucket, key: null, after: y > top + height / 2 }),
    onDrop: c.drop,
  });
  const live = c.cached === null;
  const headerRef = useWeb({
    draggable: !!groupId && !renaming && live,
    onContextMenu: groupId && live ? groupMenu : undefined,
    onDragStart: () => {
      if (groupId && project) c.dragStart({ kind: "group", key: groupId, bucket, project });
    },
    onDragEnd: c.dragEnd,
  });
  const { hovered, hoverProps } = useHover(c.drag !== null || c.menuOpen);
  const dropZone = !header && !items.length;
  if (dropZone && !(c.drag?.kind === "row" && project !== null && canDropRow(c.drag, { bucket, project })))
    return null;
  const overHere = c.over?.bucket === bucket && c.over.key === null;
  const groupLine = c.drag?.kind === "group" && overHere ? c.over?.after : undefined;
  const appendHere = c.drag?.kind === "row" && overHere;
  const collapsed = !!header && c.collapsed.has(bucket);
  const rows = items.flatMap((item) => {
    const children = c.childrenOf(item.key);
    return [item, ...children].map((row, i) => (
      <Row
        key={row.key}
        item={row}
        bucket={bucket}
        agents={agents?.get(`running:${row.key}`) ?? 0}
        indent={i ? indent + 14 : indent}
        child={i ? { parent: item.key, last: i === children.length } : undefined}
      />
    ));
  });
  const title = renaming && groupId && project ? (
    <InlineInput value={header?.title ?? ""} onSave={(name) => c.renameGroup(project, groupId, name)} />
  ) : (
    <Text
      numberOfLines={1}
      style={[
        level === "group" ? [s.groupHeaderText, hovered && s.headerTextHovered] : [s.projectText, hovered && s.projectTextHovered],
      ]}
    >
      {header?.title}
    </Text>
  );
  return (
    <View
      ref={sectionRef}
      style={[
        level === "top" ? [s.topSection, first && s.firstTopSection] : null,
        level === "group" ? (first ? s.firstGroupSection : s.groupSection) : null,
        level === "loose" ? [s.looseSection, !first && s.looseAfterGroups] : null,
        c.drag?.kind === "group" && c.drag.key === groupId && s.dragging,
      ]}
    >
      {level === "top" && !first ? <View style={s.divider} /> : null}
      {header ? (
        <Pressable
          ref={headerRef}
          accessibilityRole="button"
          accessibilityLabel={`Toggle ${header.title}`}
          disabled={renaming}
          onPress={() => c.toggle(bucket)}
          onLongPress={groupId && live && view.layout.platform !== "web" ? () => groupMenu(null) : undefined}
          {...hoverProps}
          style={level === "group" ? s.groupHeader : s.project}
        >
          {level === "group" ? (
            <>
              <Chevron collapsed={collapsed} hovered={hovered} />
              {title}
            </>
          ) : (
            <>
              {header.icon ? (
                <View style={header.icon === "Pin" && s.pinTilt}>
                  <Icon name={header.icon} size={s.iconSize} color={view.theme.colors.foregroundMuted} />
                </View>
              ) : null}
              {title}
              <Chevron collapsed={collapsed} hovered={hovered} faint />
            </>
          )}
        </Pressable>
      ) : null}
      {dropZone ? (
        <View style={[s.dropStrip, appendHere && s.dropStripOver]}>
          <Text style={s.dropStripText}>Drop here to ungroup</Text>
        </View>
      ) : header ? (
        <Collapsible open={!collapsed}>
          <View style={level === "group" && s.groupBody}>
            {items.length ? rows : <Text style={s.empty}>Drop workspaces here</Text>}
          </View>
        </Collapsible>
      ) : (
        rows
      )}
      {appendHere && !dropZone ? <View style={[s.line, s.sectionLineEnd, { left: 8 + indent }]} /> : null}
      {groupLine === undefined ? null : (
        <View style={[s.line, groupLine ? s.sectionLineAfter : s.sectionLineBefore]} />
      )}
    </View>
  );
}

const MENU_MAX_HEIGHT = 320;

export function Menu({
  menu,
  setMenu,
}: {
  menu: MenuState | null;
  setMenu(menu: MenuState | null): void;
}) {
  const { s, view } = useCtx();
  const { width, height } = useWindowDimensions();
  if (!menu) return null;
  const close = () => setMenu(null);
  const menuWidth = 200;
  // Long submenus (say "Nest under…") scroll inside the window.
  const maxHeight = Math.min(MENU_MAX_HEIGHT, height - 8);
  const menuHeight = Math.min(menu.items.length * s.menuItemHeight + 12, maxHeight);
  const place = menu.at
    ? {
        position: "absolute" as const,
        width: menuWidth,
        left: Math.max(4, Math.min(menu.at.x, width - menuWidth - 4)),
        top: Math.max(4, Math.min(menu.at.y, height - menuHeight - 4)),
      }
    : s.sheet;
  return (
    <Modal transparent visible animationType="none" onRequestClose={close}>
      <Pressable
        accessibilityLabel="Close menu"
        style={[s.backdrop, !menu.at && s.backdropCenter]}
        onPress={close}
      >
        <Pressable style={[s.menu, place, { maxHeight }]}>
          <ScrollView
            bounces={false} alwaysBounceVertical={false} overScrollMode="never"
            showsVerticalScrollIndicator={view.layout.platform === "web"}
            showsHorizontalScrollIndicator={false}
          >
            {menu.items.map((item, i) => (
              <MenuRow
                key={i}
                item={item}
                onPress={() => {
                  if (item.submenu) return setMenu({ at: menu.at, items: item.submenu });
                  close();
                  item.onPress?.();
                }}
              />
            ))}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function MenuRow({ item, onPress }: { item: MenuItem; onPress(): void }) {
  const { s } = useCtx();
  const { hovered, hoverProps } = useHover(false);
  return (
    <Pressable accessibilityRole="menuitem" style={s.menuItem} onPress={onPress} {...hoverProps}>
      {({ pressed }) => (
        <>
          {hovered || pressed ? (
            <Hover style={item.danger ? s.hoverDanger : s.hoverMenu} />
          ) : null}
          <Text
            numberOfLines={1}
            style={[s.menuText, item.danger && s.menuDanger, hovered && !item.danger && s.menuTextHovered]}
          >
            {item.submenu ? `${item.label}  ›` : item.label}
          </Text>
        </>
      )}
    </Pressable>
  );
}

export type Styles = ReturnType<typeof makeStyles>;

/**
 * `touch` (iOS and Android) uses native-size touch targets: 44px rows and menu items, 40px top
 * headers, 36px group headers. Desktop and web keep the compact sizes.
 */
export function makeStyles(c: PluginSidebarViewProps["theme"]["colors"], touch = false, compact = touch) {
  const dark = isDark(c.surface0);
  // Paseo's statusDotRunning blue, which stays blue whatever the theme's accent is.
  const runningColor = dark ? "#5caaf6" : "#268ae0";
  const sheet = StyleSheet.create({
    root: { flex: 1 },
    // On compact layouts Paseo floats bottom search/settings/+ controls over the sidebar,
    // without exposing its internal bottom inset to plugins. Reserve matching clearance.
    content: { paddingTop: 8, paddingBottom: compact ? 144 : 16 },
    notice: { color: c.foregroundMuted, fontSize: 12, paddingHorizontal: 18, paddingBottom: 6 },
    // Clean Indented Tree: hairlines only between top-level sections (inset 18px).
    project: {
      cursor: "pointer",
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      height: touch ? 40 : 32,
      paddingHorizontal: 18,
    },
    projectHeader: { flexDirection: "row", alignItems: "center", paddingRight: touch ? 8 : 13 },
    projectToggle: { flex: 1, minWidth: 0, paddingRight: 6 },
    // Per-project "New workspace" button: 22px hover fill on desktop, 36px touch target on mobile.
    plus: touch
      ? { width: 36, height: 36, borderRadius: 8, alignItems: "center", justifyContent: "center", opacity: 0.55 }
      : { cursor: "pointer", width: 22, height: 22, borderRadius: 6, alignItems: "center", justifyContent: "center", opacity: 0.4 },
    plusHidden: { opacity: 0 },
    plusActive: { opacity: 0.95, backgroundColor: dark ? "rgba(255,255,255,0.08)" : c.surface2 },
    projectSection: { marginTop: 8, paddingTop: 12 },
    projectText: { flexShrink: 1, color: c.foreground, opacity: 0.94, fontSize: touch ? 15 : 14, fontWeight: "600" },
    projectTextHovered: { opacity: 1 },
    projectIcon: { width: touch ? 16 : 14, height: touch ? 16 : 14, borderRadius: 3 },
    topSection: { paddingTop: 6, paddingBottom: 8 },
    firstTopSection: { paddingTop: 0 },
    groupSection: { marginTop: touch ? 6 : 12 },
    firstGroupSection: { marginTop: 4 },
    groupBody: { paddingTop: 2 },
    looseSection: { paddingTop: 2 },
    looseAfterGroups: { marginTop: 10 },
    divider: {
      pointerEvents: "none",
      position: "absolute",
      top: 0,
      left: 18,
      right: 18,
      height: 1,
      backgroundColor: dark ? "rgba(255,255,255,0.06)" : c.border,
    },
    newGroup: { flexDirection: "row", marginTop: 12, paddingLeft: 26, paddingRight: 18 },
    groupHeader: {
      cursor: "pointer",
      flexDirection: "row",
      alignItems: "center",
      gap: touch ? 6 : 5,
      height: touch ? 36 : 24,
      paddingLeft: 26,
      paddingRight: 18,
    },
    // Group names render verbatim.
    groupHeaderText: { flexShrink: 1, color: c.foregroundMuted, fontSize: touch ? 13 : 11.5, fontWeight: "600" },
    headerTextHovered: { color: c.foreground, opacity: 0.85 },
    chev: { opacity: 0.6 },
    chevHovered: { opacity: 0.9 },
    chevFaint: { opacity: 0.4 },
    chevFaintHovered: { opacity: 0.9 },
    row: {
      flexDirection: "row",
      alignItems: "center",
      height: touch ? 44 : 28,
      marginHorizontal: 8,
      borderRadius: touch ? 8 : 6,
    },
    rowMain: {
      cursor: "pointer",
      flex: 1,
      minWidth: 0,
      alignSelf: "stretch",
      flexDirection: "row",
      alignItems: "center",
      gap: touch ? 12 : 10,
      paddingRight: touch ? 14 : 10,
    },
    rowMainShort: { paddingRight: 4 },
    // Desktop row-hover archive button, styled like the project header +.
    archive: {
      cursor: "pointer",
      width: 22,
      height: 22,
      marginRight: 5,
      borderRadius: 6,
      alignItems: "center",
      justifyContent: "center",
      opacity: 0.55,
    },
    archiveActive: { opacity: 0.95, backgroundColor: dark ? "rgba(255,255,255,0.08)" : c.surface2 },
    rowSelected: { backgroundColor: dark ? "rgba(255,255,255,0.08)" : c.surface2 },
    rowText: { flex: 1, color: c.foreground, opacity: 0.9, fontSize: touch ? 15 : 14 },
    rowTextSelected: { opacity: 1 },
    // Quiet timestamps that brighten on hover or selection.
    time: dark
      ? { color: "#6b6f7c", fontSize: touch ? 13 : 12, fontVariant: ["tabular-nums"] }
      : { color: c.foregroundMuted, opacity: 0.7, fontSize: touch ? 13 : 12, fontVariant: ["tabular-nums"] },
    timeActive: dark ? { color: "#aeb2be" } : { color: c.foregroundMuted, opacity: 1 },
    dot: touch
      ? { width: 7, height: 7, borderRadius: 3.5, marginHorizontal: 3 }
      : { width: 6, height: 6, borderRadius: 3, marginHorizontal: 3 },
    dotIdle: { opacity: 0.45 },
    // Status dot plus the remote host's icon, spaced evenly between the dot and title.
    lead: { flexDirection: "row", alignItems: "center", gap: touch ? 7 : 6, marginRight: -2 },
    // Child rows: an L from under the parent's dot to the child's dot, ending at the row's middle.
    branch: {
      pointerEvents: "none",
      position: "absolute",
      top: "50%",
      marginTop: -12,
      width: 8,
      height: 12,
      borderLeftWidth: 1,
      borderBottomWidth: 1,
      borderBottomLeftRadius: 3,
      borderColor: dark ? "rgba(255,255,255,0.16)" : c.border,
    },
    timeLive: { color: runningColor, opacity: 1 },
    pinTilt: { transform: [{ rotate: "45deg" }] },
    dragging: { opacity: 0.4 },
    line: { pointerEvents: "none", position: "absolute", left: 6, right: 6, height: 2, borderRadius: 1, backgroundColor: c.accent },
    lineBefore: { top: -1, right: 10 },
    lineAfter: { bottom: -1, right: 10 },
    sectionLineBefore: { top: -5, left: 26, right: 18 },
    sectionLineAfter: { bottom: -5, left: 26, right: 18 },
    sectionLineEnd: { bottom: -1, right: 18 },
    // Project sections sit 8px apart; both lines land on the divider between them.
    projectLineBefore: { top: -1, left: 10, right: 10 },
    projectLineAfter: { bottom: -9, left: 10, right: 10 },
    empty: { color: c.foregroundMuted, fontSize: touch ? 13 : 12, height: touch ? 44 : 28, lineHeight: touch ? 44 : 28, paddingLeft: 46 },
    dropStrip: {
      height: 26,
      marginLeft: 24,
      marginRight: 8,
      marginTop: 2,
      borderRadius: 6,
      borderWidth: 1,
      borderStyle: "dashed",
      borderColor: dark ? "rgba(255,255,255,0.12)" : c.border,
      alignItems: "center",
      justifyContent: "center",
    },
    dropStripOver: { borderColor: c.accent },
    dropStripText: { color: c.foregroundMuted, fontSize: 11.5 },
    input: {
      flex: 1,
      minWidth: 0,
      height: touch ? 32 : 22,
      paddingHorizontal: touch ? 8 : 6,
      borderRadius: touch ? 6 : 5,
      borderWidth: 1,
      borderColor: c.accent,
      backgroundColor: c.surface0,
      color: c.foreground,
      fontSize: touch ? 15 : 13.5,
    },
    backdrop: { flex: 1 },
    backdropCenter: { justifyContent: "center", alignItems: "center", padding: 24 },
    dim: { backgroundColor: "rgba(0,0,0,0.45)" },
    dialog: {
      width: "100%",
      maxWidth: 380,
      padding: touch ? 20 : 18,
      gap: 8,
      backgroundColor: c.surface2,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 12,
      ...menuShadow,
    },
    dialogTitle: { color: c.foreground, fontSize: touch ? 17 : 15, fontWeight: "600" },
    dialogBody: { color: c.foreground, opacity: 0.85, fontSize: touch ? 15 : 13.5, lineHeight: touch ? 21 : 19 },
    dialogNote: { color: c.foregroundMuted, fontSize: touch ? 13.5 : 12.5 },
    dialogButtons: { flexDirection: "row", justifyContent: "flex-end", gap: 8, marginTop: 10 },
    button: {
      cursor: "pointer",
      height: touch ? 44 : 30,
      paddingHorizontal: touch ? 18 : 12,
      borderRadius: touch ? 8 : 6,
      alignItems: "center",
      justifyContent: "center",
    },
    buttonCancel: { borderWidth: 1, borderColor: c.border },
    buttonDanger: { backgroundColor: c.statusDanger },
    buttonPressed: { opacity: 0.8 },
    buttonCancelText: { color: c.foreground, fontSize: touch ? 15 : 13, fontWeight: "500" },
    buttonDangerText: { color: "#ffffff", fontSize: touch ? 15 : 13, fontWeight: "600" },
    sheet: { width: "100%", maxWidth: 320 },
    menu: {
      maxHeight: MENU_MAX_HEIGHT,
      padding: 5,
      backgroundColor: c.surface2,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      ...menuShadow,
    },
    menuItem: touch
      ? { minHeight: 44, justifyContent: "center", paddingHorizontal: 14, paddingVertical: 10, borderRadius: 7 }
      : { cursor: "pointer", height: 28, justifyContent: "center", paddingHorizontal: 10, borderRadius: 5 },
    menuTextHovered: { opacity: 1 },
    // Hover tints sit under the content; selected rows keep their stronger fill.
    hover: {
      ...StyleSheet.absoluteFillObject,
      pointerEvents: "none",
      backgroundColor: dark ? "#ffffff" : c.foreground,
      opacity: 0.04,
    },
    hoverRow: { borderRadius: touch ? 8 : 6, opacity: dark ? 0.045 : 0.04 },
    hoverMenu: { borderRadius: touch ? 7 : 5, opacity: 0.08 },
    hoverDanger: { borderRadius: touch ? 7 : 5, backgroundColor: c.statusDanger, opacity: 0.14 },
    menuText: { color: c.foreground, opacity: 0.9, fontSize: touch ? 15 : 13 },
    menuDanger: { color: c.statusDanger },
  });
  return Object.assign(sheet, { runningColor, iconSize: touch ? 16 : 14, chevronSize: touch ? 12 : 10, plusIconSize: touch ? 18 : 15, archiveIconSize: 13.5, hostIconSize: touch ? 13 : 12, menuItemHeight: touch ? 44 : 28 });
}
