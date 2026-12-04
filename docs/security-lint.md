# Security lint

Static checks for Apache misconfigurations that expose information or access,
in the spirit of [gixy](https://github.com/yandex/gixy) for nginx but written for
this extension from the httpd documentation. Each rule only fires on what the
file itself says, so stock distribution configs stay silent and settings that
may come from an included file are not guessed.

## Settings and suppression

| Setting | Default | Meaning |
| --- | --- | --- |
| `apache.security.lint.enable` | `true` | Turns the whole security lint on or off. |
| `apache.security.lint.disabledRules` | `[]` | Rule IDs (below) that are never reported. |

One line is silenced with the comment of the TLS lint ([tls-lint.md](tls-lint.md)):
`# gmm-lint-disable-next-line sec-options-indexes` above it.

## Rules

| Rule ID | Severity | Fires when | Stays silent when |
| --- | --- | --- | --- |
| `sec-options-indexes` | Information | `Options Indexes`, `+Indexes` or `All` inside a `<VirtualHost>`, a `<Location>` or a `.htaccess` file: directories without an index file list their content. | Server-level `<Directory>` defaults (Debian's `/var/www/`, RHEL's `/var/www/html` and icons); `-Indexes`. |
| `sec-server-tokens` | Information | `ServerTokens Full` is written out. | `ServerTokens` absent, `Prod`, `Major`, `Minor`, `Minimal` or `OS`. |
| `sec-server-signature` | Information | `ServerSignature EMail`, or `ServerSignature On` in a file that also sets `ServerTokens Full`. | `ServerSignature On` with shorter tokens (Debian's default), `Off`. |
| `sec-trace-enable` | Information | `TraceEnable On` or `extended` is written out. | Absent or `Off`. |
| `sec-root-directory-granted` | Warning | `<Directory />` grants `Require all granted` (or `Allow from all`): the whole file system is reachable through any Alias, symlink or misplaced DocumentRoot. | `Require all denied`, the stock setting. |
| `sec-open-proxy` | Warning | `ProxyRequests On` and the file has no `<Proxy>` / `<ProxyMatch>` section to restrict who may use it. | `ProxyRequests Off`; a `<Proxy>` section or an `Include` in the file. |
| `sec-status-public` | Warning | `SetHandler server-status`, `server-info`, `balancer-manager` or `ldap-status` in a section that says `Require all granted`. | `Require local`, `Require ip …` or no explicit grant. |

## Out of scope

Rules that need data flow (open redirects through `RewriteRule` back-references,
SSRF through `ProxyPass` with `interpolate`) or that depend on the files on disk
(an index file next to `Options Indexes`) cannot be decided without false
positives, so they are not checked.
