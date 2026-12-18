import { test } from "node:test";
import assert from "node:assert/strict";
import { hostColor, hostGlyph, isDark, loopbackServerId, parseRegistry, readRuntimeMachineKinds, remoteHostBadges } from "./host-badge.ts";

const MUTED = "#888888";
const json = (hosts: unknown) => JSON.stringify(hosts);
const tcp = (endpoint: string) => ({ type: "directTcp", endpoint });
const badges = (
  registry: unknown,
  opts: { hosts?: { serverId: string; label: string }[]; desktop?: string | null; pending?: boolean; dark?: boolean } = {},
) =>
  remoteHostBadges({
    hosts: opts.hosts ?? [],
    registry: parseRegistry(json(registry)),
    desktopServerId: opts.desktop ?? null,
    pending: opts.pending,
    dark: opts.dark ?? true,
    muted: MUTED,
  });

test("a saved host registry parses into profiles", () => {
  const raw = json([
    {
      serverId: "mac",
      label: "MacBook",
      appearance: { color: "violet", icon: "laptop", badgeDisplay: "icon" },
      connections: [{ type: "directSocket", endpoint: "/tmp/paseo.sock" }],
    },
    { serverId: "box", connections: [{ type: "relay", endpoint: "relay.example.com" }] },
  ]);
  assert.deepEqual(parseRegistry(raw), [
    { serverId: "mac", label: "MacBook", color: "violet", icon: "laptop", loopback: true },
    { serverId: "box", label: null, color: null, icon: null, loopback: false },
  ]);
});

test("partial and odd entries keep what they can; entries without a server id are dropped", () => {
  const raw = json([
    { serverId: "a", appearance: { icon: null } },
    { serverId: "b", appearance: "violet", connections: "nope", label: 7 },
    { label: "no id" },
    { serverId: "" },
    null,
    "c",
  ]);
  assert.deepEqual(parseRegistry(raw), [
    { serverId: "a", label: null, color: null, icon: null, loopback: false },
    { serverId: "b", label: null, color: null, icon: null, loopback: false },
  ]);
});

test("missing or malformed registry JSON reads as no hosts", () => {
  assert.deepEqual(parseRegistry(null), []);
  assert.deepEqual(parseRegistry(undefined), []);
  assert.deepEqual(parseRegistry(""), []);
  assert.deepEqual(parseRegistry("{not json"), []);
  assert.deepEqual(parseRegistry(json({ serverId: "a" })), []);
  assert.deepEqual(parseRegistry("null"), []);
});

test("a local socket, local pipe or loopback TCP connection marks this machine", () => {
  const local = (connections: unknown[]) =>
    loopbackServerId(parseRegistry(json([{ serverId: "here", connections }, { serverId: "there", connections: [tcp("10.0.0.5:6767")] }])));
  assert.equal(local([{ type: "directSocket", endpoint: "/Users/me/.paseo/paseo.sock" }]), "here");
  assert.equal(local([{ type: "directPipe", endpoint: "\\\\.\\pipe\\paseo" }]), "here");
  const loopback = [
    "localhost",
    "localhost:6767",
    "LOCALHOST:6767",
    "paseo.localhost:6767",
    "a.b.localhost",
    "127.0.0.1",
    "127.0.0.1:6767",
    "127.0.0.2:6767",
    "127.255.255.255",
    "[::1]",
    "[::1]:6767",
    "::1",
  ];
  for (const endpoint of loopback) assert.equal(local([tcp(endpoint)]), "here", endpoint);
  const remote = [
    "10.0.0.5:6767",
    "localhost.example.com",
    "my-localhost:1",
    ".localhost",
    "127.0.0.256",
    "127.0.0",
    "127.0.0.1.5",
    "128.0.0.1",
    "1127.0.0.1",
    "[::2]",
    "::2",
  ];
  for (const endpoint of remote) assert.equal(local([tcp(endpoint)]), null, endpoint);
  assert.equal(local([{ type: "relay", endpoint: "localhost:6767" }]), null);
});

test("two hosts with local connections are ambiguous, so neither is this machine", () => {
  const registry = parseRegistry(json([
    { serverId: "a", connections: [tcp("localhost:6767")] },
    { serverId: "b", connections: [{ type: "directSocket", endpoint: "/tmp/b.sock" }] },
    { serverId: "c", connections: [tcp("10.0.0.5:6767")] },
  ]));
  assert.equal(loopbackServerId(registry), null);
  assert.equal(remoteHostBadges({ hosts: [], registry, desktopServerId: null, dark: true, muted: MUTED }).size, 0);
});

test("only other machines get a badge; this machine's rows stay plain", () => {
  const map = badges([
    { serverId: "mac", connections: [tcp("127.0.0.1:6767")] },
    { serverId: "box", label: "Build box", appearance: { icon: "workstation", color: "teal" } },
  ]);
  assert.deepEqual([...map.keys()], ["box"]);
  assert.deepEqual(map.get("box"), { glyph: "PcCase", color: "#6cacab", label: "Build box" });
});

test("Paseo Desktop's daemon id names this machine, over the local-connection guess", () => {
  const registry = [
    { serverId: "mac", connections: [tcp("localhost:6767")] },
    { serverId: "box" },
  ];
  // The loopback entry is really a tunnel to the box; the desktop knows better.
  assert.deepEqual([...badges(registry, { desktop: "box" }).keys()], ["mac"]);
  // Desktop pending or empty: the unambiguous local connection stands in.
  assert.deepEqual([...badges(registry, { desktop: null }).keys()], ["box"]);
  assert.deepEqual([...badges(registry, { desktop: "" }).keys()], ["box"]);
  // Desktop answers even when nothing in the registry connects locally.
  assert.deepEqual([...badges([{ serverId: "mac" }, { serverId: "box" }], { desktop: "mac" }).keys()], ["box"]);
});

test("no badges while Paseo Desktop is still being asked, even with a local connection saved", () => {
  const registry = [{ serverId: "mac", connections: [tcp("localhost:6767")] }, { serverId: "box" }];
  assert.equal(badges(registry, { pending: true }).size, 0);
  assert.equal(badges(registry, { pending: true, desktop: "mac" }).size, 0);
  // Settled without an id (failed or empty answer): the local connection stands in.
  assert.deepEqual([...badges(registry, { pending: false }).keys()], ["box"]);
});

test("no badges when this machine is unknown or only one machine is known", () => {
  assert.equal(badges([{ serverId: "mac" }, { serverId: "box" }]).size, 0);
  assert.equal(badges([{ serverId: "mac", connections: [tcp("localhost")] }]).size, 0);
  assert.equal(badges([], { desktop: "mac", hosts: [{ serverId: "mac", label: "Mac" }] }).size, 0);
  // The same host from both sources still counts once.
  assert.equal(badges([{ serverId: "mac" }], { desktop: "mac", hosts: [{ serverId: "mac", label: "Mac" }] }).size, 0);
});

test("a host Paseo lists but has not saved yet gets the default badge", () => {
  const map = badges([{ serverId: "mac", appearance: { icon: "laptop" } }], {
    desktop: "mac",
    hosts: [{ serverId: "mac", label: "Mac" }, { serverId: "pi", label: "Raspberry" }],
  });
  assert.deepEqual([...map.keys()], ["pi"]);
  assert.deepEqual(map.get("pi"), { glyph: "Server", color: MUTED, label: "Raspberry" });
});

test("labels come from Paseo's live host, then the saved profile, then the id", () => {
  const registry = [{ serverId: "mac" }, { serverId: "a", label: "Saved A" }, { serverId: "b" }, { serverId: "c", label: "Saved C" }];
  const map = badges(registry, { desktop: "mac", hosts: [{ serverId: "a", label: "Live A" }, { serverId: "c", label: "" }] });
  assert.equal(map.get("a")?.label, "Live A");
  assert.equal(map.get("b")?.label, "b");
  assert.equal(map.get("c")?.label, "Saved C");
});

test("every Paseo host icon maps to its glyph; unset and unknown draw a server", () => {
  const expected = {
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
  for (const [icon, glyph] of Object.entries(expected)) assert.equal(hostGlyph(icon), glyph, icon);
  for (const icon of [null, undefined, "", "toaster", "toString", "__proto__"]) assert.equal(hostGlyph(icon), "Server", String(icon));
  // Auto icon falls back to detected machine kind before "Server"; explicit icon still wins.
  assert.equal(hostGlyph(null, "cloud"), "Cloud");
  assert.equal(hostGlyph("terminal", "cloud"), "Terminal");
  assert.equal(hostGlyph("unknown", "laptop"), "Laptop");
  assert.equal(hostGlyph(null, "unknown"), "Server");
  const kinds = readRuntimeMachineKinds({
    getHosts: () => [{ serverId: "mac" }, { serverId: "box" }],
    getClient: (id) => ({
      getLastServerInfoMessage: () => (id === "box" ? { machineKind: "cloud" } : { machineKind: "laptop" }),
    }),
  });
  assert.equal(kinds.get("box"), "cloud");
  assert.equal(kinds.get("mac"), "laptop");
  const autoMap = remoteHostBadges({
    hosts: [{ serverId: "mac", label: "Mac" }, { serverId: "box", label: "joan-dev-box" }],
    registry: parseRegistry(JSON.stringify([{ serverId: "mac" }, { serverId: "box", appearance: { color: "none" } }])),
    desktopServerId: "mac",
    machineKinds: kinds,
    dark: true,
    muted: MUTED,
  });
  assert.equal(autoMap.get("box")?.glyph, "Cloud");
});

const phone = (hosts: { serverId: string; label: string }[], registry: unknown[]) =>
  remoteHostBadges({
    hosts,
    registry: parseRegistry(json(registry)),
    desktopServerId: null,
    noLocalHost: true,
    dark: true,
    muted: MUTED,
  });

test("on a phone every host is another machine, so all of them get a badge", () => {
  const map = phone([{ serverId: "mac", label: "MacBook" }, { serverId: "box", label: "joan-dev-box" }], []);
  assert.deepEqual(Object.fromEntries(map), {
    mac: { glyph: "Server", color: MUTED, label: "MacBook" },
    box: { glyph: "Server", color: MUTED, label: "joan-dev-box" },
  });
  // A saved loopback host is the desktop's own entry, not the phone: it still gets a badge.
  const saved = phone([], [{ serverId: "mac", connections: [tcp("localhost:6767")] }, { serverId: "box" }]);
  assert.deepEqual([...saved.keys()], ["mac", "box"]);
});

test("on a phone with a single host there are no badges", () => {
  assert.equal(phone([{ serverId: "mac", label: "MacBook" }], []).size, 0);
  assert.equal(phone([{ serverId: "mac", label: "MacBook" }], [{ serverId: "mac", appearance: { icon: "cloud" } }]).size, 0);
});

test("on a phone saved icons and colors apply; unset ones fall back to Server and muted", () => {
  const map = phone(
    [{ serverId: "mac", label: "MacBook" }, { serverId: "box", label: "joan-dev-box" }, { serverId: "pi", label: "Pi" }],
    [{ serverId: "mac", appearance: { icon: "laptop", color: "violet" } }, { serverId: "box", appearance: { color: "teal" } }],
  );
  assert.deepEqual(map.get("mac"), { glyph: "Laptop", color: "#a392d5", label: "MacBook" });
  assert.deepEqual(map.get("box"), { glyph: "Server", color: "#6cacab", label: "joan-dev-box" });
  assert.deepEqual(map.get("pi"), { glyph: "Server", color: MUTED, label: "Pi" });
});

test("host colors follow Paseo's palette for dark and light themes", () => {
  const dark = { violet: "#a392d5", sky: "#6aa6ce", emerald: "#6cae96", orange: "#cc8f64", pink: "#d87da3", indigo: "#9299d5", teal: "#6cacab", red: "#d88381", amber: "#b29d64", blue: "#7ba1d5" };
  const light = { violet: "#6d49b5", sky: "#3d6985", emerald: "#3e6e5d", orange: "#845838", pink: "#974168", indigo: "#5251c2", teal: "#3e6d6c", red: "#9c4243", amber: "#716239", blue: "#39649e" };
  for (const [color, hex] of Object.entries(dark)) assert.equal(hostColor(color, true, MUTED), hex, color);
  for (const [color, hex] of Object.entries(light)) assert.equal(hostColor(color, false, MUTED), hex, color);
  for (const color of ["none", null, undefined, "", "chartreuse", "constructor"]) {
    assert.equal(hostColor(color, true, MUTED), MUTED, String(color));
    assert.equal(hostColor(color, false, MUTED), MUTED, String(color));
  }
  // The badge uses the theme's palette.
  const registry = [{ serverId: "mac" }, { serverId: "box", appearance: { color: "violet" } }];
  assert.equal(badges(registry, { desktop: "mac", dark: false }).get("box")?.color, "#6d49b5");
  assert.equal(badges(registry, { desktop: "mac", dark: true }).get("box")?.color, "#a392d5");
});

test("theme darkness reads from the base surface", () => {
  assert.equal(isDark("#0b0b0f"), true);
  assert.equal(isDark("#ffffff"), false);
  assert.equal(isDark("rgb(250, 250, 250)"), false);
  assert.equal(isDark("rgb(20, 20, 24)"), true);
});
