# Support

Use [GitHub Discussions](https://github.com/JuanTorchia/gmm-apache-vscode/discussions) for setup help, usage questions, and configuration feedback. Do not open an issue for a question.

## Bugs

Open a bug report with:

- Extension version.
- VS Code version.
- Operating system.
- Apache httpd version (`apachectl -v`), when relevant.
- A minimal sanitized Apache config or .htaccess snippet.
- Expected behavior and actual behavior.

Use the bug template: <https://github.com/JuanTorchia/gmm-apache-vscode/issues/new/choose>

## Feature Requests

Open a feature request when the change would reduce mistakes while editing Apache configs. Good requests explain the production risk, or workflow involved.

## Directive Data Updates

The directive catalog is generated from the official documentation at <https://httpd.apache.org/docs/2.4/mod/quickreference.html> with `npm run catalog:generate`. If a directive is missing or wrong, check whether httpd.apache.org already documents it; if so, regenerating the catalog fixes it. Third-party module directives are handled by the `apache.validate.ignoredDirectives` setting.

## Security Issues

Do not open public issues for vulnerabilities. See [SECURITY.md](SECURITY.md).
