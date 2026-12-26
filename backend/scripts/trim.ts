/**
 * Bun runtime features the engine binary leaves out (#492).
 *
 * `bun build --compile --trim` on its own removes only Bun's command line.
 * The engine also names, in `compile.trim.remove`, the parts of the runtime
 * it never calls, so the JIT, Intl and everything the engine uses stay in.
 * A removed API still exists by name; calling it throws
 * `ERR_FEATURE_REMOVED`. tests/engine-trim.test.ts fails when engine code
 * starts using one of these, and says to take it off this list.
 *
 * Names and sizes: https://bun.com/docs/compiler/size#feature-names
 */
import type { Build } from "bun";

export const TRIM_REMOVE = [
  "bundler", // Bun.build, Bun.Transpiler, HTML imports (6 MB)
  "intl-segmenter", // Intl.Segmenter and its dictionaries (3 MB)
  "test", // bun:test and node:test (2 MB)
  "sqlite", // bun:sqlite, node:sqlite (2 MB)
  "image", // Bun.Image (1.3 MB)
  "webassembly", // WebAssembly, node:wasi (1 MB)
  "native-code", // bun:ffi, process.dlopen, .node addons
  "temporal", // Temporal
  "profiler", // CPU and heap profilers, heap snapshots
  "shell", // Bun.$
  "sql", // Bun.sql (PostgreSQL, MySQL)
  "redis", // Bun.redis
  "html-rewriter", // HTMLRewriter
  "webview", // Bun.WebView
  "markdown", // Bun.markdown
  "macros", // macro imports
  "plugin", // Bun.plugin
  "node-vm", // node:vm
  "fs-router", // Bun.FileSystemRouter
  "terminal", // Bun.Terminal
  "cron", // Bun.cron
  "secrets", // Bun.secrets
  "csrf", // Bun.CSRF
  "diff", // Bun.diff
  "mmap", // Bun.mmap
] as const satisfies readonly Build.TrimFeature[];
