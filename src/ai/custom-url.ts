// Checks the base address of a custom OpenAI-compatible server before Kaku stores or calls it. The
// Worker sends the owner's key there, so the address must be public HTTPS: no credentials in the
// URL, no localhost and no private, loopback or link-local IP literal that could reach something
// the owner never meant to expose.

export class CustomUrlError extends Error {}

const MAX_URL_CHARS = 500;
const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa"];

/** Returns the address in one canonical form (no trailing slash), or throws CustomUrlError with a message for the owner. */
export function validateCustomBaseUrl(raw: string): string {
  if (raw.length > MAX_URL_CHARS) throw new CustomUrlError("The address is too long.");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CustomUrlError("Enter the server's full address, starting with https://.");
  }
  if (url.protocol !== "https:") throw new CustomUrlError("The address must start with https://. Kaku runs on Cloudflare, so the server must be reachable over HTTPS.");
  if (url.username || url.password) throw new CustomUrlError("Put the key in the API key field, not in the address.");
  if (url.search || url.hash) throw new CustomUrlError("The address cannot have a query or a fragment.");
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) throw new CustomUrlError("A server only on your own machine or network can't be reached. Use an internet address, for example through Cloudflare Tunnel.");
  if (isNonPublicIpLiteral(host)) throw new CustomUrlError("That IP address is private or local, so Kaku can't reach it. Use a public internet address.");
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** True for an IP-literal host that is not a public unicast address. Hostnames return false. */
export function isNonPublicIpLiteral(host: string): boolean {
  if (host.startsWith("[") && host.endsWith("]")) return !isPublicIpv6(host.slice(1, -1));
  const octets = ipv4Octets(host);
  return octets !== null && !isPublicIpv4(octets);
}

function ipv4Octets(host: string): number[] | null {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
  const octets = host.split(".").map(Number);
  return octets.every((octet) => octet <= 255) ? octets : null;
}

function isPublicIpv4([a = 0, b = 0, c = 0]: number[]): boolean {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false; // this network, private, loopback, multicast and reserved
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 169 && b === 254) return false; // link-local, including cloud metadata addresses
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // protocol assignments and documentation
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

/**
 * Only global unicast (2000::/3) counts as public; that rules out loopback, unspecified, link-local,
 * unique local and multicast at once. The URL parser writes IPv4-mapped addresses as ::ffff:hex,
 * so they start with "::" and are refused too.
 */
function isPublicIpv6(address: string): boolean {
  const lower = address.toLowerCase();
  if (lower.startsWith("::") || lower.startsWith("2001:db8:")) return false;
  const firstGroup = Number.parseInt(lower.split(":")[0] ?? "", 16);
  return !Number.isNaN(firstGroup) && firstGroup >= 0x2000 && firstGroup <= 0x3fff;
}
