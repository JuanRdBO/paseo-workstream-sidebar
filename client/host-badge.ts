// Remote host badges: which machine a row lives on, in the icon and color set in Paseo's host
// settings. Pure helpers with no React Native, so `node --test` can load them.

/** Paseo's saved host profiles (JSON array) in localStorage on web and desktop. */
export const REGISTRY_KEY = "@paseo:daemon-registry";

export interface RegistryHost {
  serverId: string;
  label: string | null;
  color: string | null;
  icon: string | null;
  /** Reached through a local socket or pipe, or TCP on loopback: this machine. */
  loopback: boolean;
}
export interface RemoteHostBadge {
  glyph: string;
  color: string;
  label: string;
}

// Paseo's host icon keys mapped to Lucide names; unset or unknown keys draw "Server".
const GLYPHS: Record<string, string> = {
  server: "Server",
  laptop: "Laptop",
  desktop: "Monitor",
  mini: "Computer",
  workstation: "PcCase",
  cloud: "Cloud",
  container: "Container",
  board: "Cpu",
  terminal: "Terminal",
};
// Paseo's identityForeground palette.
const DARK: Record<string, string> = {
  violet: "#a392d5",
  sky: "#6aa6ce",
  emerald: "#6cae96",
  orange: "#cc8f64",
  pink: "#d87da3",
  indigo: "#9299d5",
  teal: "#6cacab",
  red: "#d88381",
  amber: "#b29d64",
  blue: "#7ba1d5",
};
const LIGHT: Record<string, string> = {
  violet: "#6d49b5",
  sky: "#3d6985",
  emerald: "#3e6e5d",
  orange: "#845838",
  pink: "#974168",
  indigo: "#5251c2",
  teal: "#3e6d6c",
  red: "#9c4243",
  amber: "#716239",
  blue: "#39649e",
};

const validGlyph = (icon: string | null | undefined) => {
  const key = icon?.trim();
  return key && Object.hasOwn(GLYPHS, key) ? GLYPHS[key]! : null;
};
/** Chosen icon, else the host's detected machine kind, else "Server". */
export const hostGlyph = (icon: string | null | undefined, detectedMachineKind?: string | null) =>
  validGlyph(icon) ?? validGlyph(detectedMachineKind) ?? "Server";

/** Minimal view of Paseo's in-memory host runtime store (machine kinds and project removal). */
export interface PaseoHostRuntimeStoreLike {
  getHosts?(): readonly { serverId?: unknown }[];
  getClient?(serverId: string):
    | {
        getLastServerInfoMessage?(): { machineKind?: unknown } | null;
        /** Rejects when the daemon refuses. */
        removeProject?(projectId: string): Promise<{ removedWorkspaceIds?: string[] } | void>;
      }
    | null
    | undefined;
  subscribeHostList?(listener: () => void): (() => void) | void;
  subscribeAll?(listener: () => void): (() => void) | void;
}

export function getHostRuntimeStore(): PaseoHostRuntimeStoreLike | null {
  try {
    const store = (globalThis as { __paseoHostRuntimeStore?: PaseoHostRuntimeStoreLike }).__paseoHostRuntimeStore;
    return store && typeof store === "object" ? store : null;
  } catch {
    return null;
  }
}

/** Auto-detected machine kinds ("cloud", "laptop", ...) from Paseo's live host connections. */
export function readRuntimeMachineKinds(store = getHostRuntimeStore()): Map<string, string> {
  const kinds = new Map<string, string>();
  try {
    const hosts = store?.getHosts?.();
    if (!Array.isArray(hosts) || typeof store?.getClient !== "function") return kinds;
    for (const host of hosts) {
      if (typeof host?.serverId !== "string" || !host.serverId) continue;
      const kind = store.getClient(host.serverId)?.getLastServerInfoMessage?.()?.machineKind;
      if (typeof kind === "string" && kind.trim()) kinds.set(host.serverId, kind.trim());
    }
  } catch {
    // Graceful fallback if Paseo internals change.
  }
  return kinds;
}
/** "none", unset and unknown colors use the theme's muted foreground. */
export const hostColor = (color: string | null | undefined, dark: boolean, muted: string) => {
  const palette = dark ? DARK : LIGHT;
  return color && Object.hasOwn(palette, color) ? palette[color]! : muted;
};

/** Theme has no appearance flag; read it from the base surface (hex or rgb). */
export function isDark(color: string): boolean {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(color);
  const rgb = hex ? hex.slice(1).map((v) => parseInt(v, 16)) : color.match(/\d+(\.\d+)?/g)?.slice(0, 3).map(Number);
  if (!rgb || rgb.length < 3) return true;
  const [r = 0, g = 0, b = 0] = rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
}

const str = (value: unknown) => (typeof value === "string" && value ? value : null);
/** Paseo's loopback rule: localhost, *.localhost, 127.x.x.x and ::1, with an optional port. */
function isLoopback(endpoint: string): boolean {
  if (endpoint === "::1") return true;
  const host = endpoint.replace(/:\d+$/, "").toLowerCase();
  if (host === "[::1]" || /^([a-z0-9-]+\.)*localhost$/.test(host)) return true;
  const octets = host.split(".");
  return octets.length === 4 && octets[0] === "127" && octets.every((o) => /^\d{1,3}$/.test(o) && Number(o) <= 255);
}
const isLocalConnection = (c: unknown) => {
  if (!c || typeof c !== "object") return false;
  const { type, endpoint } = c as { type?: unknown; endpoint?: unknown };
  if (type === "directSocket" || type === "directPipe") return true;
  return type === "directTcp" && typeof endpoint === "string" && isLoopback(endpoint);
};

/** Host profiles from the raw registry string; empty for missing or malformed JSON. Never throws. */
export function parseRegistry(raw: string | null | undefined): RegistryHost[] {
  let list: unknown;
  try {
    list = raw ? JSON.parse(raw) : null;
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry): RegistryHost[] => {
    const serverId = str(entry?.serverId);
    if (!serverId) return [];
    const appearance = entry.appearance && typeof entry.appearance === "object" ? entry.appearance : {};
    return [
      {
        serverId,
        label: str(entry.label),
        color: str(appearance.color),
        icon: str(appearance.icon),
        loopback: Array.isArray(entry.connections) && entry.connections.some(isLocalConnection),
      },
    ];
  });
}

/** This machine's host when exactly one saved host connects locally; null when none or ambiguous. */
export function loopbackServerId(registry: readonly RegistryHost[]): string | null {
  const local = registry.filter((host) => host.loopback);
  return local.length === 1 ? local[0]!.serverId : null;
}

/**
 * A badge for every host but this machine. Paseo Desktop's daemon id names this machine; until it
 * answers (and on web) a single saved host with a local connection does. Empty while the desktop
 * is still being asked (`pending`), when this machine is unknown, or when only one host is known,
 * so local rows are never marked by mistake. With `noLocalHost` (iOS and Android: no daemon runs
 * on the phone) every host is another machine, as in Paseo's own mobile sidebar.
 */
export function remoteHostBadges(input: {
  hosts: readonly { serverId: string; label: string }[];
  registry: readonly RegistryHost[];
  desktopServerId: string | null;
  machineKinds?: ReadonlyMap<string, string>;
  pending?: boolean;
  noLocalHost?: boolean;
  dark: boolean;
  muted: string;
}): Map<string, RemoteHostBadge> {
  const badges = new Map<string, RemoteHostBadge>();
  const local = input.noLocalHost ? null : input.desktopServerId || loopbackServerId(input.registry);
  const ids = new Set([...input.hosts.map((h) => h.serverId), ...input.registry.map((h) => h.serverId)]);
  if (input.pending || ids.size < 2 || (!local && !input.noLocalHost)) return badges;
  for (const id of ids) {
    if (id === local) continue;
    const saved = input.registry.find((h) => h.serverId === id);
    badges.set(id, {
      glyph: hostGlyph(saved?.icon, input.machineKinds?.get(id)),
      color: hostColor(saved?.color, input.dark, input.muted),
      label: input.hosts.find((h) => h.serverId === id)?.label || saved?.label || id,
    });
  }
  return badges;
}
