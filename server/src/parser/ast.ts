import { Range } from 'vscode-languageserver-types';

/** One word of a directive line: its name or an argument, as `ap_getword_conf` splits it. */
export interface Token {
  /** Source text, including quotes. */
  readonly text: string;
  /** Text with surrounding quotes removed and escaped quotes resolved. */
  readonly value: string;
  readonly quoted: boolean;
  readonly range: Range;
}

export interface Directive {
  /** Name as written, without `<` for sections. */
  readonly name: string;
  /** Lowercase name: Apache directive names are case-insensitive. */
  readonly key: string;
  readonly nameToken: Token;
  readonly args: readonly Token[];
  /** The whole logical line (with continuation lines), or open tag to close tag for sections. */
  readonly range: Range;
  /** Present for `<Section …>` … `</Section>` containers. */
  readonly block?: Block;
  /** Enclosing section, undefined at the top level. */
  readonly parent?: Directive;
}

export interface Block {
  readonly children: readonly Directive[];
  /** The `<Section …>` line. */
  readonly openRange: Range;
  /** The `</Section>` tag. Undefined when the section is never closed. */
  readonly closeRange?: Range;
}

export interface Comment {
  readonly text: string;
  readonly range: Range;
}

export interface ParseError {
  readonly message: string;
  readonly range: Range;
  /** httpd may load the file, but not as written. */
  readonly warning?: boolean;
}

export interface ApacheDocument {
  readonly uri: string;
  readonly directives: readonly Directive[];
  readonly comments: readonly Comment[];
  readonly errors: readonly ParseError[];
  readonly lineCount: number;
  /** `.htaccess` files: every directive is read in the `.htaccess` context. */
  readonly htaccess: boolean;
}
