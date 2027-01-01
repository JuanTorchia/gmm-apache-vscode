# Architecture

The extension follows the same client/server split as [gmm-nginx-vscode](https://github.com/JuanTorchia/gmm-nginx-vscode) and [gmm-haproxy-vscode](https://github.com/JuanTorchia/gmm-haproxy-vscode).

```
client/src/extension.ts        VS Code side: starts the server, commands, CertView hand-off,
        │                      content detection for sites-available/ and conf.d/ files
        │ (LSP over IPC)
server/src/server.ts           LSP wiring only
        ├─ documentPipeline.ts parse on change, debounced validation, oversized-file gating
        ├─ parser/             logical lines (ap_cfg_getline / ap_getword_conf rules) → fault-tolerant AST
        ├─ catalog/            directive catalog, context resolution
        ├─ rewrite/            mod_rewrite flags and regex checks
        ├─ validation/         rules (one file each) composed by validator.ts
        ├─ completion/ hover/ symbols/ folding/ formatting/ codelens/
        └─ navigation/         ServerRoot, path & wildcard resolution, Include definitions, links
server/src/data/directives.json   generated from httpd.apache.org and the httpd command tables (scripts/generate-catalog.cjs)
server/src/data/mozilla-tls.json  generated from the Mozilla TLS guideline (scripts/generate-tls-profiles.cjs)
```

## Parser

`parser/lines.ts` reproduces how httpd reads a file: a trailing `\` joins the next line, `#` starts a comment only as the first character of a line, words are split on whitespace and grouped by `"` or `'`, and `\"` inside quotes is an escaped quote. Every word keeps its source range, also across continuation lines.

`parseApache` turns logical lines into `Directive` nodes (name, lowercase key, arguments, optional section, parent). `<Name args>` opens a section — the arguments end at the last `>` of the line, so `<If "%{A} > 1">` works, and what follows it is ignored — and `</Name>` closes it, without regard to case. It never throws: unclosed and mismatched sections, a stray closing tag, a section tag without `>` and unterminated quotes become parse errors with httpd's wording and parsing continues. Apache has no trailing comments: `#` is one more argument, which goes unnoticed only where httpd ignores the rest of the line. That is after the `>` of most sections, after the value of an `AP_INIT_FLAG` directive (`directiveRule.ts`) and after the flags of mod_rewrite (`rewriteRule.ts`). `npm run diagnostics:validate` compares those cases with `httpd -t`. Files named `.htaccess` (or `*.htaccess`) are marked as such.

## Catalog and contexts

`scripts/generate-catalog.cjs` reads the quick reference and every module page of the 2.4 docs (syntax, default, context, override, status, module, compatibility, description) and the command tables of the pinned httpd release (`AP_INIT_TAKE1`, `AP_INIT_FLAG`, mod_ssl's `SSL_CMD_*`, …) for the exact argument count `apachectl -t` enforces. Directives that the command table accepts in every scope (`OR_*`) but whose docs list fewer contexts (for example `RemoveType` at server level) get those contexts added, so the docs never make a valid config fail.

`ContextResolver` maps a position to the docs' vocabulary: `server config` at the top of a main file, `virtual host` inside `<VirtualHost>`, `directory` inside `<Directory>`, `<Location>`, `<Files>`, `<If>` and their `Match` forms, `proxy section` inside `<Proxy>`, and `.htaccess` everywhere in a `.htaccess` file. `<IfModule>`, `<IfDefine>`, `<IfVersion>`, `<Limit>`, `<RequireAll>` and friends are transparent. `<Macro>` bodies and third-party sections are opaque and not checked. A file whose top level has no server-only directive (such as `Listen` or `<VirtualHost>`) may be included anywhere, so its top level accepts every context.

## Validation rules

| Rule | File |
| --- | --- |
| Parse errors | `validation/rules/structureRule.ts` |
| Unknown / out of context / `.htaccess` and AllowOverride / section syntax / argument count / On-Off | `validation/rules/directiveRule.ts` |
| mod_rewrite flags, argument lines, regexes, `^/` in per-directory context, dangling conditions | `validation/rules/rewriteRule.ts`, `rewrite/` |
| Missing certificate files (information) | `validation/rules/missingCertificateRule.ts` |
| Mozilla TLS lint (`tls-*`, see [tls-lint.md](tls-lint.md)) | `validation/rules/tlsRule.ts`, `validation/tls/` |
| Security lint (`sec-*`, see [security-lint.md](security-lint.md)) | `validation/rules/securityRule.ts` |
| Certificate contents (`cert-*`, see [certificates.md](certificates.md)) | `validation/rules/certificateRule.ts`, `certificates/` |

`validation/suppression.ts` drops diagnostics silenced by `# gmm-lint-disable-next-line` comments. Rules that have a safe fix put it in `Diagnostic.data`; `codeactions/quickFixProvider.ts` turns it into a quick fix.

`apacheShape.ts` turns validation off for files that are not Apache at all (most statements are not Apache directives), because `sites-available/` and `conf.d/` also hold nginx and other servers' files.

## Formatter

`formatting/formatter.ts` computes an indentation level per logical line from the section tags and only rewrites leading/trailing whitespace. Continuation lines are frozen. The output always has the same lines and the same non-whitespace characters as the input.

## CertView

The server offers an `apache.openInCertView` CodeLens for certificate directives whose file exists, with the expiry of served certificates, and a command link in the certificate hover (the client trusts only that command in server markdown). `certificates/` reads files through `navigation/workspaceFiles.ts`, which refuses paths outside the workspace unless `apache.certificates.allowOutsideWorkspace` is on. The client removes those lenses when the `gmm.certview` extension is not installed, and the command calls `certview.openCertificate` with the file URI.
