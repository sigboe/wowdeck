/**
 * The GitHub token rule: a token never makes GitHub's answer worse than
 * asking without one. Driven through the addon source against a GitHub that
 * refuses the saved token and answers anyone else.
 */

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { traceSourceCall } from "../src/wow/addons/sourceCall";
import { GitHubProvider } from "../src/wow/providers/github/GitHubProvider";
import { NetworkClient, NetworkError, type RequestOptions } from "../src/wow/net/network";
import { WowClientType } from "../src/wow/types";
import type { WowInstallation } from "../src/wow/models";

const API = "https://api.github.com/repos/mockauthor/MockAddon";
const TOKEN = "ghp_expired";

const retail: WowInstallation = {
  id: "retail",
  clientType: WowClientType.Retail,
  location: "/x/_retail_",
  label: "_retail_",
  displayName: "Retail",
  selected: false,
  defaultAddonChannelType: 0,
  source: "detected",
};

const ANSWERS: Record<string, unknown> = {
  [API]: {
    id: 1,
    name: "MockAddon",
    full_name: "mockauthor/MockAddon",
    html_url: "https://github.com/mockauthor/MockAddon",
    description: null,
    owner: { login: "mockauthor", avatar_url: "" },
  },
  [`${API}/releases`]: [
    {
      id: 1,
      tag_name: "v1",
      name: null,
      body: "The notes",
      draft: false,
      prerelease: false,
      published_at: "2026-01-01T00:00:00Z",
      assets: [{ id: 2, name: "MockAddon.zip", content_type: "application/zip", size: 1, browser_download_url: "https://github.com/x.zip" }],
    },
  ],
  [`${API}/readme`]: "# The readme",
};

/** A GitHub holding one public repository; `refuse` answers a request that carries a token. */
function publicRepo(refuse: (url: string) => Error) {
  const asked: { url: string; token: boolean }[] = [];
  const get = async (url: string, options?: RequestOptions): Promise<unknown> => {
    const token = options?.headers?.Authorization !== undefined;
    asked.push({ url, token });
    if (token) throw refuse(url);
    if (!(url in ANSWERS)) throw new NetworkError(`GET ${url} failed: HTTP 404`, 404, url);
    return ANSWERS[url];
  };
  return { net: { getJson: get, getText: get } as unknown as NetworkClient, asked };
}

const refusedAs = (status: number, headers?: Record<string, string>) => (url: string) =>
  new NetworkError(`GET ${url} failed: HTTP ${status}`, status, url, headers);

describe("a refused token never costs a public repository's answer", () => {
  for (const [name, refuse] of [
    ["expired or revoked (401)", refusedAs(401)],
    ["not allowed by the organization (403)", refusedAs(403, { "x-ratelimit-remaining": "42" })],
    ["out of requests (403, none remaining)", refusedAs(403, { "x-ratelimit-remaining": "0" })],
    ["asked to slow down (429)", refusedAs(429)],
  ] as const) {
    test(`${name}: the addon, its check, its readme and its changelog all answer`, async () => {
      const provider = new GitHubProvider(publicRepo(refuse).net, () => TOKEN);
      expect((await provider.getById("mockauthor/MockAddon", retail))?.name).toBe("MockAddon");
      expect((await provider.getAll(retail, ["mockauthor/MockAddon"])).searchResults).toHaveLength(1);
      expect(await provider.getDescription("mockauthor/MockAddon")).toBe("# The readme");
      expect(await provider.getChangelog("mockauthor/MockAddon", retail)).toContain("The notes");
    });
  }
});

describe("asking again without the token", () => {
  test("an accepted token is the only request", async () => {
    const asked: (string | undefined)[] = [];
    const get = async (url: string, options?: RequestOptions) => {
      asked.push(options?.headers?.Authorization);
      return ANSWERS[url];
    };
    const provider = new GitHubProvider({ getJson: get, getText: get } as unknown as NetworkClient, () => TOKEN);
    await provider.getDescription("mockauthor/MockAddon");
    expect(asked).toEqual([`Bearer ${TOKEN}`]);
  });

  test("no answer at all, or GitHub's own trouble, is not the token's fault: asked once", async () => {
    for (const failure of [new NetworkError("offline"), new NetworkError("HTTP 502", 502)]) {
      const { net, asked } = publicRepo(() => failure);
      await expect(new GitHubProvider(net, () => TOKEN).getById("mockauthor/MockAddon", retail)).rejects.toBe(failure);
      expect(asked).toEqual([{ url: API, token: true }]);
    }
  });

  test("a repository the token can't find stays gone when asking without it is refused", async () => {
    const get = async (url: string, options?: RequestOptions) => {
      const status = options?.headers?.Authorization ? 404 : 429;
      throw new NetworkError(`HTTP ${status}`, status, url);
    };
    const provider = new GitHubProvider({ getJson: get, getText: get } as unknown as NetworkClient, () => TOKEN);
    expect((await provider.getAll(retail, ["mockauthor/MockAddon"])).gone).toEqual(["mockauthor/MockAddon"]);
  });
});

describe("the update check's trace", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  /** One check of the addon over the real NetworkClient, against a GitHub answering `status` without the token. */
  async function check(statusWithout: number) {
    const log = spyOn(console, "error").mockImplementation(() => {});
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const token = new Headers(init?.headers).has("Authorization");
      const status = token ? 401 : statusWithout;
      return Response.json(status === 200 ? ANSWERS[url.split("?")[0]!] : {}, { status });
    }) as unknown as typeof fetch;
    try {
      const provider = new GitHubProvider(new NetworkClient(), () => TOKEN);
      const result = await traceSourceCall("Retail", provider.name, 1, () => provider.getAll(retail, ["mockauthor/MockAddon"]));
      return { result, lines: log.mock.calls.map((args) => args.join(" ")) };
    } finally {
      log.mockRestore();
    }
  }

  test("a refused token whose question was answered without it leaves nothing unanswered", async () => {
    const { result, lines } = await check(200);
    expect(result).toMatchObject({ ok: true, partial: null, value: { searchResults: [{ name: "MockAddon" }], gone: [] } });
    expect(lines.some((line) => line.includes("HTTP 401, retrying"))).toBe(true);
    expect(lines.join("\n")).not.toContain(TOKEN);
  });

  test("refused both ways is still unanswered", async () => {
    const { result } = await check(403);
    expect(result).toMatchObject({ ok: true, partial: "error", value: { searchResults: [], gone: [] } });
  });
});
