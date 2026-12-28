import { isIP } from "node:net";
import { lookup } from "node:dns/promises";

/**
 * Guards against Server-Side Request Forgery (SSRF) by blocking requests to
 * private, reserved, or link-local IP addresses. Used by the image proxy to
 * stop user-supplied URLs from reaching internal infrastructure (cloud metadata
 * 169.254.169.254, RFC1918 ranges, loopback).
 *
 * Self-contained — only Node built-ins `node:dns` and `node:net` — so the
 * classifier is pure and unit-testable. IPv4 handling is exhaustive; IPv6 is
 * best-effort against the common loopback/ULA/link-local/IPv4-mapped forms
 * (the URL path normalizes IPv6 to canonical compressed form before checking).
 */

/**
 * Converts an IPv4 dotted-quad to a 32-bit unsigned integer, or null if
 * malformed (octet out of range or non-numeric).
 */
function ipv4ToInt(ip: string): number | null {
  const octets = ip.split(".");
  if (octets.length !== 4) return null;
  let result = 0;
  for (const octet of octets) {
    const num = parseInt(octet, 10);
    if (isNaN(num) || num < 0 || num > 255) return null;
    result = (result << 8) | num;
  }
  return result >>> 0; // ensure unsigned
}

/** True if the 32-bit integer IP falls within baseOctets/maskBits. */
function inCidr(ipInt: number, baseOctets: number[], maskBits: number): boolean {
  if (maskBits < 0 || maskBits > 32) return false;
  const mask = maskBits === 0 ? 0 : ~((1 << (32 - maskBits)) - 1) >>> 0;
  const baseInt =
    ((baseOctets[0] << 24) | (baseOctets[1] << 16) | (baseOctets[2] << 8) | baseOctets[3]) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

/**
 * Expand a valid IPv6 address (optionally with trailing IPv4 dotted quad) into
 * 8 16-bit integer groups, or null if malformed. Pure string logic (no regex).
 */
function expandIpv6Groups(ip: string): number[] | null {
  const withoutZone = ip.includes("%") ? ip.slice(0, ip.indexOf("%")) : ip;
  const doubleColonParts = withoutZone.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(":");
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const v4 = ipv4ToInt(token);
        if (v4 === null) return null;
        groups.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        if (!token || token.length > 4) return null;
        const num = parseInt(token, 16);
        if (isNaN(num) || num < 0 || num > 0xffff) return null;
        groups.push(num);
      }
    }
    return groups;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSide(doubleColonParts[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSide(doubleColonParts[0]);
  const right = parseSide(doubleColonParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function groupsToIpv4(high: number, low: number): string {
  return [(high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff].join(".");
}

/**
 * Returns true if the IP is private, reserved, or otherwise unsafe to fetch.
 * Fail-closed: returns true for malformed or unrecognized input.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 0) {
    // Not a valid IP — treat as unsafe.
    return true;
  }

  if (family === 4) {
    const ipInt = ipv4ToInt(ip);
    if (ipInt === null) {
      return true;
    }

    const blockedRanges: [number[], number][] = [
      [[0, 0, 0, 0], 8], // 0.0.0.0/8 — this host
      [[10, 0, 0, 0], 8], // 10.0.0.0/8 — private
      [[100, 64, 0, 0], 10], // 100.64.0.0/10 — CGNAT
      [[127, 0, 0, 0], 8], // 127.0.0.0/8 — loopback
      [[169, 254, 0, 0], 16], // 169.254.0.0/16 — link-local (cloud metadata)
      [[172, 16, 0, 0], 12], // 172.16.0.0/12 — private
      [[192, 0, 0, 0], 24], // 192.0.0.0/24 — IETF protocol assignments
      [[192, 168, 0, 0], 16], // 192.168.0.0/16 — private
      [[198, 18, 0, 0], 15], // 198.18.0.0/15 — benchmarking
      [[224, 0, 0, 0], 4], // 224.0.0.0/4 — multicast
      [[240, 0, 0, 0], 4], // 240.0.0.0/4 — reserved (incl. broadcast)
    ];

    for (const [base, bits] of blockedRanges) {
      if (inCidr(ipInt, base, bits)) {
        return true;
      }
    }
    return false;
  }

  // family === 6
  const groups = expandIpv6Groups(ip);
  if (!groups) return true;

  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  const allFirst6Zero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;

  // Unspecified (::/128), loopback (::1/128), deprecated IPv4-compatible (::/96)
  if (allFirst6Zero) return true;

  // IPv4-mapped (::ffff:0:0/96) — recurse on embedded IPv4
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isPrivateOrReservedIp(groupsToIpv4(g6, g7));
  }

  // NAT64 well-known (64:ff9b::/96) and local-use (64:ff9b:1::/48)
  if (g0 === 0x0064 && g1 === 0xff9b) {
    if (g2 === 0x0001) return true;
    if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return true;
  }

  // Discard-only (100::/64)
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;

  // Teredo (2001::/32), benchmarking (2001:2::/48), documentation (2001:db8::/32)
  if (g0 === 0x2001) {
    if (g1 === 0x0000) return true;
    if (g1 === 0x0002 && g2 === 0x0000) return true;
    if (g1 === 0x0db8) return true;
  }

  // 6to4 (2002::/16)
  if (g0 === 0x2002) return true;

  // Unique-local (fc00::/7)
  if ((g0 & 0xfe00) === 0xfc00) return true;

  // Link-local (fe80::/10)
  if ((g0 & 0xffc0) === 0xfe80) return true;

  // Multicast (ff00::/8)
  if ((g0 & 0xff00) === 0xff00) return true;

  return false;
}

/**
 * Returns true only if rawUrl is http(s) and every resolved address is public.
 * Fail-closed: returns false on any error, non-http(s) scheme, or empty DNS.
 */
export async function isUrlSafeToFetch(rawUrl: string): Promise<boolean> {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return false;
    }

    let hostname = url.hostname;
    if (hostname.startsWith("[") && hostname.endsWith("]")) {
      hostname = hostname.slice(1, -1);
    }

    if (isIP(hostname) !== 0) {
      return !isPrivateOrReservedIp(hostname);
    }

    const addrs = await lookup(hostname, { all: true });
    if (!addrs || addrs.length === 0) {
      return false;
    }

    return addrs.every((addr) => !isPrivateOrReservedIp(addr.address));
  } catch {
    return false;
  }
}
