import * as fs from 'fs';
import * as path from 'path';

/** Upper bound for files read for linting (certificates, keys, DH parameters). */
export const MAX_READ_BYTES = 256 * 1024;

/* eslint-disable security/detect-non-literal-fs-filename -- paths come from the PathResolver and are checked against the workspace */
function realPath(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

/** True when the file (after resolving symlinks) is inside one of the workspace folders. */
export function isInsideWorkspace(file: string, workspaceRoots: readonly string[]): boolean {
  const target = realPath(file);
  return workspaceRoots.some((root) => {
    const relative = path.relative(realPath(root), target);
    return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
  });
}

/**
 * Reads a small text file referenced by the config. Returns undefined when it is
 * outside the workspace (unless allowed), too large or unreadable.
 */
export function readReferencedFile(
  file: string,
  workspaceRoots: readonly string[],
  allowOutsideWorkspace = false
): string | undefined {
  if (!allowOutsideWorkspace && !isInsideWorkspace(file, workspaceRoots)) return undefined;
  let fd: number | undefined;
  try {
    // Size check and read on the same descriptor, so the file cannot change in between.
    fd = fs.openSync(file, 'r');
    if (fs.fstatSync(fd).size > MAX_READ_BYTES) return undefined;
    return fs.readFileSync(fd, 'utf8');
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
/* eslint-enable security/detect-non-literal-fs-filename */
