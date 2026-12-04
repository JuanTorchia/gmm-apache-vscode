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

export function isThirdPartyDirective(name: string): boolean {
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
