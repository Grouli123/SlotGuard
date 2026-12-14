import { lookup } from "node:dns/promises";
import ip from "ipaddr.js";
import { Agent } from "undici";

export function publicAddress(raw: string) {
  try {
    const value = ip.parse(raw);
    if (value.range() !== "unicast" || raw.includes("%")) return false;
    return value.kind() === "ipv4" || (value as ip.IPv6).match(ip.IPv6.parse("2000::"), 3);
  } catch {
    return false;
  }
}
export async function resolvePublic(host: string) {
  const addresses = await lookup(host, { all: true });
  if (!addresses.length || addresses.some((a) => !publicAddress(a.address)))
    throw Error("Destination denied");
  return addresses;
}
// Check the actual addresses supplied to connect, not a preliminary DNS probe.
export const external = new Agent({
  connections: 4,
  connect: {
    rejectUnauthorized: true,
    lookup(host, options, cb) {
      resolvePublic(host)
        .then((list) => {
          const candidates = list.filter((a) => !options.family || options.family === a.family);
          if (!candidates.length) throw Error("No suitable destination");
          if (options.all) cb(null, candidates);
          else cb(null, candidates[0].address, candidates[0].family);
        })
        .catch(() => cb(new Error("DNS policy"), "", 0));
    },
  },
});
