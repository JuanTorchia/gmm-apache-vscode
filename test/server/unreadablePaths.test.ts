import { ChildProcess, spawn } from 'child_process';
import * as esbuild from 'esbuild';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { createMessageConnection, MessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node';
import { nodeFileSystem } from '../../server/src/navigation/pathResolver';

interface PublishDiagnosticsParams {
  uri: string;
  diagnostics: { message: string }[];
}

// POSIX permissions only: root ignores file modes and Windows does not map chmod to ACLs.
const describeAsUser = process.platform === 'win32' || process.getuid?.() === 0 ? describe.skip : describe;

describeAsUser('paths the user cannot read', () => {
  let tmp: string;
  let locked: string;

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'apache-eacces-'));
    locked = path.join(tmp, 'private');
    fs.mkdirSync(locked);
    fs.writeFileSync(path.join(locked, 'server.key'), '');
    fs.chmodSync(locked, 0o000);
  });

  afterAll(() => {
    fs.chmodSync(locked, 0o700);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('treats entries below an unreadable directory as missing', () => {
    expect(nodeFileSystem.isFile(path.join(locked, 'server.key'))).toBe(false);
    expect(nodeFileSystem.isDirectory(path.join(locked, 'sub'))).toBe(false);
    expect(nodeFileSystem.list(locked)).toEqual([]);
  });

  describe('language server process', () => {
    let child: ChildProcess;
    let connection: MessageConnection;
    const waiters = new Map<string, (params: PublishDiagnosticsParams) => void>();

    beforeAll(async () => {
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
      connection.onNotification('textDocument/publishDiagnostics', (params: PublishDiagnosticsParams) => {
        waiters.get(params.uri)?.(params);
      });
      connection.onRequest(() => null);
      connection.listen();
      await connection.sendRequest('initialize', { processId: process.pid, rootUri: pathToFileURL(tmp).href, capabilities: {} });
      await connection.sendNotification('initialized', {});
    }, 60_000);

    afterAll(() => {
      connection?.dispose();
      child?.kill();
    });

    function open(name: string, text: string): Promise<PublishDiagnosticsParams> {
      const uri = pathToFileURL(path.join(tmp, name)).href;
      const result = new Promise<PublishDiagnosticsParams>((resolve, reject) => {
        waiters.set(uri, resolve);
        child.once('exit', (code) => reject(new Error(`language server exited with code ${code}`)));
      });
      void connection.sendNotification('textDocument/didOpen', { textDocument: { uri, languageId: 'apache', version: 1, text } });
      return result;
    }

    it('keeps publishing diagnostics after validating a reference into the directory', async () => {
      const first = await open(
        'default-ssl.conf',
        `<VirtualHost *:443>\n  SSLEngine on\n  SSLCertificateKeyFile ${locked}/server.key\n  IncludeOptional ${locked}/*.conf\n</VirtualHost>\n`
      );
      expect(first.diagnostics.some((d) => d.message.startsWith(`File not found: ${locked}/server.key`))).toBe(true);

      const second = await open('other.conf', 'BogusDirective on\n');
      expect(second.diagnostics.some((d) => d.message.includes('BogusDirective'))).toBe(true);
      expect(child.exitCode).toBeNull();
    }, 30_000);
  });
});
