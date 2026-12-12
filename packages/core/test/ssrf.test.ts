import { lookup } from "node:dns";
import type { LookupAddress, LookupAllOptions } from "node:dns";
import { Agent, fetch, Response } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createRequestHandler } from "../src/index.js";
import { lookupPublicAddress } from "../src/functions/fetchRemoteImage.js";

vi.mock("undici", async () => ({
  ...(await vi.importActual<typeof import("undici")>("undici")),
  fetch: vi.fn(),
}));
vi.mock("node:dns", () => ({ lookup: vi.fn() }));
vi.mock("@rayriffy/filesystem", () => ({
  defineCacheInstance: () => ({ read: readCache, write: async () => {} }),
}));

const fetchImage = vi.mocked(fetch);
const globalFetch = vi.fn(async () => {
  throw new Error("Unexpected use of global fetch");
});
const readCache = vi.fn();
const resolveAddresses = vi.mocked(
  lookup as (
    hostname: string,
    options: LookupAllOptions,
    callback: (
      err: NodeJS.ErrnoException | null,
      addresses: LookupAddress[],
    ) => void,
  ) => void,
);

function requestImage(imageUrl: string, remoteDomains?: string[]) {
  const requestUrl = new URL("https://app.example/api/_image");
  requestUrl.searchParams.set("url", imageUrl);
  return createRequestHandler({ remoteDomains })(new Request(requestUrl));
}

beforeEach(() => {
  fetchImage.mockReset();
  globalFetch.mockClear();
  vi.stubGlobal("fetch", globalFetch);
  readCache.mockReset().mockResolvedValue(null);
  resolveAddresses.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  expect(globalFetch).not.toHaveBeenCalled();
});

describe("remote image redirects", () => {
  it("follows relative redirects and redirects between allowed public hosts", async () => {
    const redirect = new Response("redirecting", {
      status: 302,
      headers: { location: "/next" },
    });
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';
    fetchImage
      .mockResolvedValueOnce(redirect)
      .mockResolvedValueOnce(
        Response.redirect("https://cdn.example/image.svg", 307),
      )
      .mockResolvedValueOnce(
        new Response(svg, { headers: { "content-type": "image/svg+xml" } }),
      );

    const response = await requestImage("https://images.example/start", [
      "images.example",
      "cdn.example",
    ]);

    expect(response.ok).toBe(true);
    expect(await response.text()).toBe(svg);
    expect(redirect.bodyUsed).toBe(true);
    expect(fetchImage.mock.calls.map(([url]) => String(url))).toEqual([
      "https://images.example/start",
      "https://images.example/next",
      "https://cdn.example/image.svg",
    ]);
    for (const [, options] of fetchImage.mock.calls) {
      expect(options).toMatchObject({
        redirect: "manual",
        dispatcher: expect.any(Agent),
      });
    }
  });

  it("rechecks the allowlist after more than one hop", async () => {
    fetchImage
      .mockResolvedValueOnce(
        Response.redirect("https://images.example/next", 302),
      )
      .mockResolvedValueOnce(
        Response.redirect("https://other.example/image.svg", 302),
      );

    await expect(
      requestImage("https://images.example/start", ["images.example"]),
    ).rejects.toBeDefined();
    expect(fetchImage).toHaveBeenCalledTimes(2);
  });

  it("blocks redirects to private addresses with the default configuration", async () => {
    fetchImage.mockResolvedValueOnce(
      Response.redirect("http://10.0.0.8/image.svg", 302),
    );

    await expect(
      requestImage("https://images.example/start"),
    ).rejects.toBeDefined();
    expect(fetchImage).toHaveBeenCalledTimes(1);
  });

  it("stops following redirects after five hops", async () => {
    fetchImage.mockImplementation(async () =>
      Response.redirect("https://images.example/next", 302),
    );

    await expect(
      requestImage("https://images.example/start"),
    ).rejects.toBeDefined();
    expect(fetchImage).toHaveBeenCalledTimes(6);
  });

  it("excludes cached entries created before destination validation", async () => {
    const url = "https://images.example/photo.jpg";
    const oldKey = [url, 0, 0, ""];
    readCache.mockImplementation(async (keys) => {
      return JSON.stringify(keys) === JSON.stringify(oldKey)
        ? { data: {} }
        : null;
    });
    fetchImage.mockResolvedValueOnce(new Response(null, { status: 404 }));

    await expect(requestImage(url)).rejects.toBeDefined();
    expect(readCache).not.toHaveBeenCalledWith(oldKey);
    expect(fetchImage).toHaveBeenCalledTimes(1);
  });
});

describe("remote image destination checks", () => {
  it.each([
    "10.0.0.8",
    "127.0.0.1",
    "169.254.1.8",
    "[::1]",
    "[fd00::8]",
    "[::ffff:10.0.0.8]",
  ])(
    "rejects %s before fetching, even if the hostname is allowlisted",
    async (host) => {
      const url = new URL(`http://${host}/image.svg`);

      await expect(
        requestImage(url.href, [url.hostname]),
      ).rejects.toBeDefined();
      expect(fetchImage).not.toHaveBeenCalled();
    },
  );

  it("rejects non-HTTP URLs before fetching", async () => {
    await expect(
      requestImage("ftp://images.example/image.svg"),
    ).rejects.toBeDefined();
    expect(fetchImage).not.toHaveBeenCalled();
  });

  it.each(["192.168.0.8", "fe80::8", "::ffff:10.0.0.8"])(
    "fails the socket lookup if a DNS answer includes %s",
    (address) => {
      resolveAddresses.mockImplementationOnce((_hostname, _options, done) => {
        done(null, [
          { address: "93.184.216.34", family: 4 },
          { address, family: address.includes(":") ? 6 : 4 },
        ]);
      });
      const onLookup = vi.fn();

      lookupPublicAddress("images.example", { all: true }, onLookup);

      expect(onLookup).toHaveBeenCalledOnce();
      expect(onLookup.mock.calls[0][0]).toBeInstanceOf(Error);
    },
  );

  it.each([true, false])(
    "passes vetted answers to the socket (all: %s)",
    (all) => {
      const addresses = [
        { address: "93.184.216.34", family: 4 },
        { address: "2001:4860::1", family: 6 },
      ];
      resolveAddresses.mockImplementationOnce((_hostname, _options, done) =>
        done(null, addresses),
      );
      const onLookup = vi.fn();

      lookupPublicAddress("images.example", { all }, onLookup);

      expect(resolveAddresses).toHaveBeenCalledOnce();
      expect(resolveAddresses).toHaveBeenCalledWith(
        "images.example",
        { all: true },
        expect.any(Function),
      );
      if (all) {
        expect(onLookup).toHaveBeenCalledWith(null, addresses);
      } else {
        expect(onLookup).toHaveBeenCalledWith(
          null,
          addresses[0].address,
          addresses[0].family,
        );
      }
    },
  );
});
