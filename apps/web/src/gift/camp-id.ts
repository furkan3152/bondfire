/**
 * A Stellar contract address (strkey `C…`) checked in full, without the
 * Stellar SDK (the gift page's first load): 56 base32 characters that
 * decode to the contract version byte, 32 bytes and a CRC16-XModem
 * checksum. A link with one character changed fails here, before anything
 * is offered.
 */
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** Strkey version byte of a contract address (`2 << 3`). */
const CONTRACT_VERSION = 2 << 3;

function base32(s: string): Uint8Array | null {
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of s) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) return null;
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 0xff);
    }
  }
  // 56 characters are exactly 35 bytes: no bits may be left over.
  if (bits !== 0) return null;
  return Uint8Array.from(out);
}

function crc16xmodem(bytes: Uint8Array): number {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++)
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

/** Whether `s` is a valid contract address, checksum included. */
export function isContractId(s: string): boolean {
  if (!/^C[A-Z2-7]{55}$/.test(s)) return false;
  const bytes = base32(s);
  if (bytes?.length !== 35 || bytes[0] !== CONTRACT_VERSION) return false;
  const crc = crc16xmodem(bytes.subarray(0, 33));
  return bytes[33] === (crc & 0xff) && bytes[34] === crc >> 8;
}

/** The camp address of a gift link (`/c/<camp>` or `?c=<camp>`), or null when it has none or it is not valid. */
export function campFromLink(pathname: string, search: string): string | null {
  const fromPath = /\/c\/(C[A-Z2-7]{55})\/?$/.exec(pathname)?.[1];
  const fromQuery = new URLSearchParams(search).get("c");
  const camp = fromPath ?? fromQuery;
  return camp !== null && isContractId(camp) ? camp : null;
}
