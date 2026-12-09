/**
 * Make the Chromium shared libraries discoverable without a manual export.
 *
 * On a locked-down Linux host Playwright's bundled Chromium needs system
 * libraries (libglib-2.0, libnss3, ...). When those are extracted into
 * `<repo>/.libs/extracted`, the runner must add them to LD_LIBRARY_PATH *before*
 * Chromium is spawned. Doing it here means the acceptance harness, a shell, or
 * any service manager gets the same behaviour: the child process inherits
 * process.env, so no wrapper script can lose the setting.
 *
 * No network access and no download: this only points at libraries already on
 * disk. On macOS/Windows, in the Docker image and on a host with system
 * packages, it is a no-op.
 */
import os from "node:os";
import path from "node:path";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const SUBDIRS = [
  "usr/lib/x86_64-linux-gnu",
  "lib/x86_64-linux-gnu",
  "usr/lib64",
  "usr/lib",
  "lib",
];

export function ensureChromiumLibraryPath({ root, includeExisting = true } = {}) {
  if (process.platform !== "linux") return { applied: false, dirs: [] };
  const roots = [
    process.env.RUNNER_LIB_DIR,
    root ? path.join(root, ".libs", "extracted") : null,
    path.resolve(here, "..", "..", ".libs", "extracted"),
    path.resolve(here, "..", ".libs", "extracted"),
  ].filter(Boolean);

  const found = [];
  const fontDirs = [];
  for (const base of roots) {
    const abs = path.resolve(base);
    if (!existsSync(abs)) continue;
    for (const sub of SUBDIRS) {
      const dir = path.join(abs, sub);
      if (existsSync(dir) && !found.includes(dir)) found.push(dir);
    }
    const fonts = path.join(abs, "usr", "share", "fonts");
    if (existsSync(fonts) && !fontDirs.includes(fonts)) fontDirs.push(fonts);
  }
  // Chromium's renderer traps (SIGTRAP) when it creates a text input without a
  // usable fontconfig configuration. Write a minimal config that points only at
  // the fonts extracted next to the libraries; the caller may override it.
  if (fontDirs.length && !process.env.FONTCONFIG_FILE) {
    try {
      const dir = path.join(os.tmpdir(), "opshub-fontconfig");
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, "fonts.conf");
      const lines = [
        '<?xml version="1.0"?>',
        '<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">',
        "<fontconfig>",
        ...fontDirs.map((d) => `  <dir>${d}</dir>`),
        `  <cachedir>${path.join(dir, "cache")}</cachedir>`,
        "</fontconfig>",
        "",
      ];
      writeFileSync(file, lines.join("\n"));
      process.env.FONTCONFIG_FILE = file;
      process.env.FONTCONFIG_PATH = dir;
    } catch { /* a missing fontconfig only degrades rendering */ }
  }
  if (!found.length) return { applied: false, dirs: [] };

  const current = String(process.env.LD_LIBRARY_PATH || "")
    .split(":")
    .map((s) => s.trim())
    .filter(Boolean);
  const merged = includeExisting ? [...new Set([...found, ...current])] : found;
  process.env.LD_LIBRARY_PATH = merged.join(":");
  return { applied: true, dirs: found };
}
