# Referenced certificates

The extension reads the certificate and key files a config points to and shows
what is in them. The same feature ships in
[gmm-nginx-vscode](https://github.com/JuanTorchia/gmm-nginx-vscode) and
[gmm-haproxy-vscode](https://github.com/JuanTorchia/gmm-haproxy-vscode); rule IDs,
settings and message wording are kept aligned. Change them in every repository at once.

Everything uses `node:crypto` (`X509Certificate`, `createPrivateKey`); there is no
extra dependency.

## What is read

- `SSLCertificateFile`, `SSLCertificateKeyFile`, `SSLCertificateChainFile`,
  `SSLCACertificateFile` and the `SSLProxy*` certificate files, resolved like the
  other file references (the ServerRoot, next to the config, and production paths
  mapped into the workspace).
- Only files inside a workspace folder (after resolving symlinks), at most
  256 KiB. Anything else is skipped silently unless
  `<lang>.certificates.allowOutsideWorkspace` is on.
- Private keys are parsed only to call `X509Certificate.checkPrivateKey()` and to
  describe their type and size. Their content never appears in a hover, a
  diagnostic or a log.

## Settings

The prefix is the language id (`apache.` here, `nginx.` and `haproxy.` in the other extensions).

| Setting | Default | Meaning |
| --- | --- | --- |
| `<lang>.certificates.diagnostics` | `true` | Report the problems below. Hovers stay on. |
| `<lang>.certificates.expiryWarningDays` | `30` | `cert-expiring` threshold, in days. |
| `<lang>.certificates.allowOutsideWorkspace` | `false` | Also read files outside the workspace folders. |

## Hover

On the file argument: file name and certificate count, then subject, SAN,
issuer, valid from, expiry with days left (or **expired N days ago**), public key
type, the chain as common names, and an **Open in CertView** link. On a key: its
type and size and whether it matches the paired certificate. The **Open in
CertView** CodeLens also shows the expiry of served certificates.

## Rules

| Rule ID | Severity | Fires when |
| --- | --- | --- |
| `cert-expired` | Warning | A certificate in the file has expired (leaf or chain). |
| `cert-expiring` | Warning | It expires within `expiryWarningDays`. |
| `cert-key-mismatch` | Error | The key does not belong to the leaf certificate (Apache: "Private key does not match the certificate"). |
| `cert-key-unverifiable` | Information | The key is encrypted, so it cannot be checked. |
| `cert-name-mismatch` | Warning | A literal `ServerName` / `ServerAlias` of the virtual host is not covered by the leaf's SANs. |
| `cert-chain-order` | Information | The file holds a complete chain, but not leaf-first. |
| `cert-chain-incomplete` | Information | The leaf's issuer is not in the file and the leaf is not self-signed. |

### Apache specifics

- The n-th `SSLCertificateFile` of a scope (server level or a `<VirtualHost>`) is
  paired with the n-th `SSLCertificateKeyFile` of the same scope. Without any
  `SSLCertificateKeyFile`, a private key stored in the certificate file is checked.
- The served chain is the certificate file followed by `SSLCertificateChainFile`;
  CA bundles (`SSLCACertificateFile`) are only shown on hover.
- Name checks apply to `ServerName` and `ServerAlias` of a `<VirtualHost>` with its
  own `SSLCertificateFile`. `https://` prefixes and `:port` suffixes are ignored;
  names with `?`, trailing wildcards, single-label names and `${VAR}` are skipped;
  `*.example.com` needs the identical wildcard SAN.

Diagnostics can be silenced per line with the comments in
[tls-lint.md](tls-lint.md#suppression-comments).
