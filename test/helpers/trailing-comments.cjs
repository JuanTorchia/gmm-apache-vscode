// Lines with a comment after the directive. test/validator/trailingComments.test.ts checks
// the diagnostics and scripts/validate-diagnostics.cjs checks that httpd agrees: `error`
// is part of what `httpd -t` prints, and cases without one must load.

const inDirectory = (body) => `<Directory "/srv">\n${body}\n</Directory>`;
const section = (name, argument) => [`<${name}> on its opening line`, `<${name} ${argument}> # note\n</${name}>`];
const accept = (cases) => cases.map(([name, config]) => ({ name, config }));
const reject = (cases) => cases.map(([name, config, error]) => ({ name, config, error }));

module.exports = [
  ...accept([
    section('Directory', '"/srv"'),
    section('DirectoryMatch', '^/srv'),
    section('Files', 'a.txt'),
    section('FilesMatch', '\\.txt$'),
    section('Location', '/a'),
    section('LocationMatch', '^/a'),
    section('VirtualHost', '*:80'),
    section('IfModule', 'mod_missing.c'),
    section('IfDefine', 'MISSING'),
    section('IfFile', '/missing'),
    section('IfDirective', 'Missing'),
    section('IfSection', 'Missing'),
    section('Proxy', 'http://backend.test/'),
    section('ProxyMatch', '^http'),
    section('Macro', 'site $name'),
    section('If', '"true"'),
    ['<ElseIf> after <If>', '<If "true">\n</If>\n<ElseIf "false"> # note\n</ElseIf>'],
    ['<Limit> and <LimitExcept>', inDirectory('<Limit GET> # note\n</Limit>\n<LimitExcept GET> # note\n</LimitExcept>')],
    ['no space before the comment', '<Directory "/srv"># note\n</Directory>'],
    ['quotes in the comment of a section', '<Directory "/srv"> # don\'t touch "this\n</Directory>'],
    ['">" in a quoted argument', '<LocationMatch "^/a>b"> # note\n</LocationMatch>'],
    ['a closing tag', '<Directory "/srv">\n</Directory> # end of srv'],
    ['KeepAlive', 'KeepAlive On # yes'],
    ['RewriteEngine, in lowercase', 'rewriteengine off #no'],
    ['quotes in the comment of a flag', 'KeepAlive On # don\'t "touch'],
    ['RewriteRule and RewriteCond with flags', 'RewriteCond %{HTTPS} off [NC] # plain HTTP\nRewriteRule ^ - [L] # stop here'],
  ]),
  ...reject([
    ['<IfVersion>', '<IfVersion >= 2.4> # note\n</IfVersion>', '<IfVersion takes one, two or three arguments'],
    ['<RequireAll>', inDirectory('<RequireAll> # note\nRequire all granted\n</RequireAll>'), "<RequireAll> directive missing closing '>'"],
    ['<Else>', '<If "true">\n</If>\n<Else> # note\n</Else>', "<Else> directive missing closing '>'"],
    ['a section without ">"', '<Directory "/srv" # note\n</Directory>', "<Directory> directive missing closing '>'"],
    ['a value that is not On or Off', 'KeepAlive maybe # note', 'KeepAlive must be On or Off'],
    ['only a comment', 'KeepAlive # note', 'KeepAlive must be On or Off'],
    ['a comment glued to the value', 'KeepAlive On# note', 'KeepAlive must be On or Off'],
    ['ServerAdmin', 'ServerAdmin webmaster@example.com # note', 'ServerAdmin takes one argument'],
    ['EnableSendfile, which is not a flag for httpd', 'EnableSendfile On # note', 'EnableSendfile takes one argument'],
    ['UseCanonicalName', 'UseCanonicalName Off # note', 'UseCanonicalName takes one argument'],
    ['RewriteRule without flags', 'RewriteRule ^ - # note', 'RewriteRule: bad flag delimiters'],
  ]),
];
