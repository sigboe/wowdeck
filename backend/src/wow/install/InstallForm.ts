/**
 * A WoW client's install form on Blizzard's Agent (install.form): what the
 * client needs before its download starts. `POST /install` answers 201
 * with `{form, response_uri: "/install/<uid>"}` and writes nothing to disk
 * (spike #366, all five installable clients on kaptan). The download
 * itself is the call to that `response_uri` (finalizeInstall), which the
 * Agent takes once per form.
 *
 * The Agent's API is undocumented (ADR 0022), so the answer is checked
 * against the shape recorded on kaptan and anything else is
 * "agent_unexpected": the caller hands the player to Battle.net. Only the
 * fields WoWDeck shows are required; `game_dir.error` is not judged (it is
 * 801 for Forever against the Agent's default folder, which WoWDeck never
 * uses), nor is `language.error` (704 until a language is chosen).
 *
 * `game_dir.required_space_info.state` says whether `required_space` is
 * the Agent's size estimate yet (E-23 on kaptan): 1005 while it still
 * estimates, with Blizzard's high default as `required_space`, and 1009
 * once the estimate is in. Any other state was never seen and is
 * "agent_unexpected".
 */

import type { InstallableClient, InstallForm } from "../../api/contracts";
import { EngineError } from "../../bridge/jsonl";
import type { AgentAnswer } from "./AgentHelper";
import { log } from "./InstallCommon";
import { isRecord, unexpected as unexpectedAnswer } from "./Shapes";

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

const unexpected = (detail: string) => unexpectedAnswer("form", detail);

/** `required_space_info.state` codes seen on kaptan (E-23). */
const SPACE_ESTIMATING = 1005;
const SPACE_ESTIMATED = 1009;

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
  const spaceInfo = gameDir.required_space_info;
  const spaceState = isRecord(spaceInfo) ? spaceInfo.state : undefined;
  if (spaceState !== SPACE_ESTIMATING && spaceState !== SPACE_ESTIMATED) throw unexpected("required_space_info");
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
    estimating: spaceState === SPACE_ESTIMATING,
    languages: languages as string[],
    minSpec: { os: spec.required_os, ramMb: spec.required_ram, cpuMhz: cpu, requires64bit: spec.requires_64bit },
  };
}

/**
 * DEVICE (spike #366): the countries sent with the finalize. The spike sent
 * its own (NOR, NO) and needed no account; Install WoW reads clients from
 * the us patch service, so it says US until the wizard (#372) picks the
 * region from Steam's country.
 */
const ACCOUNT_COUNTRY = "USA";
const GEO_IP_COUNTRY = "US";

/**
 * JSON with every character outside printable ASCII escaped as \uXXXX: the
 * helper sends the body through WinHttp, whose encoding of other text is
 * untested on Wine (#384).
 */
function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** The finalize body: as the spike's on kaptan, the WoW folder itself as Wine sees it, the language in the Agent's lower case. */
export function finalizeRequest(folder: string, language: string): string {
  const locale = language.toLowerCase();
  return asciiJson({
    account_country: ACCOUNT_COUNTRY,
    finalized: true,
    game_dir: `Z:${folder}`,
    geo_ip_country: GEO_IP_COUNTRY,
    language: [locale],
    selected_asset_locale: locale,
    selected_locale: locale,
    shortcut: "none",
    tome_torrent: "",
  });
}

/**
 * DEVICE (kaptan, 2026-12-03, 3 of 12 starts): a finalize can come while
 * the Agent still estimates the space our folder needs. It then answers
 * 201 with the form handed back, our folder and language taken,
 * `finalized` false and `required_space_info` estimating, and downloads
 * nothing. The same finalize sent again takes it once the estimate is in.
 */
const FINALIZE_TRIES = 10;
const FINALIZE_RETRY_MS = 2000;

/** The 201 above: the client's own form back, not finalized. */
function handedBack(answer: AgentAnswer, versionUid: string): boolean {
  if (answer.status !== 201) return false;
  try {
    const body: unknown = JSON.parse(answer.body);
    return isRecord(body) && body.response_uri === `/install/${versionUid}` && isRecord(body.form) && body.form.finalized === false;
  } catch {
    return false;
  }
}

/**
 * Finalize the client's form (`POST /install/<uid>`): the Agent starts the
 * download into `folder` and answers 200 with the operation to follow,
 * `/install/<uid>` (spike #366). A form handed back unfinalized is sent
 * again (see FINALIZE_TRIES). Anything else is "agent_unexpected", never
 * retried: the spike's Agent refused a second finalize it had taken with 405.
 */
export async function finalizeInstall(
  call: AgentCall,
  client: Pick<InstallableClient, "versionUid">,
  folder: string,
  language: string,
  wait: (ms: number) => Promise<void>,
): Promise<void> {
  const request = finalizeRequest(folder, language);
  let answer = await call("POST", `/install/${client.versionUid}`, request);
  for (let tries = 1; tries < FINALIZE_TRIES && handedBack(answer, client.versionUid); tries++) {
    log({ finalize: "estimating", client: client.versionUid, tries });
    await wait(FINALIZE_RETRY_MS);
    answer = await call("POST", `/install/${client.versionUid}`, request);
  }
  if (answer.status === 401) throw new EngineError("unauthorized", "The Agent refused the helper");
  if (answer.status !== 200) throw unexpected(`finalize status ${answer.status}`);
  let body: unknown;
  try {
    body = JSON.parse(answer.body);
  } catch {
    throw unexpected("finalize not JSON");
  }
  if (!isRecord(body) || body.response_uri !== `/install/${client.versionUid}`) throw unexpected("finalize response_uri");
}
