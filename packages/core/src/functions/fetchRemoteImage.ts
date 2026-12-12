import { lookup } from "node:dns";
import { isIP } from "node:net";
import type { LookupFunction } from "node:net";

import ipaddr from "ipaddr.js";
import { Agent, fetch } from "undici";

import { error } from "./error.js";

const globalIpv6 = ipaddr.IPv6.parse("2000::");
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const maxRedirects = 5;

function isPublicAddress(address: string): boolean {
  if (!isIP(address)) return false;

  const ip = ipaddr.process(address);
  return (
    ip.range() === "unicast" &&
    (ip instanceof ipaddr.IPv4 || ip.match(globalIpv6, 3))
  );
}

export const lookupPublicAddress: LookupFunction = (
  hostname,
  options,
  callback,
) => {
  // The socket uses these exact addresses. A separate DNS preflight could be
  // bypassed if the hostname resolved differently when the socket connected.
  lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 0);
    const [first] = addresses;
    if (!first || !addresses.every(({ address }) => isPublicAddress(address))) {
      return callback(
        new Error("image host must resolve to public IP addresses"),
        "",
        0,
      );
    }

    if (options.all) return callback(null, addresses);
    callback(null, first.address, first.family);
  });
};

const dispatcher = new Agent({ connect: { lookup: lookupPublicAddress } });

export function assertRemoteUrlAllowed(
  url: URL,
  remoteDomains?: string[],
): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw error(400, "image URL must use HTTP or HTTPS");
  }

  if (remoteDomains && !remoteDomains.includes(url.hostname)) {
    throw error(403, "not allowed to optimize");
  }

  // Node skips DNS lookup for IP literals, so check them before dispatch.
  const address = url.hostname.startsWith("[")
    ? url.hostname.slice(1, -1)
    : url.hostname;
  if (isIP(address) && !isPublicAddress(address)) {
    throw error(403, "image URL must use a public IP address");
  }
}

export async function fetchRemoteImage(url: URL, remoteDomains?: string[]) {
  for (let redirects = 0; ; redirects++) {
    assertRemoteUrlAllowed(url, remoteDomains);
    const response = await fetch(url, { dispatcher, redirect: "manual" });
    if (!redirectStatuses.has(response.status)) return response;

    const location = response.headers.get("location");
    await response.body?.cancel();
    if (location === null || redirects === maxRedirects) {
      throw error(502, "invalid or excessive image redirects");
    }
    url = new URL(location, url);
  }
}
