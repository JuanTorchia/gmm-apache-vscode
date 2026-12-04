import { Catalog } from '../catalog/catalog';
import { ContextResolver } from '../catalog/context';
import { ApacheDocument } from '../parser/ast';
import { walkDirectives } from '../parser/parser';
import { isThirdPartyDirective } from './thirdParty';

/**
 * `sites-available/*` and `conf.d/*.conf` also hold nginx, Dovecot or syslog-ng
 * files. When most statement names are not Apache directives the file is not an
 * Apache config and gets no diagnostics at all, instead of a wall of false errors.
 */
export function looksLikeApache(document: ApacheDocument, catalog: Catalog, contexts: ContextResolver): boolean {
  let total = 0;
  let known = 0;
  for (const directive of walkDirectives(document.directives)) {
    if (contexts.contextOf(directive).opaque) continue;
    total++;
    if (catalog.has(directive.name) || isThirdPartyDirective(directive.name)) known++;
  }
  // A very short file is linted anyway: a single misspelled directive must still be reported.
  return total < 3 || known * 2 >= total;
}
