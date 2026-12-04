import * as path from 'path';

const PEM_DH = /-----BEGIN (?:X9\.42 )?DH PARAMETERS-----([\s\S]*?)-----END (?:X9\.42 )?DH PARAMETERS-----/;

/**
 * Bit length of the prime in PEM DH parameters (`openssl dhparam` output):
 * `SEQUENCE { INTEGER p, INTEGER g, … }`.
 */
export function dhParamBitsFromPem(pem: string): number | undefined {
  const match = PEM_DH.exec(pem);
  if (!match) return undefined;
  const der = Buffer.from(match[1].replace(/\s+/g, ''), 'base64');
  let offset = 0;
  const readHeader = (expectedTag: number): number | undefined => {
    if (der[offset++] !== expectedTag) return undefined;
    let length = der[offset++];
    if (length === undefined) return undefined;
    if (length & 0x80) {
      const bytes = length & 0x7f;
      if (bytes === 0 || bytes > 4) return undefined;
      length = 0;
      for (let i = 0; i < bytes; i++) length = length * 256 + (der[offset++] ?? 0);
    }
    return length;
  };
  if (readHeader(0x30) === undefined) return undefined;
  let length = readHeader(0x02);
  if (length === undefined || offset + length > der.length) return undefined;
  while (length > 0 && der[offset] === 0) {
    offset++;
    length--;
  }
  if (length === 0) return undefined;
  return (length - 1) * 8 + (32 - Math.clz32(der[offset]));
}

/** Size in a conventional file name such as `dhparam1024.pem`, `dh2048.pem` or `ffdhe4096.txt`. */
export function dhParamBitsFromName(file: string): number | undefined {
  const match = /(?:dh|dhparams?|ffdhe)[-_.]?(\d{3,5})\b/i.exec(path.basename(file));
  return match ? Number(match[1]) : undefined;
}
