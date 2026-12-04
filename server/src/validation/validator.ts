import { Diagnostic } from 'vscode-languageserver-types';
import { Catalog } from '../catalog/catalog';
import { ContextResolver } from '../catalog/context';
import { ApacheDocument } from '../parser/ast';
import { PathResolver } from '../navigation/pathResolver';
import { looksLikeApache } from './apacheShape';
import { certificateRule } from './rules/certificateRule';
import { directiveRule } from './rules/directiveRule';
import { missingCertificateRule } from './rules/missingCertificateRule';
import { rewriteRule } from './rules/rewriteRule';
import { securityRule } from './rules/securityRule';
import { LintOptions, Rule } from './rules/shared';
import { structureRule } from './rules/structureRule';
import { tlsRule } from './rules/tlsRule';
import { applySuppressions } from './suppression';

const RULES: readonly Rule[] = [structureRule, directiveRule, rewriteRule, missingCertificateRule, tlsRule, securityRule, certificateRule];

/** Runs every validation rule over a parsed document. */
export function validate(
  document: ApacheDocument,
  catalog: Catalog,
  options: LintOptions,
  paths?: PathResolver,
  now: Date = new Date()
): Diagnostic[] {
  const contexts = new ContextResolver(catalog, document);
  if (!looksLikeApache(document, catalog, contexts)) return [];
  const context = { document, catalog, contexts, options, paths, now };
  return applySuppressions(RULES.flatMap((rule) => rule(context)), document);
}
