# TLS lint (Mozilla profiles)

The TLS lint checks `SSL*` directives against the
[Mozilla Server Side TLS guidelines](https://ssl-config.mozilla.org/guidelines/latest.json).
The same rules ship in [gmm-nginx-vscode](https://github.com/JuanTorchia/gmm-nginx-vscode)
and [gmm-haproxy-vscode](https://github.com/JuanTorchia/gmm-haproxy-vscode);
rule IDs, settings, suppression comments and message wording are kept aligned
across the three extensions. Change them in every repository at once.

## Guideline catalog

`server/src/data/mozilla-tls.json` is generated, never edited by hand:

```bash
npm run tls:generate   # fetch the pinned guideline (6.0) and rewrite the catalog
npm run tls:check      # fail if latest.json moved past the pinned version or the catalog differs
```

The guideline version is pinned in `scripts/generate-tls-profiles.cjs` (`GUIDELINE_VERSION`).
Mozilla archived the generator on 2026-05-28, so a new version is a deliberate
update: bump the constant, regenerate, and review the diff in every extension.
The `Directive catalog drift` workflow also runs `tls:check` weekly.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `apache.tls.lint.enable` | `true` | Turns the whole TLS lint on or off. |
| `apache.tls.profile` | `"intermediate"` | Mozilla profile to check against: `intermediate` or `modern`. |
| `apache.tls.lint.disabledRules` | `[]` | Rule IDs (below) that are never reported. |

## Rules

| Rule ID | Severity | Fires when | Quick fix |
| --- | --- | --- | --- |
| `tls-weak-protocol` | Warning | `SSLProtocol` enables SSLv3, TLSv1 or TLSv1.1 (`all` included). | `-all +TLSv1.2 +TLSv1.3` (the profile's protocols). |
| `tls-protocol-not-in-profile` | Information | A protocol the profile does not list (TLSv1.2 under `modern`). | The profile's protocols. |
| `tls-weak-cipher` | Warning | `SSLCipherSuite` enables RC4, 3DES/DES, EXPORT, NULL/aNULL/eNULL, MD5, a CBC suite with SHA-1 MAC, or `ALL`/`MEDIUM`/`LOW`. | — |
| `tls-cipher-not-in-profile` | Information | A cipher (TLS ≤ 1.2) or TLS 1.3 ciphersuite (`SSLCipherSuite TLSv1.3 …`, `SSLOpenSSLConfCmd Ciphersuites …`) the profile does not list. | — |
| `tls-hsts-missing` | Information | A `<VirtualHost>` with `SSLEngine on` sets no `Strict-Transport-Security` header. | — |
| `tls-hsts-short-max-age` | Information | `Strict-Transport-Security` with `max-age` below the profile (63072000 s in 6.0). | Set `max-age` to the profile value. |
| `tls-prefer-server-ciphers` | Information | `SSLHonorCipherOrder` contradicts the profile (6.0: client order, so `off`). | Switch to the profile's order. |
| `tls-weak-dhparam` | Warning | `SSLOpenSSLConfCmd DHParameters` with fewer than 2048 bits, read from the file in the workspace or its name. | — |
| `tls-session-tickets` | Information | `SSLSessionTicketKeyFile`: a static ticket key that is never rotated. | — |
| `tls-compression` | Warning | `SSLCompression on` (CRIME). | `off` |
| `tls-insecure-renegotiation` | Warning | `SSLInsecureRenegotiation on` (CVE-2009-3555). | `off` |

### Apache specifics

- `SSLProtocol` is evaluated like mod_ssl does: a bare protocol replaces the set,
  `+`/`-` add and remove, and `all` means TLSv1 to TLSv1.3. So the stock
  `SSLProtocol all -SSLv3` is reported, `all -TLSv1 -TLSv1.1` is not.
- `SSLProxy*` directives configure Apache as a client and are not checked.
  `SSLCipherSuite PROFILE=SYSTEM` (RHEL crypto policies) is left alone.
- HSTS is looked for in the virtual host (also inside `<IfModule>`, `<Location>`, …)
  and at server level in the same file. A virtual host or file with `Include`
  is skipped, because the header may come from there.
- Values with `${VAR}` are only known when Apache starts and are skipped.
- OCSP stapling is not checked: `SSLUseStapling` needs an `SSLStaplingCache` that
  usually lives in another file, so the rule would only guess.

## Suppression comments

Same syntax in every extension; any diagnostic code can be listed, and no list
means every diagnostic of the next line. Apache has no trailing comments, so only
the `next-line` form exists here.

```apache
# gmm-lint-disable-next-line tls-weak-protocol
SSLProtocol all -SSLv3 -TLSv1
```

## Fixtures

`test/fixtures/mozilla/` holds the Mozilla generator output for Apache (guideline
6.0, HSTS and OCSP on) for each profile. They must produce zero diagnostics under
their own profile (`test/validator/tlsRules.test.ts`).
