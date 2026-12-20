import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const MAX_MATCHES = 500;
const MAX_ANCESTORS = 6;
const GLOB_CHARS = /[*?[]/;

/** Converts a `file:` URI to a path, or undefined for other schemes. */
export function uriToPath(uri: string): string | undefined {
  if (!uri.startsWith('file:')) return undefined;
  try {
    return fileURLToPath(uri);
  } catch {
    return undefined;
  }
}

/** Minimal filesystem view, injectable for tests. */
export interface FileSystem {
  isFile(absolutePath: string): boolean;
  isDirectory(absolutePath: string): boolean;
  list(absolutePath: string): string[];
}

/* eslint-disable security/detect-non-literal-fs-filename -- probes only paths derived from the config, its directory and the workspace */
/** Stats a path, or undefined when it is missing or unreadable (EACCES under /etc/ssl/private, ENOTDIR, ELOOP...). */
function statIfAccessible(p: string): fs.Stats | undefined {
  try {
    return fs.statSync(p, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

export const nodeFileSystem: FileSystem = {
  isFile: (p) => statIfAccessible(p)?.isFile() ?? false,
  isDirectory: (p) => statIfAccessible(p)?.isDirectory() ?? false,
  list: (p) => {
    try {
      return fs.readdirSync(p);
    } catch {
      return [];
    }
  },
};
/* eslint-enable security/detect-non-literal-fs-filename */

/**
 * Resolves file references in an Apache config (`Include`, `SSLCertificateFile`, …)
 * to files that exist locally.
 *
 * Apache resolves relative paths against `ServerRoot` (`/etc/apache2` on Debian,
 * `/etc/httpd` on RHEL, `/usr/local/apache2` in the official image), so relative
 * references are tried against the nearest ancestor that looks like a server root
 * (it holds `apache2.conf`, `httpd.conf` or `conf/httpd.conf`), the file's own
 * directory and its ancestors. Absolute production paths such as
 * `/etc/apache2/sites-enabled/*.conf` are also tried below each workspace folder
 * (`<ws>/etc/apache2/sites-enabled`, `<ws>/apache2/sites-enabled`, `<ws>/sites-enabled`)
 * so a repository that mirrors `/etc/apache2` still resolves.
 */
export class PathResolver {
  constructor(
    private readonly documentPath: string,
    readonly workspaceRoots: readonly string[],
    private readonly fileSystem: FileSystem = nodeFileSystem
  ) {}

  /** Existing files matched by a path, a directory or a wildcard, in Apache's (sorted) order. */
  resolve(reference: string): string[] {
    for (const candidate of this.candidates(reference)) {
      const matches = this.expand(candidate);
      if (matches.length > 0) return matches;
    }
    return [];
  }

  /** The directory Apache would most likely use as its ServerRoot. */
  prefixDirectory(): string {
    for (const dir of this.ancestors()) {
      if (this.fileSystem.isFile(path.join(dir, 'apache2.conf'))) return dir;
      if (this.fileSystem.isFile(path.join(dir, 'conf', 'httpd.conf'))) return dir;
      if (this.fileSystem.isFile(path.join(dir, 'httpd.conf'))) return path.basename(dir) === 'conf' ? path.dirname(dir) : dir;
    }
    return path.dirname(this.documentPath);
  }

  private candidates(reference: string): string[] {
    const normalized = reference.replace(/\\/g, '/');
    const candidates: string[] = [];
    if (path.isAbsolute(normalized) || /^[a-zA-Z]:\//.test(normalized)) {
      const segments = normalized.replace(/^[a-zA-Z]:/, '').split('/').filter(Boolean);
      const bases = [this.prefixDirectory(), ...this.workspaceRoots];
      const mapped = (tailLength: number): string[] =>
        bases.map((base) => path.join(base, segments.slice(segments.length - tailLength).join('/')));
      // The copy being edited wins over the live system path (the machine may run its own Apache),
      // but a lone file name in the workspace is weaker evidence than the absolute path itself.
      for (let length = segments.length; length >= 2; length--) candidates.push(...mapped(length));
      candidates.push(normalized);
      // A bare mask such as `*.conf` would match unrelated files at the workspace root.
      if (segments.length > 0 && !GLOB_CHARS.test(segments[segments.length - 1])) candidates.push(...mapped(1));
    } else {
      const bases = [this.prefixDirectory(), ...this.ancestors(), ...this.workspaceRoots];
      for (const base of bases) candidates.push(path.join(base, normalized));
    }
    return [...new Set(candidates)];
  }

  private ancestors(): string[] {
    const result: string[] = [];
    let dir = path.dirname(this.documentPath);
    for (let i = 0; i < MAX_ANCESTORS; i++) {
      result.push(dir);
      if (this.workspaceRoots.some((root) => path.resolve(root) === path.resolve(dir))) break;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return result;
  }

  private expand(pattern: string): string[] {
    if (!GLOB_CHARS.test(pattern)) {
      if (this.fileSystem.isFile(pattern)) return [pattern];
      // `Include dir/` reads every file of the directory.
      if (!this.fileSystem.isDirectory(pattern)) return [];
      return this.fileSystem
        .list(pattern)
        .sort()
        .filter((entry) => !entry.startsWith('.'))
        .map((entry) => path.join(pattern, entry))
        .filter((file) => this.fileSystem.isFile(file))
        .slice(0, MAX_MATCHES);
    }
    const { root, segments } = splitPath(pattern);
    let current = [root];
    for (const [index, segment] of segments.entries()) {
      const last = index === segments.length - 1;
      const next: string[] = [];
      for (const dir of current) {
        if (!GLOB_CHARS.test(segment)) {
          next.push(path.join(dir, segment));
          continue;
        }
        const matcher = globToRegExp(segment);
        for (const entry of this.fileSystem.list(dir).sort()) {
          if (!entry.startsWith('.') && matcher.test(entry)) next.push(path.join(dir, entry));
        }
      }
      current = last
        ? next.filter((candidate) => this.fileSystem.isFile(candidate))
        : next.filter((candidate) => this.fileSystem.isDirectory(candidate));
      if (current.length > MAX_MATCHES) current = current.slice(0, MAX_MATCHES);
    }
    return current;
  }
}

function splitPath(pattern: string): { root: string; segments: string[] } {
  const parsed = path.parse(pattern);
  const root = parsed.root || '.';
  return { root, segments: pattern.slice(parsed.root.length).split(/[\\/]/).filter(Boolean) };
}

/** Converts one path segment of a glob(3) mask into an anchored regular expression. */
export function globToRegExp(segment: string): RegExp {
  let source = '';
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (ch === '*') source += '[^/]*';
    else if (ch === '?') source += '[^/]';
    else if (ch === '[') {
      const end = segment.indexOf(']', i + 1);
      if (end === -1) {
        source += '\\[';
        continue;
      }
      const body = segment.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\');
      source += `[${body}]`;
      i = end;
    } else source += ch.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  // eslint-disable-next-line security/detect-non-literal-regexp -- built from escaped glob characters
  return new RegExp(`^${source}$`);
}

/** Builds a resolver for a document on disk, or undefined for untitled/remote documents. */
export function createPathResolver(
  documentUri: string,
  workspaceRoots: readonly string[],
  fileSystem: FileSystem = nodeFileSystem
): PathResolver | undefined {
  const documentPath = uriToPath(documentUri);
  return documentPath ? new PathResolver(documentPath, workspaceRoots, fileSystem) : undefined;
}
