import { once } from "node:events";
import { createServer, get, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";

import { pipeWorkflowResponse } from "./node";

/** Serves one request with the handler, as an endpoint of an API does. */
async function serve(handler: (res: ServerResponse) => Promise<void>) {
  const server = createServer((_request, res) => void handler(res));
  server.listen(0);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const request = get({ port });
  // Leaving early is an error for the client
  request.on("error", () => undefined);
  return { request, close: () => server.close() };
}

describe("pipeWorkflowResponse", () => {
  it("writes the status, the headers and the body", async () => {
    const { request, close } = await serve((res) =>
      pipeWorkflowResponse(
        new Response("hello", { status: 201, headers: { "x-test": "yes" } }),
        res,
      ),
    );
    const [response] = await once(request, "response");
    let body = "";
    for await (const chunk of response) body += chunk;
    expect(response.statusCode).toBe(201);
    expect(response.headers["x-test"]).toBe("yes");
    expect(body).toBe("hello");
    close();
  });

  it("cancels the body when the client left before it starts", async () => {
    const cancel = vi.fn();
    const settled = vi.fn();
    const { request, close } = await serve(async (res) => {
      request.destroy();
      await once(res, "close");
      await pipeWorkflowResponse(
        new Response(
          new ReadableStream({
            pull: (controller) => controller.enqueue(new Uint8Array(1)),
            cancel,
          }),
        ),
        res,
      );
      settled();
    });
    await vi.waitFor(() => expect(settled).toHaveBeenCalled());
    expect(cancel).toHaveBeenCalledTimes(1);
    close();
  });

  it("cancels the body when the client leaves while it's written", async () => {
    const cancel = vi.fn();
    const settled = vi.fn();
    const { request, close } = await serve(async (res) => {
      await pipeWorkflowResponse(
        new Response(
          new ReadableStream({
            start: (controller) => controller.enqueue(new Uint8Array(1)),
            cancel,
          }),
        ),
        res,
      );
      settled();
    });
    await once(request, "response");
    request.destroy();
    await vi.waitFor(() => expect(settled).toHaveBeenCalled());
    expect(cancel).toHaveBeenCalledTimes(1);
    close();
  });
});
