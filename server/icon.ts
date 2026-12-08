/// <reference types="node" />
// Port of Paseo 0.20.1 server/utils/project-icon.js and project-custom-icon.js, so every project
// resolves to the same icon as the native sidebar. Keep in step with Paseo when it changes.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { extname, join, sep } from "node:path";

type Icon = { data: string; mimeType: string };
type Size = { width: number; height: number } | null;

const ICON_PATTERNS = [
  "favicon.svg", "favicon.png", "favicon-*.svg", "favicon-*.png", "favico.svg", "favico.png",
  "icon.svg", "icon.png", "app-icon.svg", "app-icon.png", "apple-touch-icon.png",
  "apple-touch-icon-*.png", "icon-*.png", "android-chrome-*.png", "safari-pinned-tab.svg",
  "mstile-*.png", "logo.svg", "logo.png", "favicon.ico", "favico.ico",
].map((pattern) => new RegExp(`^${pattern.replace(/\./g, "\\.").replace(/\*/g, ".*")}$`));
const PRIORITY_DIRS = ["public", "static", "priv/static", "assets", "images", "img"];
const MONOREPO_DIRS = ["packages", "apps"];
const IGNORED_DIRS = new Set([
  ".git", "node_modules", "dist", "build", ".next", ".nuxt", ".output", "coverage", ".cache",
  "vendor", "src", "lib", "test", "tests", "__tests__",
]);
const MAX_ICON_SIZE = 32 * 1024;
const MAX_CUSTOM_ICON_SIZE = 512 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MIME_BY_EXT: Record<string, string> = {
  ".ico": "image/x-icon", ".png": "image/png", ".svg": "image/svg+xml", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
};

function jpegSize(b: Buffer): Size {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let offset = 2;
  while (offset < b.length - 8) {
    if (b[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = b[offset + 1] ?? 0;
    if (marker >= 0xc0 && marker <= 0xc2)
      return { width: b.readUInt16BE(offset + 7), height: b.readUInt16BE(offset + 5) };
    offset += 2 + b.readUInt16BE(offset + 2);
  }
  return null;
}

function webpSize(b: Buffer): Size {
  if (b.length < 30 || b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WEBP")
    return null;
  const chunk = b.toString("ascii", 12, 16);
  if (chunk === "VP8 ")
    return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  if (chunk === "VP8L") {
    const bits = b.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
}

function imageSize(b: Buffer, mimeType: string): Size {
  switch (mimeType) {
    case "image/png":
      return b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
        ? { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
        : null;
    case "image/jpeg":
      return jpegSize(b);
    case "image/gif":
      return b.length >= 10 && b.toString("ascii", 0, 3) === "GIF"
        ? { width: b.readUInt16LE(6), height: b.readUInt16LE(8) }
        : null;
    case "image/webp":
      return webpSize(b);
    case "image/x-icon":
    case "image/svg+xml":
      return { width: 1, height: 1 };
    default:
      return null;
  }
}

/** Magic-byte mime type. `custom` applies the stricter checks Paseo uses for uploaded icons. */
function sniff(b: Buffer, custom: boolean): string | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(PNG)) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  const gif = b.toString("ascii", 0, 6);
  if (custom ? gif === "GIF87a" || gif === "GIF89a" : b.length >= 6 && gif.startsWith("GIF"))
    return "image/gif";
  if (b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP")
    return "image/webp";
  if (b.length >= (custom ? 22 : 6) && b.readUInt16LE(0) === 0 && b.readUInt16LE(2) === 1 && b.readUInt16LE(4) > 0)
    return "image/x-icon";
  return null;
}

/** Largest PNG frame inside an ICO, which native clients can decode. */
function icoPngFrame(b: Buffer): Buffer | null {
  if (b.length < 6 || b.readUInt16LE(0) !== 0 || b.readUInt16LE(2) !== 1) return null;
  let best: Buffer | null = null;
  let bestWidth = -1;
  for (let i = 0; i < b.readUInt16LE(4); i++) {
    const entry = 6 + i * 16;
    if (entry + 16 > b.length) break;
    const width = b[entry] === 0 ? 256 : (b[entry] ?? 0);
    const size = b.readUInt32LE(entry + 8);
    const offset = b.readUInt32LE(entry + 12);
    if (offset + size > b.length) continue;
    const frame = b.subarray(offset, offset + size);
    if (frame.length >= 8 && frame.subarray(0, 8).equals(PNG) && width > bestWidth) {
      best = frame;
      bestWidth = width;
    }
  }
  return best;
}

/** Never follows symlinks, so the search cannot wander outside the project folder. */
const isKind = (path: string, dir: boolean) =>
  lstat(path).then((s) => !s.isSymbolicLink() && (dir ? s.isDirectory() : s.isFile()), () => false);
const list = (dir: string) => readdir(dir).catch(() => null);
/** First non-null result in input order; the lookups run in parallel like Paseo's. */
const first = async (results: Promise<string | null>[]) =>
  (await Promise.all(results)).find((result) => result !== null) ?? null;
const inDirs = (dirs: string[], search: (dir: string) => Promise<string | null>) =>
  first(dirs.map(async (dir) => ((await isKind(dir, true)) ? search(dir) : null)));

async function iconInDir(dir: string): Promise<string | null> {
  const entries = await list(dir);
  if (!entries) return null;
  const candidates = ICON_PATTERNS.flatMap((pattern) =>
    entries.filter((entry) => pattern.test(entry)).map((entry) => join(dir, entry)),
  );
  for (const candidate of candidates) if (await isKind(candidate, false)) return candidate;
  return null;
}

async function searchRecursively(dir: string, maxDepth: number, depth = 0): Promise<string | null> {
  if (depth > maxDepth) return null;
  const found = await iconInDir(dir);
  if (found) return found;
  const entries = (await list(dir)) ?? [];
  return inDirs(
    entries.filter((entry) => !IGNORED_DIRS.has(entry)).map((entry) => join(dir, entry)),
    (child) => searchRecursively(child, maxDepth, depth + 1),
  );
}

const searchPriorityDirs = (base: string, depth: number) =>
  inDirs(PRIORITY_DIRS.map((dir) => join(base, dir)), (dir) => searchRecursively(dir, depth));

async function findProjectIcon(root: string, maxDepth = 3): Promise<string | null> {
  const priority = await searchPriorityDirs(root, maxDepth - 1);
  if (priority) return priority;
  const monorepo = await first(
    MONOREPO_DIRS.map(async (monoDir) => {
      const base = join(root, monoDir);
      const packages = await list(base);
      if (!packages) return null;
      return inDirs(
        packages.map((name) => join(base, name)),
        async (pkg) => (await searchPriorityDirs(pkg, maxDepth - 1)) ?? iconInDir(pkg),
      );
    }),
  );
  return monorepo ?? iconInDir(root);
}

/** SVG is text, so check it looks like one: optional BOM and whitespace, then `<svg` or `<?xml`. */
const looksLikeSvg = (b: Buffer) => /^\uFEFF?\s*<(svg|\?xml)/i.test(b.toString("utf8", 0, 512));

async function automaticIcon(root: string): Promise<Icon | null> {
  const found = await findProjectIcon(root);
  if (!found) return null;
  try {
    // Belt and braces on top of the symlink-free search: the file must resolve inside the root.
    const path = await realpath(found);
    if (!path.startsWith((await realpath(root)) + sep)) return null;
    if ((await stat(path)).size > MAX_ICON_SIZE) return null;
    let buffer: Buffer = await readFile(path);
    const ext = extname(path).toLowerCase();
    const sniffed = sniff(buffer, false);
    if (ext === ".svg" && !looksLikeSvg(buffer)) return null;
    if (ext === ".ico" && !sniffed) return null;
    let mimeType = sniffed ?? MIME_BY_EXT[ext] ?? "application/octet-stream";
    const frame = mimeType === "image/x-icon" ? icoPngFrame(buffer) : null;
    if (frame) {
      buffer = frame;
      mimeType = "image/png";
    }
    const size = imageSize(buffer, mimeType);
    return size && size.width === size.height ? { data: buffer.toString("base64"), mimeType } : null;
  } catch {
    return null;
  }
}

function customIcon(buffer: Buffer): Icon | null {
  if (buffer.length === 0 || buffer.length > MAX_CUSTOM_ICON_SIZE) return null;
  const mimeType = sniff(buffer, true);
  const size = mimeType ? imageSize(buffer, mimeType) : null;
  if (!mimeType || !size || size.width <= 0 || size.width !== size.height || size.width > 1024) return null;
  return { data: buffer.toString("base64"), mimeType };
}

/**
 * Native clients cannot draw SVG, so on request the daemon turns an SVG icon into a 64px PNG with
 * the first system tool that works (`rsvg-convert` from librsvg, then `resvg`). Each tool runs without a shell, with a timeout, on a private
 * temp copy. Results are cached by SVG hash. With no tool, the SVG comes back unchanged.
 */
const RASTER_SIZE = "64";
const RASTER_TIMEOUT_MS = 3000;
const RASTER_CACHE_LIMIT = 64;
const rasterCache = new Map<string, Icon>();

const run = (file: string, args: string[]) =>
  new Promise<boolean>((resolve) =>
    execFile(file, args, { timeout: RASTER_TIMEOUT_MS, windowsHide: true }, (error) => resolve(!error)),
  );

async function rasterizeSvg(svg: Buffer): Promise<Buffer | null> {
  const dir = await mkdtemp(join(tmpdir(), "paseo-icon-"));
  try {
    const input = join(dir, "icon.svg");
    const output = join(dir, "icon.png");
    await writeFile(input, svg);
    // No qlmanage: it draws the SVG at its own tiny size on an opaque white square.
    const attempts: [string, string[]][] = [
      ["rsvg-convert", ["-w", RASTER_SIZE, "-h", RASTER_SIZE, "-f", "png", "-o", output, input]],
      ["resvg", ["-w", RASTER_SIZE, "-h", RASTER_SIZE, input, output]],
    ];
    for (const [tool, args] of attempts) {
      if (!(await run(tool, args))) continue;
      const png = await readFile(output).catch(() => null);
      if (png && sniff(png, true) === "image/png") return png;
    }
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function asPng(icon: Icon): Promise<Icon> {
  const key = createHash("sha256").update(icon.data).digest("hex");
  const cached = rasterCache.get(key);
  if (cached) return cached;
  const png = await rasterizeSvg(Buffer.from(icon.data, "base64")).catch(() => null);
  const result = png ? { data: png.toString("base64"), mimeType: "image/png" } : icon;
  if (rasterCache.size >= RASTER_CACHE_LIMIT) rasterCache.delete(rasterCache.keys().next().value!);
  rasterCache.set(key, result);
  return result;
}

type ProjectRecord = { projectId: string; rootPath: string; customIconRevision?: string | null };

/**
 * Resolves the icon from Paseo's own project registry, so the client only names a project and never
 * a filesystem path. Unknown projects get no icon. Like Paseo, a custom revision means the custom
 * file or nothing; otherwise the icon is searched for under the registered root.
 */
export async function readProjectIcon(projectId: string, rasterize = false): Promise<Icon | null> {
  const icon = await resolveProjectIcon(projectId);
  return rasterize && icon?.mimeType === "image/svg+xml" ? asPng(icon) : icon;
}

async function resolveProjectIcon(projectId: string): Promise<Icon | null> {
  const home = process.env.PASEO_HOME ?? join(homedir(), ".paseo");
  const projects: ProjectRecord[] = await readFile(join(home, "projects", "projects.json"), "utf8")
    .then((text) => JSON.parse(text))
    .catch(() => []);
  const project = Array.isArray(projects) ? projects.find((p) => p?.projectId === projectId) : undefined;
  if (!project || typeof project.rootPath !== "string") return null;
  if (!project.customIconRevision) return automaticIcon(project.rootPath);
  const key = createHash("sha256").update(projectId).digest("hex");
  const custom = await readFile(join(home, "projects", "icons", `${key}.bin`)).catch(() => null);
  return custom ? customIcon(custom) : null;
}
