import { Codes, diagnostic, Rule } from './shared';

/** Reports tokenizer/parser problems: unbalanced braces, missing `;`, unterminated quotes. */
export const structureRule: Rule = ({ document }) =>
  document.errors.map((error) => diagnostic(error.range, error.message, Codes.syntax));
