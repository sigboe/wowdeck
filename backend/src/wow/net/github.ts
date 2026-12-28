/**
 * Asking GitHub, with the optional token the player saved (Options › Addon
 * sources › GitHub). One rule for every caller: the token never makes the
 * answer worse than none. It goes first; when GitHub refuses, the same
 * request goes out once more without it. Everything WoWDeck reads is
 * public, so a token that expired, ran out of requests or isn't allowed by
 * an organization costs one request, never the answer.
 *
 * The token goes to GitHub's own hosts over https only, and no header
 * follows a redirect off the host asked. It is never logged.
 */

import { withAttempts, type RequestAttempt } from "./attempts";
import { isHostTrusted, NetworkError, type RequestOptions } from "./network";

/** The saved token, read at each request, so one saved later is used at once. */
export type GitHubToken = () => string | undefined;

/** The options a request to GitHub carries: spread them into the NetworkClient call. */
export type GitHubRequest = Required<Pick<RequestOptions, "headers" | "trustedHostsForHeaders">>;

/** The hosts the token may go to (dot-suffix match). */
const TOKEN_HOSTS = ["github.com", "githubusercontent.com"];

function takesToken(url: URL): boolean {
  return url.protocol === "https:" && isHostTrusted(url.hostname, TOKEN_HOSTS);
}

/**
 * Whether a status may be the token's fault. A 404 may:
 * raw.githubusercontent.com answers a bad token with it. No status (offline,
 * a timeout, a body cut short or too large) and a 5xx are not.
 */
function isRefusal(status: number | undefined): boolean {
  return status !== undefined && status >= 400 && status < 500;
}

/** A refusal is not the request's last word: the trace shows it as retried (sourceCall.ts). */
function retriedWithout(attempt: RequestAttempt): RequestAttempt {
  const refused = attempt.outcome.kind === "http" && isRefusal(attempt.outcome.status);
  return refused ? { ...attempt, willRetry: true } : attempt;
}

/**
 * `ask` one GitHub URL: with the token first, then without it when GitHub
 * refuses. `ask` makes one NetworkClient call with the options it is given.
 * Fails with the answer GitHub gave without the token, except that a 404
 * stands: a refusal to look again doesn't make it less gone.
 */
export async function askGitHub<T>(
  url: string,
  token: GitHubToken,
  headers: Record<string, string>,
  ask: (request: GitHubRequest) => Promise<T>,
): Promise<T> {
  const target = new URL(url);
  const plain: GitHubRequest = { headers, trustedHostsForHeaders: [target.hostname] };
  const saved = takesToken(target) ? token()?.trim() : undefined;
  if (!saved) {
    return ask(plain);
  }
  try {
    return await withAttempts(retriedWithout, () =>
      ask({ ...plain, headers: { ...headers, Authorization: `Bearer ${saved}` } }),
    );
  } catch (refusal) {
    if (!(refusal instanceof NetworkError) || !isRefusal(refusal.status)) {
      throw refusal;
    }
    try {
      return await ask(plain);
    } catch (err) {
      throw refusal.status === 404 ? refusal : err;
    }
  }
}
