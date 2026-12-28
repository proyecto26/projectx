import { lookup } from "node:dns/promises";
import { isIP, type Socket } from "node:net";
import type { Request } from "express";
import { ipKeyGenerator } from "express-rate-limit";

// Resolve configured service names, never request headers. Docker can assign
// a new address after a restart, so trust only the lifetime of this connection.
async function isProxy(peer: string, proxies: string[]) {
  for (const proxy of proxies) {
    const addresses = await lookup(proxy, { all: true }).catch(() => []);
    if (
      addresses.some(({ address }) => ipKeyGenerator(address, false) === peer)
    )
      return true;
  }
  return false;
}

export function visitorKey(proxies: string[]) {
  const connections = new WeakMap<Socket, Promise<boolean>>();
  return async (request: Request) => {
    const { socket } = request;
    const peer = ipKeyGenerator(socket.remoteAddress ?? "unknown", false);
    const visitor = request.get("X-ProjectX-Visitor");
    if (!proxies.length || !visitor || !isIP(visitor) || visitor.includes("%"))
      return ipKeyGenerator(peer);

    let trusted = connections.get(socket);
    if (!trusted) {
      trusted = isProxy(peer, proxies);
      connections.set(socket, trusted);
    }
    return ipKeyGenerator((await trusted) ? visitor : peer);
  };
}
