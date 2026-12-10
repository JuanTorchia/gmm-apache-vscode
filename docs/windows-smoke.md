# Windows smoke test: httpd and conversion workflows

The optional checks in [development.md](development.md) use Docker and Linux
images: `scripts/check-with-httpd.sh` tests real Apache builds and
`npm run converter:validate` runs `nginx -t` and `caddy adapt`. CI builds on
Windows but does not run either workflow there.

This page repeats the parts that do not need Linux, using native Windows
binaries:

- Apache Lounge httpd for `httpd -t` on `test/fixtures/kitchen-sink.conf` and
  for serving the `.htaccess` corpus with `AllowOverride All`;
- nginx/Windows for `nginx -t` on the generated nginx configurations;
- Caddy for Windows for `caddy adapt` on the generated Caddyfiles.

It is a manual smoke test, not a replacement for `npm run check`, the Docker
checks or the distro stock-config checks. The commands deliberately use a
scratch path with a space (`%TEMP%\gmm smoke`) so that quoting mistakes fail
immediately.

## Versions used

| Tool | Version | Notes |
| --- | --- | --- |
| Windows | 11 Pro, build 26300 | |
| PowerShell | 5.1.26100.9818 | The snippets are compatible with Windows PowerShell 5.1 and PowerShell 7; both were used. |
| Node.js | 26.5.0 | The repository requires Node.js 22 or newer; CI uses 24.x. |
| npm | 11.17.0 | |
| Apache httpd | 2.4.72 (Win64) | Apache Lounge VS18 build dated 8 Dec 2026. `httpd:2.4` is documented as 2.4.71 in [development.md](development.md). |
| nginx | 1.30.9 | Current stable Windows build; the Docker script pins `nginx:1.29-alpine`. |
| Caddy | 2.11.9 | Exactly the version pinned by `scripts/validate-conversions.cjs`. |
| Docker | not installed | The Docker-based scripts could not be run on this host. |

## 0. Build the extension and download the tools

Run the commands from the repository root. `npm run compile` creates
`server/out/conversion/converter.js`, which the corpus generator below uses.

```powershell
$repo = 'C:\path\to\gmm-apache-vscode'   # change this; no trailing backslash
Set-Location $repo

npm ci
npm ci --legacy-peer-deps --prefix client
npm ci --legacy-peer-deps --prefix server
npm run compile
```

Download and unpack the three tools into the scratch directory:

```powershell
$scratch = Join-Path $env:TEMP 'gmm smoke'
$tools = Join-Path $scratch 'tools'
$work = Join-Path $scratch 'work'
New-Item -ItemType Directory -Force -Path $tools, $work | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding -ArgumentList $false

curl.exe -L --fail --silent --show-error -o (Join-Path $tools 'httpd.zip') `
  'https://www.apachelounge.com/download/VS18/binaries/httpd-2.4.72-261209-Win64-VS18.zip'
curl.exe -L --fail --silent --show-error -o (Join-Path $tools 'nginx.zip') `
  'https://nginx.org/download/nginx-1.30.9.zip'
curl.exe -L --fail --silent --show-error -o (Join-Path $tools 'caddy.zip') `
  'https://github.com/caddyserver/caddy/releases/download/v2.11.9/caddy_2.11.9_windows_amd64.zip'

Expand-Archive -Path (Join-Path $tools 'httpd.zip') -DestinationPath $tools -Force
Expand-Archive -Path (Join-Path $tools 'nginx.zip') -DestinationPath $tools -Force
Expand-Archive -Path (Join-Path $tools 'caddy.zip') -DestinationPath (Join-Path $tools 'caddy') -Force
```

Apache Lounge binaries need the current Microsoft Visual C++
redistributable linked from the [Apache Lounge download page](https://www.apachelounge.com/download/).
The ZIPs extract to `Apache24`, `nginx-1.30.9` and `caddy\caddy.exe`.

Check the exact versions before testing:

```powershell
& (Join-Path $tools 'Apache24\bin\httpd.exe') -v
& (Join-Path $tools 'nginx-1.30.9\nginx.exe') -v
& (Join-Path $tools 'caddy\caddy.exe') version
```

Expected:

```text
Server version: Apache/2.4.72 (Win64)
Apache Lounge VS18 Server built:   Dec  8 2026 09:21:57
nginx version: nginx/1.30.9
v2.11.9 h1:bhZtcRKQOq0fuLvEgCdPYvUxXyGn9kzjG4lh2332DTE=
```

`nginx -v` writes to stderr; that is normal.

## 1. Apache httpd

### How Apache finds its files on Windows

The Apache Lounge `conf/httpd.conf` starts with:

```apache
Define SRVROOT "C:/Apache24"
ServerRoot "${SRVROOT}"
```

`ServerRoot` is the base for every relative path in the configuration:
`conf/extra/*.conf`, `logs/error_log`, `htdocs`, and relative `Include`
paths. It is not the directory containing the configuration file and not the
PowerShell current directory. If the ZIP is extracted anywhere other than
`C:\Apache24`, rewrite `Define SRVROOT` before testing, as the script below
does. Paths in the configuration use forward slashes, which also avoids
backslash escaping inside quoted `Include` lines.

Two Windows-specific differences matter:

- Apache Lounge writes commented modules as `# LoadModule ...` (with a
  space). The `sed` expression in `scripts/check-with-httpd.sh` only matches
  `#LoadModule`; the PowerShell version below allows optional whitespace.
- `test/fixtures/kitchen-sink.conf` defines
  `Define SITE_ROOT /usr/local/apache2/htdocs`. On Windows, `httpd -t` emits
  `AH00112: Warning: DocumentRoot [...] does not exist` for that Linux path.
  The warning is expected and the exit code is still 0.

### Kitchen-sink configuration test

This mirrors the first part of `scripts/check-with-httpd.sh`: enable the same
modules, set `AllowOverride All`, include `kitchen-sink.conf`, and run
`httpd -t -f <config>`.

```powershell
$ErrorActionPreference = 'Continue'
$dst = Join-Path $work 'Apache24'
if (Test-Path $dst) { Remove-Item -LiteralPath $dst -Recurse -Force }
Copy-Item -LiteralPath (Join-Path $tools 'Apache24') -Destination $dst -Recurse

$conf = Join-Path $dst 'conf\httpd.conf'
$serverRoot = ($dst -replace '\\', '/')
$text = Get-Content -LiteralPath $conf -Raw
$text = $text.Replace('Define SRVROOT "C:/Apache24"', 'Define SRVROOT "' + $serverRoot + '"')

$modules = @(
  'rewrite', 'headers', 'expires', 'deflate', 'filter', 'mime_magic',
  'negotiation', 'setenvif', 'include', 'autoindex', 'env', 'brotli',
  'proxy', 'proxy_http', 'proxy_fcgi', 'proxy_balancer', 'proxy_wstunnel',
  'lbmethod_byrequests', 'slotmem_shm', 'macro', 'version', 'status',
  'auth_basic', 'authn_file', 'logio'
)
foreach ($module in $modules) {
  $text = $text -replace ('(?m)^#\s*(LoadModule ' + $module + '_module)'), '$1'
}
$text = $text -replace 'AllowOverride None', 'AllowOverride All'
$text += [Environment]::NewLine + 'ServerName localhost'
$fixture = (Join-Path $repo 'test\fixtures\kitchen-sink.conf') -replace '\\', '/'
$text += [Environment]::NewLine + 'Include "' + $fixture + '"'
[System.IO.File]::WriteAllText($conf, $text, $utf8)

$kitchen = Join-Path $dst 'conf\kitchen.conf'
Copy-Item -LiteralPath $conf -Destination $kitchen -Force

$httpd = Join-Path $dst 'bin\httpd.exe'
$output = & $httpd -t -f $kitchen 2>&1
$exit = $LASTEXITCODE
$output
"exit=$exit"
if ($exit -ne 0 -or (($output | Out-String) -notmatch 'Syntax OK')) {
  throw 'httpd -t failed'
}
```

Expected (the drive letter in the warning depends on the host):

```text
AH00112: Warning: DocumentRoot [C:/usr/local/apache2/htdocs] does not exist
Syntax OK
exit=0
```

### Serve the `.htaccess` corpus

Apache reads a `.htaccess` file only when a request maps to its directory, so
`httpd -t` cannot validate the corpus. Like the shell script, copy each
fixture's `.htaccess` next to an `index.html`, start httpd, request the page,
and check the error log.

```powershell
$ErrorActionPreference = 'Continue'
$fixtures = Join-Path $repo 'test\fixtures\htaccess'
foreach ($dir in Get-ChildItem -LiteralPath $fixtures -Directory) {
  $target = Join-Path $dst ('htdocs\' + $dir.Name)
  New-Item -ItemType Directory -Force -Path $target | Out-Null
  Copy-Item -LiteralPath (Join-Path $dir.FullName '.htaccess') -Destination $target -Force
  Set-Content -LiteralPath (Join-Path $target 'index.html') -Value 'ok' -NoNewline
}

$serve = Join-Path $dst 'conf\serve.conf'
$serveText = Get-Content -LiteralPath $conf -Raw
$serveText = $serveText -replace '(?m)^Listen\s+\d+', 'Listen 18080'
[System.IO.File]::WriteAllText($serve, $serveText, $utf8)

& $httpd -t -f $serve 2>&1 | Select-Object -Last 1
if ($LASTEXITCODE -ne 0) { throw 'serve.conf failed httpd -t' }

$errLog = Join-Path $dst 'logs\error_log'
if (Test-Path $errLog) { Remove-Item -LiteralPath $errLog }

# Start-Process joins ArgumentList entries with spaces. Quote the path yourself:
# an array such as @('-f', $serve) loses the quotes when $serve contains spaces.
$process = Start-Process -FilePath $httpd -ArgumentList ('-f "' + $serve + '"') `
  -PassThru -WindowStyle Hidden
Start-Sleep -Seconds 2

$failed = $false
foreach ($name in 'codeigniter', 'h5bp', 'laravel', 'symfony', 'wordpress') {
  try {
    $response = Invoke-WebRequest -UseBasicParsing `
      -Uri ('http://127.0.0.1:18080/' + $name + '/index.html') -TimeoutSec 10
    "${name}: HTTP $($response.StatusCode)"
    if ($response.StatusCode -ne 200) { $failed = $true }
  } catch {
    "${name}: FAILED $($_.Exception.Message)"
    $failed = $true
  }
}

Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
Get-Process -Name httpd -ErrorAction SilentlyContinue |
  Where-Object { $_.Path -like ($dst + '*') } |
  Stop-Process -Force -ErrorAction SilentlyContinue

$hits = Select-String -LiteralPath $errLog -Pattern '\.htaccess' -CaseSensitive:$false
if ($hits) {
  "ERROR_LOG_HITS: $($hits.Count)"
  $hits | ForEach-Object { $_.Line }
  $failed = $true
} else {
  'ERROR_LOG_HITS: 0'
}
if ($failed) { throw 'htaccess corpus failed' }
```

Expected:

```text
codeigniter: HTTP 200
h5bp: HTTP 200
laravel: HTTP 200
symfony: HTTP 200
wordpress: HTTP 200
ERROR_LOG_HITS: 0
```

Port 18080 is used instead of 80 because local services may already own 80 or
8080. Only the `Listen` line differs from the shell script.

The three Linux distribution checks at the end of
`scripts/check-with-httpd.sh` (`debian:stable`, `ubuntu:24.04`,
`rockylinux:9`) have no native Windows equivalent: they validate `/etc/apache2`
and `/etc/httpd` trees and package modules. Keep those in Docker or on Linux.

## 2. Generate the converter corpus

`scripts/validate-conversions.cjs` converts
`test/fixtures/htaccess/*/.htaccess` and feeds each result to Docker. The
following script does the same conversion with the same exported functions and
writes the outputs to `$work\converted`:

```powershell
$env:GMM_CONV_OUT = Join-Path $work 'converted'
New-Item -ItemType Directory -Force -Path $env:GMM_CONV_OUT | Out-Null
$generator = Join-Path $work 'convert-corpus.cjs'
$generatorScript = @'
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = process.cwd();
const { CONVERT_TO_CADDY, CONVERT_TO_NGINX, convertApache } =
  require(path.join(root, 'server/out/conversion/converter.js'));
const { parseApache } = require(path.join(root, 'server/out/parser/parser.js'));

const sourceDir = path.join(root, 'test', 'fixtures', 'htaccess');
const dest = process.env.GMM_CONV_OUT;
let count = 0;
for (const name of fs.readdirSync(sourceDir).sort()) {
  const sourceFile = path.join(sourceDir, name, '.htaccess');
  if (!fs.existsSync(sourceFile)) continue;
  const text = fs.readFileSync(sourceFile, 'utf8');
  const document = parseApache(text, pathToFileURL(sourceFile).href);
  count += 1;
  const stem = String(count).padStart(2, '0');
  fs.writeFileSync(path.join(dest, stem + '-' + name + '.nginx.conf'),
    convertApache(text, document, CONVERT_TO_NGINX).content, 'utf8');
  fs.writeFileSync(path.join(dest, stem + '-' + name + '.Caddyfile'),
    convertApache(text, document, CONVERT_TO_CADDY).content, 'utf8');
}
console.log('Converted ' + count + ' .htaccess files to ' + dest);
'@
[System.IO.File]::WriteAllText($generator, $generatorScript, $utf8)

Set-Location $repo
node $generator
```

Expected: `Converted 5 .htaccess files to ...\gmm smoke\work\converted`.

### nginx output

The generated nginx configuration begins with
`include /etc/nginx/mime.types;`, a path from the Linux image. nginx/Windows
resolves `/etc/...` against the root of the current drive, so it cannot find
that file. Stage a copy and replace only that line with the `mime.types` that
ships in the nginx ZIP. The Windows build also expects the prefix's `logs` and
`temp` directories to exist before `nginx -t` will pass.

One fixture needs a Windows-only tuning: the h5bp output contains MIME map
keys longer than the Windows build's default `map_hash_bucket_size 32`.
nginx/Windows rejects it with:

```text
nginx: [emerg] could not build map_hash, you should increase map_hash_bucket_size: 32
```

The Docker image accepts the same file. Add `map_hash_bucket_size 64;` to the
staged h5bp copy only; it changes no routing or response behavior.

```powershell
$ErrorActionPreference = 'Continue'
$nginxDir = Join-Path $tools 'nginx-1.30.9'
$nginxExe = Join-Path $nginxDir 'nginx.exe'
$stage = Join-Path $work 'nginx'
New-Item -ItemType Directory -Force -Path $stage, (Join-Path $stage 'logs'),
  (Join-Path $stage 'temp') | Out-Null

$mime = ((Join-Path $nginxDir 'conf\mime.types') -replace '\\', '/')
$prefix = ($stage -replace '\\', '/') + '/'
$failed = 0
foreach ($file in Get-ChildItem -LiteralPath $env:GMM_CONV_OUT -Filter '*.nginx.conf' |
  Sort-Object Name) {
  $target = Join-Path $stage $file.Name
  $text = Get-Content -LiteralPath $file.FullName -Raw
  $text = $text -replace 'include /etc/nginx/mime.types;', ('include "' + $mime + '";')
  if ($file.Name -like '*h5bp*') {
    $text = $text -replace '(?m)^http \{',
      ('http {' + [Environment]::NewLine + '  map_hash_bucket_size 64;')
  }
  [System.IO.File]::WriteAllText($target, $text, $utf8)

  $output = & $nginxExe -t -p $prefix -c $target 2>&1
  $exit = $LASTEXITCODE
  "$($file.Name): exit=$exit"
  $output | ForEach-Object { "  $_" }
  if ($exit -ne 0) { $failed += 1 }
}
if ($failed -ne 0) { throw "$failed nginx configurations failed" }
```

Expected for every generated file:

```text
nginx: the configuration file ... syntax is ok
nginx: configuration file ... test is successful
```

### Caddy output

`caddy adapt` parses the generated Caddyfile and prints the adapted JSON
configuration. No file staging is needed. The converter output is intentionally
not `caddy fmt`-formatted, so Caddy logs a formatting warning on stderr; the
command still succeeds. `scripts/validate-conversions.cjs` only checks the exit
status, so this matches the Docker behavior.

```powershell
$ErrorActionPreference = 'Continue'
$caddyExe = Join-Path $tools 'caddy\caddy.exe'
$failed = 0
foreach ($file in Get-ChildItem -LiteralPath $env:GMM_CONV_OUT -Filter '*.Caddyfile' |
  Sort-Object Name) {
  $jsonFile = Join-Path $work ($file.Name + '.json')
  $errFile = Join-Path $work ($file.Name + '.stderr')
  & $caddyExe adapt --config $file.FullName --adapter caddyfile 1> $jsonFile 2> $errFile
  $exit = $LASTEXITCODE
  $validJson = $true
  try { $null = (Get-Content -LiteralPath $jsonFile -Raw) | ConvertFrom-Json }
  catch { $validJson = $false }
  "$($file.Name): exit=$exit JSON=$validJson"
  if ($exit -ne 0 -or -not $validJson) { $failed += 1 }
}
if ($failed -ne 0) { throw "$failed Caddyfiles failed" }
```

Expected for every generated file:

```text
01-codeigniter.Caddyfile: exit=0 JSON=True
02-h5bp.Caddyfile: exit=0 JSON=True
03-laravel.Caddyfile: exit=0 JSON=True
04-symfony.Caddyfile: exit=0 JSON=True
05-wordpress.Caddyfile: exit=0 JSON=True
```

The stderr log contains a warning such as:

```text
Caddyfile input is not formatted; run 'caddy fmt --overwrite' to fix inconsistencies
```

## Recorded results

The procedure above was run on 10 December 2026 on Windows 11 Pro build
26300 with Windows PowerShell 5.1.26100.9818 (also checked with PowerShell
7.7.0), Node.js 26.5.0, npm 11.17.0, Apache httpd 2.4.72 (Win64), nginx 1.30.9
and Caddy 2.11.9:

- `httpd -t` on `kitchen-sink.conf`: exit 0, `Syntax OK`, plus the expected
  `AH00112` warning for `/usr/local/apache2/htdocs`.
- `.htaccess` corpus: all five sites answered HTTP 200 and the error log had
  no `.htaccess` entries.
- `nginx -t`: all five staged configurations reported `syntax is ok` and
  `test is successful` (exit 0), with the h5bp tuning described above.
- `caddy adapt`: all five Caddyfiles produced valid JSON and exit 0, with the
  non-fatal formatting warning.

Docker was not installed on the recording host, so
`scripts/check-with-httpd.sh` and `npm run converter:validate` themselves were
not run. The native checks above cover the same fixtures, but the distro
stock-config checks and the exact Docker tool versions remain Docker-only.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `httpd: Could not reliably determine the server's fully qualified domain name` | No `ServerName` | The script adds `ServerName localhost`. |
| `AH00526: Syntax error ... Invalid address or port` | `Listen` was edited twice or has a bad value | Re-copy `httpd.conf` and replace `^Listen\s+\d+` once. |
| `httpd` exits immediately when started with `Start-Process` | The config path was split at the space | Pass one quoted argument string: `('-f "' + $path + '"')`. |
| `CreateFile() ".../etc/nginx/mime.types" failed` | Generated nginx config uses the container path | Replace only that include with the Windows `conf/mime.types` path. |
| `CreateDirectory() ".../temp/client_body_temp" failed` | Prefix `temp` directory missing | Create `logs` and `temp` under the `-p` prefix. |
| `could not build map_hash` on h5bp | Windows default `map_hash_bucket_size` is 32 | Add `map_hash_bucket_size 64;` to the staged h5bp copy. |
| Caddy prints a formatting warning | Converter output is not `caddy fmt` style | Ignore; exit status is 0 and JSON is valid. |