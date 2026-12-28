import { isIP } from "node:net";

// Enable only on a private web server behind a gateway which overwrites this
// header. Never relay the browser's X-Forwarded-For or CF-Connecting-IP.
export function visitorHeaders(request: Request): Record<string, string> {
  const address = request.headers.get("X-ProjectX-Visitor");
  if (
    process.env.FORWARD_GATEWAY_VISITOR !== "true" ||
    !address ||
    !isIP(address) ||
    address.includes("%")
  )
    return {};
  return { "X-ProjectX-Visitor": address };
}
