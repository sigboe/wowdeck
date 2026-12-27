/**
 * The engine binary leaves the Bun features in scripts/trim.ts out (#492).
 * A call to one of them throws ERR_FEATURE_REMOVED only in the built
 * binary: unit tests run on the full Bun and pass. This test reads every
 * file the engine bundle is made of and fails when one names an API of a
 * removed feature.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { TRIM_REMOVE } from "../scripts/trim";

type Feature = (typeof TRIM_REMOVE)[number];

/** Names a removed feature's APIs go by: `Bun.<name>` or `import { <name> } from "bun"`. */
const BUN_NAMES: Partial<Record<Feature, string[]>> = {
  bundler: ["build", "Transpiler"],
  image: ["Image"],
  profiler: ["generateHeapSnapshot"],
  shell: ["$"],
  sql: ["sql", "SQL"],
  redis: ["redis", "RedisClient"],
  webview: ["WebView"],
  markdown: ["markdown"],
  plugin: ["plugin"],
  "fs-router": ["FileSystemRouter"],
  terminal: ["Terminal"],
  cron: ["cron"],
  secrets: ["secrets"],
  csrf: ["CSRF"],
  diff: ["diff"],
  mmap: ["mmap"],
};

/** Every other way code reaches a removed feature. */
const PATTERNS: Partial<Record<Feature, RegExp[]>> = {
  bundler: [/\.html["']\s*(with\s*\{[^}]*\})?\s*;/],
  "intl-segmenter": [/\bIntl\.Segmenter\b/],
  test: [/["'](bun|node):test["']/],
  sqlite: [/["'](bun|node):sqlite["']/, /type:\s*["']sqlite["']/],
  webassembly: [/\bWebAssembly\b/, /["'](node:)?wasi["']/, /\.wasm["']/],
  "native-code": [/["']bun:ffi["']/, /\bdlopen\b/, /\.node["']/],
  temporal: [/\bTemporal\b/, /\btoTemporalInstant\b/],
  profiler: [/\b(write|take)HeapSnapshot\b/, /\bstartSamplingProfiler\b/],
  "html-rewriter": [/\bHTMLRewriter\b/],
  macros: [/type:\s*["']macro["']/],
  "node-vm": [/["'](node:)?vm["']/],
  terminal: [/\bterminal\s*:/],
};

function escape(name: string): string {
  return name.replace(/[$]/g, "\\$");
}

/** The first use of a removed feature in `source`, as `feature: line`, or null. */
export function findRemovedUse(source: string): string | null {
  // Value imports only: `import type { … }` and `type X` entries are erased.
  const bunImports = [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']bun["']/g)]
    .flatMap(m => m[1].split(",").map(s => s.trim()))
    .filter(s => s && !s.startsWith("type "))
    .map(s => s.split(/\s+as\s+/)[0]);
  for (const feature of TRIM_REMOVE) {
    const names = BUN_NAMES[feature] ?? [];
    const patterns = [
      ...names.map(n => new RegExp(`\\bBun\\.${escape(n)}(?![\\w$])`)),
      ...(PATTERNS[feature] ?? []),
    ];
    for (const pattern of patterns) {
      const m = pattern.exec(source);
      if (m) {
        const line = source.slice(0, m.index).split("\n").length;
        return `${feature}: line ${line}, ${JSON.stringify(m[0])}`;
      }
    }
    const imported = names.find(n => bunImports.includes(n));
    if (imported) return `${feature}: import { ${imported} } from "bun"`;
  }
  return null;
}

describe("engine trim list", () => {
  test("every removed feature has a way to find it", () => {
    for (const feature of TRIM_REMOVE) {
      expect({ feature, found: (BUN_NAMES[feature]?.length ?? 0) + (PATTERNS[feature]?.length ?? 0) > 0 }).toEqual({ feature, found: true });
    }
  });

  test("finds a removed API by Bun.<name>, by import and by module", () => {
    expect(findRemovedUse("const db = Bun.mmap(path);")).toStartWith("mmap:");
    expect(findRemovedUse('import { $ } from "bun";\nawait $`ls`;')).toStartWith("shell:");
    expect(findRemovedUse('import { Database } from "bun:sqlite";')).toStartWith("sqlite:");
    expect(findRemovedUse("const s = new Intl.Segmenter('en');")).toStartWith("intl-segmenter:");
    expect(findRemovedUse("const h = new Bun.CryptoHasher('sha1'); Bun.spawn(['ls']);")).toBeNull();
  });

  test("no file in the engine bundle uses a removed feature", async () => {
    const backend = join(import.meta.dir, "..");
    const result = await Bun.build({ entrypoints: [join(backend, "src", "main.ts")], target: "bun", metafile: true });
    expect(result.success).toBe(true);
    const meta = typeof result.metafile === "string" ? JSON.parse(result.metafile) : result.metafile;
    const inputs = Object.keys(meta.inputs as Record<string, unknown>);
    expect(inputs.length).toBeGreaterThan(50);
    const uses = inputs.flatMap(input => {
      const use = findRemovedUse(readFileSync(resolve(input), "utf8"));
      return use ? [`${input}: ${use}. Take the feature off TRIM_REMOVE in scripts/trim.ts.`] : [];
    });
    expect(uses).toEqual([]);
  });
});
