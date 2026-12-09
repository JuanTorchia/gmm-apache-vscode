# Examples

Open this folder in VS Code and choose **Apache** as the language when a custom filename is not detected automatically.

| Scenario | File | What it demonstrates |
| --- | --- | --- |
| Secure virtual host | [`virtual-host/app.conf`](virtual-host/app.conf) | Completion, hover, outline, formatting, navigation and a production-shaped HTTP→HTTPS setup. |
| Expected diagnostics | [`diagnostics/broken.conf`](diagnostics/broken.conf) | Context, spelling, rewrite-flag and unclosed-section diagnostics. |
| TLS lint | [`tls/weak-tls.conf`](tls/weak-tls.conf) | An expected obsolete-protocol finding and its quick fix. |
| `.htaccess` and conversions | [`conversion/.htaccess`](conversion/.htaccess) | Front-controller rewrites and the nginx/Caddy conversion commands. |
| Certificate inspection | [`certificates/app.conf`](certificates/app.conf) | Certificate hover, CertView CodeLens and a safe, expected missing-key diagnostic. |

`# EXPECT:` comments are executable documentation. Integration tests open every file with the real extension and compare the exact diagnostic codes.
