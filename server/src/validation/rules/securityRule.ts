import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver-types';
import { TRANSPARENT_SECTIONS } from '../../catalog/context';
import { Directive } from '../../parser/ast';
import { walkDirectives } from '../../parser/parser';
import { Codes, diagnostic, Rule, RuleContext } from './shared';

const STATUS_HANDLERS = new Set(['server-status', 'server-info', 'balancer-manager', 'ldap-status']);

/**
 * Apache misconfigurations that expose information or access (docs/security-lint.md).
 * Every rule fires only on what the file itself says, so stock distribution
 * configs and settings that may come from an included file stay silent.
 */
export const securityRule: Rule = (context) => {
  const { security } = context.options;
  if (!security.enabled) return [];
  const diagnostics: Diagnostic[] = [];
  const all = [...walkDirectives(context.document.directives)].filter((d) => !context.contexts.contextOf(d).opaque);
  const serverTokensFull = all.some((d) => d.key === 'servertokens' && d.args[0]?.value.toLowerCase() === 'full');

  for (const directive of all) {
    switch (directive.key) {
      case 'options':
        diagnostics.push(...optionsIndexes(context, directive));
        break;
      case 'servertokens':
        if (directive.args[0]?.value.toLowerCase() === 'full') {
          diagnostics.push(diagnostic(directive.args[0].range, 'ServerTokens Full sends the Apache version, OS and module versions (e.g. "Apache/2.4.62 (Debian) OpenSSL/3.0.15") in every Server header. Use ServerTokens Prod.', Codes.secServerTokens, DiagnosticSeverity.Information));
        }
        break;
      case 'serversignature': {
        const value = directive.args[0]?.value.toLowerCase();
        if (value === 'email' || (value === 'on' && serverTokensFull)) {
          const reason = value === 'email' ? 'adds a mailto: link with the ServerAdmin address to every error page' : 'prints the full version string set by ServerTokens Full on every error page';
          diagnostics.push(diagnostic(directive.args[0].range, `ServerSignature ${directive.args[0].value} ${reason}. Use ServerSignature Off.`, Codes.secServerSignature, DiagnosticSeverity.Information));
        }
        break;
      }
      case 'traceenable': {
        const value = directive.args[0]?.value.toLowerCase();
        if (value === 'on' || value === 'extended') {
          diagnostics.push(diagnostic(directive.args[0].range, `TraceEnable ${directive.args[0].value} answers TRACE requests by echoing them back, including cookies and authorization headers (cross-site tracing). Use TraceEnable Off.`, Codes.secTraceEnable, DiagnosticSeverity.Information));
        }
        break;
      }
      case 'directory':
        diagnostics.push(...rootDirectoryGranted(directive));
        break;
      case 'proxyrequests':
        diagnostics.push(...openProxy(context, directive));
        break;
      case 'sethandler':
        diagnostics.push(...statusPublic(directive));
        break;
    }
  }
  return diagnostics.filter((d) => !security.disabledRules.includes(String(d.code)));
};

/**
 * `Options Indexes` lists the files of a directory that has no index document. Stock
 * configs enable it at server level for the distribution's default document root, so
 * only virtual hosts, `<Location>` sections and `.htaccess` files are reported.
 */
function optionsIndexes(context: RuleContext, directive: Directive): Diagnostic[] {
  const where = context.contexts.contextOf(directive);
  const scoped = where.names.includes('.htaccess') || insideVirtualHost(directive) || where.section?.key === 'location';
  if (!scoped) return [];
  const enabling = directive.args.find((arg) => /^\+?indexes$/i.test(arg.value) || /^all$/i.test(arg.value));
  if (!enabling) return [];
  return [
    diagnostic(
      enabling.range,
      `${enabling.value} turns on directory listings: any directory without an index file shows all its files (backups, .git, uploads). Remove it or use -Indexes.`,
      Codes.secOptionsIndexes,
      DiagnosticSeverity.Information
    ),
  ];
}

/** `<Directory />` with `Require all granted` opens the whole file system to Alias, symlinks and .htaccess mistakes. */
function rootDirectoryGranted(section: Directive): Diagnostic[] {
  if (section.args.length !== 1 || section.args[0].value !== '/') return [];
  const grant = directChildren(section).find(
    (d) => (d.key === 'require' && d.args.length === 2 && /^all$/i.test(d.args[0].value) && /^granted$/i.test(d.args[1].value)) ||
      (d.key === 'allow' && d.args.length === 2 && /^from$/i.test(d.args[0].value) && /^all$/i.test(d.args[1].value))
  );
  if (!grant) return [];
  return [
    diagnostic(
      grant.nameToken.range,
      '<Directory /> grants access to the whole file system: any Alias, symlink or misplaced DocumentRoot can expose system files. Use "Require all denied" here and grant access per directory.',
      Codes.secRootDirectoryGranted,
      DiagnosticSeverity.Warning
    ),
  ];
}

/** `ProxyRequests On` without any `<Proxy>` access control makes the server an open forward proxy. */
function openProxy(context: RuleContext, directive: Directive): Diagnostic[] {
  if (directive.args[0]?.value.toLowerCase() !== 'on') return [];
  const all = [...walkDirectives(context.document.directives)];
  if (all.some((d) => d.key === 'proxy' || d.key === 'proxymatch' || d.key === 'include' || d.key === 'includeoptional')) return [];
  return [
    diagnostic(
      directive.args[0].range,
      'ProxyRequests On without a <Proxy> section that restricts access turns this server into an open forward proxy for anyone. Restrict it with <Proxy "*"> Require ip … </Proxy>, or use ProxyRequests Off for a reverse proxy.',
      Codes.secOpenProxy,
      DiagnosticSeverity.Warning
    ),
  ];
}

/** `SetHandler server-status` (or server-info, balancer-manager) in a section that grants access to everyone. */
function statusPublic(directive: Directive): Diagnostic[] {
  const handler = directive.args[0]?.value.toLowerCase();
  if (!handler || !STATUS_HANDLERS.has(handler)) return [];
  const section = enclosingSection(directive);
  if (!section) return [];
  const grantsAll = directChildren(section).some((d) => d.key === 'require' && d.args.length === 2 && /^all$/i.test(d.args[0].value) && /^granted$/i.test(d.args[1].value));
  if (!grantsAll) return [];
  return [
    diagnostic(
      directive.args[0].range,
      `${directive.args[0].value} is reachable by everyone ("Require all granted"): it reveals client IPs, requested URLs and internals${handler === 'balancer-manager' ? ', and lets anyone change the balancer' : ''}. Use "Require local" or "Require ip …".`,
      Codes.secStatusPublic,
      DiagnosticSeverity.Warning
    ),
  ];
}

function insideVirtualHost(directive: Directive): boolean {
  for (let level = directive.parent; level; level = level.parent) if (level.key === 'virtualhost') return true;
  return false;
}

function enclosingSection(directive: Directive): Directive | undefined {
  let level = directive.parent;
  while (level && TRANSPARENT_SECTIONS.has(level.key) && !level.key.startsWith('require')) level = level.parent;
  return level;
}

/** Children of a section, looking through `<IfModule>`, `<RequireAll>` and other transparent sections. */
function directChildren(section: Directive): Directive[] {
  return (section.block?.children ?? []).flatMap((d) => (d.block && TRANSPARENT_SECTIONS.has(d.key) && d.key.startsWith('if') ? directChildren(d) : [d]));
}

