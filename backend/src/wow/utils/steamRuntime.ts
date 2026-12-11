/**
 * Steam Linux Runtime's own start failures, told apart from the program it
 * runs. Shared by Play's replay (LaunchProcesses) and Install WoW's prefix
 * runner.
 */

/**
 * Drain a child's stderr so it cannot block, keeping only a bounded prefix
 * for diagnosis. The text is never logged: it can name personal paths.
 */
export async function readDiagnostic(stderr: ReadableStream<Uint8Array>): Promise<string> {
  const prefix = new Uint8Array(16 * 1024);
  let used = 0;
  for await (const chunk of stderr) {
    const available = Math.min(chunk.length, prefix.length - used);
    prefix.set(chunk.subarray(0, available), used);
    used += available;
  }
  return new TextDecoder().decode(prefix.subarray(0, used));
}

/** The runtime runs a bwrap preflight with `true` before invoking Proton. */
const failedPreflight = /^(?:pressure-vessel-wrap\[\d+\]: E: Child process exited with code \d+: )?bwrap: execvp true: No such file or directory\r?$/m;
const missingRuntimeTool = /^.*\/_v2-entry-point: (?:line \d+: |\d+: )[^\r\n:]+: (?:command )?not found\r?$/m;
const failedNamespace = /^nsenter: (?:reassociate to namespaces failed|setgroups failed|cannot open [^\r\n]*namespace)[^\r\n]*$/m;

/**
 * True when the runtime (or the namespace entry before it) failed before
 * Proton started: the exit was non-zero and stderr shows one of the
 * runtime's own start failures.
 */
export function runtimeFailedToStart(code: number, diagnostic: string): boolean {
  return code > 0 && (failedPreflight.test(diagnostic) || missingRuntimeTool.test(diagnostic) || failedNamespace.test(diagnostic));
}
