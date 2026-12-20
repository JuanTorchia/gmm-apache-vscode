import { Catalog } from '../catalog/catalog';
import { Directive } from '../parser/ast';

/**
 * Directives of widely used third-party modules. They are not in the httpd docs,
 * so they are never reported as unknown and their sections are not checked.
 */
const THIRD_PARTY_PATTERNS: readonly RegExp[] = [
  /^php_(?:admin_)?(?:value|flag)$/i, // mod_php
  /^php\d*_?(?:admin_)?(?:value|flag)$/i,
  /^passenger/i, // Phusion Passenger
  /^wsgi/i, // mod_wsgi
  /^Sec[A-Z]/, // ModSecurity
  /^fcgid/i, /^fastcgi/i, // mod_fcgid, mod_fastcgi
  /^Jk[A-Z]/, // mod_jk
  /^perl/i, // mod_perl
  /^mellon/i, // mod_auth_mellon
  /^oidc/i, // mod_auth_openidc
  /^shib/i, /^shibRequire/i, // Shibboleth
  /^gssapi/i, /^krb/i, /^authgssapi/i, // mod_auth_gssapi, mod_auth_kerb
  /^rpaf/i, /^cloudflare/i, // mod_rpaf, mod_cloudflare
  /^xsendfile/i, // mod_xsendfile
  /^(?:rmode|ruidgid|rgroups|rdocumentchroot|ruid)/i, // mod_ruid2
  /^(?:assignuserid|assignuseridexpr|maxclientsvhost|nicevalue|limituidrange|limitgidrange)$/i, // mpm-itk
  /^suphp_/i, /^lsapi_/i, // suPHP, LiteSpeed
  /^modpagespeed/i, // mod_pagespeed
  /^geoip/i, /^maxminddb/i, // mod_geoip, mod_maxminddb
  /^DOS[A-Z]/, // mod_evasive
  /^qs_/i, // mod_qos
  /^(?:bandwidth|bandwidthmodule|forcebandwidthmodule|largefilelimit|maxconnection|minbandwidth|bandwidtherror)$/i, // mod_bw
  /^(?:maxconnperip|noiplimit|onlyiplimit)$/i, // mod_limitipconn
  /^svn/i, /^authzsvn/i, // mod_dav_svn
  /^CAS[A-Z]/, // mod_auth_cas
  /^authmysql/i, /^authpam/i, /^tktauth/i,
  /^lve/i, // mod_hostinglimits
  /^(?:managerbalancername|enablemcpmreceive|createbalancers|usealias|lbstatusrecalctime|maxcontext|maxnode|maxhost|maxsessionid|serveradvertise|advertise\w*|allowdisplay|enableoptions)$/i, // mod_cluster
];

/**
 * Names mod_fcgid used before 2.3.2, still accepted as aliases and still generated
 * by Virtualmin (https://httpd.apache.org/mod_fcgid/mod/mod_fcgid.html#upgrade).
 * The FastCgi* ones are covered by the pattern above.
 */
const FCGID_LEGACY_NAMES: ReadonlyMap<string, string> = new Map(
  [
    ['BusyScanInterval', 'FcgidBusyScanInterval'],
    ['BusyTimeout', 'FcgidBusyTimeout'],
    ['DefaultInitEnv', 'FcgidInitialEnv'],
    ['DefaultMaxClassProcessCount', 'FcgidMaxProcessesPerClass'],
    ['DefaultMinClassProcessCount', 'FcgidMinProcessesPerClass'],
    ['ErrorScanInterval', 'FcgidErrorScanInterval'],
    ['FastCgiAccessChecker', 'FcgidAccessChecker'],
    ['FastCgiAccessCheckerAuthoritative', 'FcgidAccessCheckerAuthoritative'],
    ['FastCgiAuthenticator', 'FcgidAuthenticator'],
    ['FastCgiAuthenticatorAuthoritative', 'FcgidAuthenticatorAuthoritative'],
    ['FastCgiAuthorizer', 'FcgidAuthorizer'],
    ['FastCgiAuthorizerAuthoritative', 'FcgidAuthorizerAuthoritative'],
    ['FCGIWrapper', 'FcgidWrapper'],
    ['IdleScanInterval', 'FcgidIdleScanInterval'],
    ['IdleTimeout', 'FcgidIdleTimeout'],
    ['IPCCommTimeout', 'FcgidIOTimeout'],
    ['IPCConnectTimeout', 'FcgidConnectTimeout'],
    ['MaxProcessCount', 'FcgidMaxProcesses'],
    ['MaxRequestInMem', 'FcgidMaxRequestInMem'],
    ['MaxRequestLen', 'FcgidMaxRequestLen'],
    ['MaxRequestsPerProcess', 'FcgidMaxRequestsPerProcess'],
    ['OutputBufferSize', 'FcgidOutputBufferSize'],
    ['PassHeader', 'FcgidPassHeader'],
    ['PHP_Fix_Pathinfo_Enable', 'FcgidFixPathinfo'],
    ['ProcessLifeTime', 'FcgidProcessLifeTime'],
    ['SharememPath', 'FcgidProcessTableFile'],
    ['SocketPath', 'FcgidIPCDir'],
    ['SpawnScore', 'FcgidSpawnScore'],
    ['SpawnScoreUpLimit', 'FcgidSpawnScoreUpLimit'],
    ['TerminationScore', 'FcgidTerminationScore'],
    ['TimeScore', 'FcgidTimeScore'],
    ['ZombieScanInterval', 'FcgidZombieScanInterval'],
  ].map(([legacy, current]) => [legacy.toLowerCase(), current])
);

/** The current mod_fcgid name for a pre-2.3.2 alias, e.g. `FcgidWrapper` for `FCGIWrapper`. */
export function fcgidCurrentName(name: string): string | undefined {
  return FCGID_LEGACY_NAMES.get(name.toLowerCase());
}

export function isThirdPartyDirective(name: string): boolean {
  if (FCGID_LEGACY_NAMES.has(name.toLowerCase())) return true;
  return THIRD_PARTY_PATTERNS.some((pattern) => pattern.test(name));
}

/** Inside `<IfModule mod_x.c>` for a module that is not part of httpd: its directives are that module's business. */
export function isInsideThirdPartyIfModule(directive: Directive, catalog: Catalog): boolean {
  for (let level = directive.parent; level; level = level.parent) {
    if (level.key !== 'ifmodule') continue;
    const reference = level.args[0]?.value ?? '';
    if (!reference.startsWith('!') && !catalog.isOfficialModule(reference)) return true;
  }
  return false;
}
