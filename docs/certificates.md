# TLS certificates

Background for the per-server certificate settings described in the
[README](../README.md#servers-with-private-or-self-signed-certificates).

## Recognising the failure

Node reports every transport failure as the bare string `fetch failed` and puts
the real reason on the error's `cause`. The extension unwraps that chain, so the
tree and the settings **Test** button name the actual problem:

| Reported reason | Meaning |
| --- | --- |
| `UNABLE_TO_GET_ISSUER_CERT_LOCALLY` | Signed by a CA your machine doesn't know — an internal CA, or a staging issuer such as Let's Encrypt staging. |
| `DEPTH_ZERO_SELF_SIGNED_CERT` | The server certificate is self-signed. |
| `SELF_SIGNED_CERT_IN_CHAIN` | A self-signed certificate appears higher in the chain. |
| `ERR_TLS_CERT_ALTNAME_INVALID` | The certificate is valid but not for the hostname you connected to. |
| `ECONNREFUSED` / `ENOTFOUND` | Not a TLS problem — nothing listening, or DNS failed. |

To inspect a chain directly:

```bash
openssl s_client -connect <host>:443 -servername <host> -showcerts </dev/null
```

## The two settings

Both live per server in the settings view and are stored on that server's
credential, so enabling one for a dev platform never affects another server.
They apply to API calls, dev-pod and workspace tunnels, and zip-ties sockets,
because the HTTP transport and the `ws` clients resolve the same options.

### CA certificate (preferred)

Point it at the issuing CA: a PEM file, or a directory of `.pem`/`.crt`/`.cer`
files. `~` is expanded. Certificate verification stays **on** — this only widens
the trust store, so a bad hostname or an expired certificate still fails.

The bundle is cached and re-read when its mtime changes, so rotating a
certificate does not need a window reload. A path that cannot be read, or that
contains no PEM certificates, fails loudly rather than being silently ignored —
otherwise a typo would look identical to a misconfigured server.

Node's `ca` option *replaces* the default root store rather than extending it,
so the extension re-seeds `tls.rootCertificates` alongside the configured CA.
Without that, trusting one private CA would break every publicly signed server.

### Trust self-signed certificate (fallback)

Skips verification for that host entirely, which also covers hostname
mismatches. It overrides the CA certificate field. Prefer the CA route for
anything you do not fully control.

## Implementation notes

Node's global `fetch` exposes no per-request TLS control — the only handle is a
`dispatcher`, which requires the `undici` package, whose WASM HTTP parser does
not survive the esbuild bundle. So a server with a TLS override configured is
routed through a small `node:https` transport in `src/http.ts`; every other
server keeps the platform `fetch` verbatim, leaving the default path unchanged.

`NODE_TLS_REJECT_UNAUTHORIZED` is deliberately never set. The VS Code extension
host is shared with every other installed extension, so setting it would disable
certificate verification process-wide rather than for one server.

## The browser relay

The relay (`just web`) reads the same per-server settings off the same
credential records, so a server trusted in one is trusted in the other only if
they share a store — and they do not: the extension uses the OS keychain, the
relay uses `~/.config/patapsco-ai/credentials.json`.

Set it for the relay in its **Config** tab, or declaratively in
`~/.config/patapsco-ai/credentials`, which is read on every start:

```
https://tok_abc:pat_xyz@lab.example.test          insecure
https://tok_def:pat_uvw@internal.example.test     ca=/etc/ssl/corp-ca.pem
```

The file exists for this case specifically. Against a self-signed platform the
Config tab cannot show you a server row to tick, because listing servers needs a
reachable server — so the decision has to be declarable before the first
request. See [browser-client.md](browser-client.md#declaring-credentials-in-a-file).
