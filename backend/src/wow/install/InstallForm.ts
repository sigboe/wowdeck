/**
 * A WoW client's install form on Blizzard's Agent (install.form): what the
 * client needs before its download starts. `POST /install` answers 201
 * with `{form, response_uri: "/install/<uid>"}` and writes nothing to disk
 * (spike #366, all five installable clients on kaptan). The download
 * itself is a later call to that `response_uri`.
 *
 * The Agent's API is undocumented (ADR 0022), so the answer is checked
 * against the shape recorded on kaptan and anything else is
 * "agent_unexpected": the caller hands the player to Battle.net. Only the
 * fields WoWDeck shows are required; `game_dir.error` is not judged (it is
 * 801 for Forever against the Agent's default folder, which WoWDeck never
 * uses), nor is `language.error` (704 until a language is chosen).
 */

import type { InstallableClient, InstallForm } from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import type { AgentAnswer } from "./AgentHelper";

/** The patch service Install WoW reads clients from (PatchVersions reads us.version.battle.net). */
const PATCH_URL = "http://us.patch.battle.net:1119";

type AgentCall = (method: string, path: string, body?: string) => Promise<AgentAnswer>;

/** The request body: as recorded for Classic Era in spike #366. */
export function installRequest(client: Pick<InstallableClient, "versionUid" | "patchProduct">): string {
  return JSON.stringify({
    uid: client.versionUid,
    instructions_patch_url: `${PATCH_URL}/${client.patchProduct}`,
    instructions_product: "NGDP",
  });
}

function unexpected(detail: string): EngineError {
  console.error(JSON.stringify({ component: "install", form: "unexpected", detail }));
  return new EngineError("agent_unexpected", "The Agent answered with something unexpected");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

export async function readInstallForm(
  call: AgentCall,
  client: Pick<InstallableClient, "versionUid" | "patchProduct">,
  folder: string,
): Promise<InstallForm> {
  const answer = await call("POST", "/install", installRequest(client));
  if (answer.status === 401) throw new EngineError("unauthorized", "The Agent refused the helper");
  if (answer.status !== 201) throw unexpected(`status ${answer.status}`);
  let body: unknown;
  try {
    body = JSON.parse(answer.body);
  } catch {
    throw unexpected("not JSON");
  }
  if (!isRecord(body) || body.response_uri !== `/install/${client.versionUid}`) throw unexpected("response_uri");
  const form = body.form;
  if (!isRecord(form)) throw unexpected("no form");
  // An account would be needed: the download would never start without a sign-in.
  if (!isRecord(form.authentication) || form.authentication.error !== 0) throw unexpected("authentication");
  const gameDir = form.game_dir;
  if (!isRecord(gameDir) || !positive(gameDir.required_space)) throw unexpected("required_space");
  const language = form.language;
  const languages = isRecord(language) ? language.list : undefined;
  if (!Array.isArray(languages) || languages.length === 0 || !languages.every((l) => typeof l === "string")) {
    throw unexpected("language");
  }
  const spec = form.min_spec;
  const cpu = isRecord(spec) && Array.isArray(spec.required_cpu_speed) ? spec.required_cpu_speed[0] : undefined;
  if (
    !isRecord(spec) ||
    typeof spec.required_os !== "string" ||
    !positive(spec.required_ram) ||
    !positive(cpu) ||
    typeof spec.requires_64bit !== "boolean"
  ) {
    throw unexpected("min_spec");
  }
  return {
    versionUid: client.versionUid,
    folder,
    needsUpTo: gameDir.required_space,
    languages: languages as string[],
    minSpec: { os: spec.required_os, ramMb: spec.required_ram, cpuMhz: cpu, requires64bit: spec.requires_64bit },
  };
}
