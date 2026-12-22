import { ChildProcess, spawn } from 'child_process';
import * as esbuild from 'esbuild';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createMessageConnection, MessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node';

const FOREIGN: Record<string, string> = {
  'nginx site': `server {
        listen 80;
        location / {
                proxy_pass http://127.0.0.1:8080;
        }
}
`,
  'Dovecot 10-ssl.conf': `ssl = required
ssl_cert = </etc/dovecot/dovecot.pem
service imap-login {
        inet_listener imaps {
                port = 993
        }
}
`,
  'supervisor program': `[program:web]
command=/usr/bin/node server.js
        --port 3000
autostart=true
environment=A="1",B="2"
`,
  'Logstash pipeline': `input {
      beats { port => 5044 }
}
filter {
      grok { match => { "message" => "%{COMBINEDAPACHELOG}" } }
}
output {
      elasticsearch { hosts => ["localhost:9200"] }
}
`,
};

describe('formatting requests', () => {
  let tmp: string;
  let child: ChildProcess;
  let connection: MessageConnection;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'apache-format-'));
    const bundle = path.join(tmp, 'server.js');
    await esbuild.build({
      entryPoints: [path.join(__dirname, '../../server/src/server.ts')],
      bundle: true,
      outfile: bundle,
      format: 'cjs',
      platform: 'node',
      logLevel: 'silent',
    });
    child = spawn(process.execPath, [bundle, '--stdio'], { stdio: ['pipe', 'pipe', 'inherit'] });
    connection = createMessageConnection(new StreamMessageReader(child.stdout!), new StreamMessageWriter(child.stdin!));
    connection.onRequest(() => null);
    connection.listen();
    await connection.sendRequest('initialize', { processId: process.pid, rootUri: null, capabilities: {} });
    await connection.sendNotification('initialized', {});
  }, 60_000);

  afterAll(() => {
    connection?.dispose();
    child?.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function format(name: string, text: string): Promise<unknown[]> {
    const uri = `file:///etc/httpd/conf.d/${encodeURIComponent(name)}.conf`;
    await connection.sendNotification('textDocument/didOpen', { textDocument: { uri, languageId: 'apache', version: 1, text } });
    return connection.sendRequest('textDocument/formatting', { textDocument: { uri }, options: { tabSize: 2, insertSpaces: true } });
  }

  it.each(Object.entries(FOREIGN))('leaves a foreign file alone: %s', async (name, text) => {
    expect(await format(name, text)).toEqual([]);
  });

  it('still formats an Apache file', async () => {
    expect(await format('site', '<VirtualHost *:80>\nServerName a.test\n</VirtualHost>\n')).not.toEqual([]);
  });

  it('still formats an Apache file above the validation line limit', async () => {
    expect(await format('large', `<VirtualHost *:80>\nServerName a.test\n${'# note\n'.repeat(10_100)}</VirtualHost>\n`)).not.toEqual([]);
  });
});
