// eslint-disable-next-line @typescript-eslint/no-require-imports
const { htmlToMarkdown, parseModulePage, parseCommandTables, sourceContexts } = require('../../scripts/generate-catalog.cjs');

const PAGE = `
<div class="directive-section"><h2 id="exampledir"><span id="ExampleDir">ExampleDir</span> Directive <a title="Permanent link" href="#exampledir" class="permalink">&para;</a></h2>
<table class="directive">
<tr><th><a href="directive-dict.html#Description">Description:</a></th><td>Sets the example</td></tr>
<tr><th><a href="directive-dict.html#Syntax">Syntax:</a></th><td><code>ExampleDir On|Off</code></td></tr>
<tr><th><a href="directive-dict.html#Default">Default:</a></th><td><code>ExampleDir Off</code></td></tr>
<tr><th><a href="directive-dict.html#Context">Context:</a></th><td>server config, virtual host, directory, .htaccess</td></tr>
<tr><th><a href="directive-dict.html#Override">Override:</a></th><td>FileInfo</td></tr>
<tr><th><a href="directive-dict.html#Status">Status:</a></th><td>Extension</td></tr>
<tr><th><a href="directive-dict.html#Module">Module:</a></th><td>mod_example</td></tr>
<tr><th><a href="directive-dict.html#Compatibility">Compatibility:</a></th><td>Available in 2.4.60 and later</td></tr>
</table>
<p>Turns the <code>example</code> on. See <a href="#other">other</a>.</p>
<div class="example"><pre class="prettyprint lang-config">ExampleDir On</pre>
</div>
</div>
<div class="top"><a href="#page-header"><img alt="top" src="../images/up.gif" /></a></div>
<div class="directive-section"><h2 id="section"><span id="Section">&lt;Section&gt;</span> Directive</h2>
<table class="directive">
<tr><th><a href="directive-dict.html#Syntax">Syntax:</a></th><td><code>&lt;Section <var>name</var>&gt; ... &lt;/Section&gt;</code></td></tr>
<tr><th><a href="directive-dict.html#Context">Context:</a></th><td>server config</td></tr>
<tr><th><a href="directive-dict.html#Status">Status:</a></th><td>Core</td></tr>
<tr><th><a href="directive-dict.html#Module">Module:</a></th><td>core</td></tr>
</table>
</div>`;

describe('catalog generator', () => {
  it('extracts syntax, default, context, override, module and description', () => {
    const [entry, section] = parseModulePage(PAGE, 'mod_example.html');
    expect(entry).toMatchObject({
      name: 'ExampleDir',
      module: 'mod_example',
      summary: 'Sets the example',
      syntax: 'ExampleDir On|Off',
      default: 'ExampleDir Off',
      contexts: ['server config', 'virtual host', 'directory', '.htaccess'],
      override: 'FileInfo',
      status: 'Extension',
      compatibility: 'Available in 2.4.60 and later',
      url: 'https://httpd.apache.org/docs/2.4/mod/mod_example.html#exampledir',
    });
    expect(entry.description).toContain('Turns the `example` on. See [other](https://httpd.apache.org/docs/2.4/mod/mod_example.html#other).');
    expect(entry.description).toContain('```apache\nExampleDir On\n```');
    expect(section).toMatchObject({ name: 'Section', section: true, syntax: '<Section name> ... </Section>', contexts: ['server config'] });
  });

  it('sanitizes malformed markup and unsafe links in generated documentation', () => {
    const markdown = htmlToMarkdown(
      '<p>Safe <script>alert(1)</script> text.</p><p><a href="javascript:alert(2)"><strong>unsafe link</strong></a></p><pre>&lt;Directory /srv/www&gt;</pre>',
      'https://httpd.apache.org/docs/2.4/mod/core.html',
    );
    expect(markdown).toContain('Safe text.');
    expect(markdown).toContain('unsafe link');
    expect(markdown).toContain('```apache\n<Directory /srv/www>\n```');
    expect(markdown).not.toMatch(/<script|javascript:|alert\(/i);
  });

  it('reads argument shapes from httpd command tables, including mod_ssl macros', () => {
    const source = `
      AP_INIT_TAKE1("DocumentRoot", set_document_root, NULL, RSRC_CONF, "Root"),
      AP_INIT_FLAG( "RewriteEngine", cmd_rewriteengine, NULL, OR_FILEINFO, "On or Off"),
      SSL_CMD_SRV(Protocol, RAW_ARGS, "Enable or disable various SSL protocols")
      SSL_CMD_ALL(CipherSuite, TAKE12, "Colon-delimited list of permitted SSL Ciphers")`;
    expect(Object.fromEntries(parseCommandTables(source))).toEqual({
      DocumentRoot: { kind: 'TAKE1', mask: 'RSRC_CONF' },
      RewriteEngine: { kind: 'FLAG', mask: 'OR_FILEINFO' },
      SSLProtocol: { kind: 'RAW_ARGS', mask: 'RSRC_CONF' },
      SSLCipherSuite: { kind: 'TAKE12', mask: 'RSRC_CONF|OR_AUTHCFG' },
    });
  });

  it('handles commas inside data arguments and mod_ssl per-directory macros', () => {
    const source = `
      AP_INIT_ITERATE("RemoveType", remove_extension_type,
        (void *)APR_OFFSETOF(extension_info, forced_type), OR_FILEINFO,
        "one or more file extensions"),
      SSL_CMD_DIR(RequireSSL, AUTHCFG, NO_ARGS, "Require the SSL protocol for the per-directory context")`;
    expect(Object.fromEntries(parseCommandTables(source))).toEqual({
      RemoveType: { kind: 'ITERATE', mask: 'OR_FILEINFO' },
      SSLRequireSSL: { kind: 'NO_ARGS', mask: 'OR_AUTHCFG' },
    });
  });

  it('widens the documented contexts only for directives every scope accepts', () => {
    expect(sourceContexts('OR_FILEINFO')).toEqual(['server config', 'virtual host', 'directory']);
    expect(sourceContexts('RSRC_CONF')).toEqual([]);
    expect(sourceContexts('OR_NONE')).toEqual([]);
  });
});
