---
title: Core Configuration
---

# Configuration

Server configrations can be specified via `option` parameters.

::: tip
All parameters are optional!
:::

```js
import { createRequestHandler } from "@urami/core";

const handler = createRequestHandler({
  remoteDomains: ["httpmemes.netlify.app"],
  allowedDomains: ["svelte-aio.vercel.app"],
  ttl: 1000 * 60 * 60 * 24 * 7,
  storePath: ".urami/images",
});
```

## remoteDomains

`string[] | undefined`

The hostnames the image handler may fetch. When set, the initial URL and every redirect must match a hostname in this list. The handler follows up to five redirects.

By default the list is unset, so public HTTP and HTTPS hosts are allowed. Private, loopback, link-local, and other non-public IP addresses are blocked even when the hostname appears in `remoteDomains`.

## allowedDomains

`string[] | undefined`

List of domains that allowed to use the API, this will be checked via header `Referer`

Only applied when `process.env.NODE_ENV` is set to `production`. Unset this option will allow anywhere to request image from this API.

## defaultDomain

`string | undefined`

Default domain to use when domain is not specified in URL. Defaults to undefined

## ttl

`number`

Time until images will become invalidated, defaults to **7 days**

Values are in **milliseconds**

## storePath

`string`

Directory path to cache optimized images. Defaults to `.urami/images`

Provided paths will be relative to `process.cwd()`
