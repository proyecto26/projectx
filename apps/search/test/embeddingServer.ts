import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { EMBEDDING_DIMS } from "@projectx/db";

type Call = { path: string; type: string; connection: string; body: Buffer };
type Answer = { status?: number; body: unknown };

/** Unit vector with this cosine to `towards(1)` */
export const towards = (cosine: number) => [
  cosine,
  Math.sqrt(1 - cosine ** 2),
  ...Array<number>(EMBEDDING_DIMS - 2).fill(0),
];

/** The query endpoints of the embedding services. Null leaves a request unanswered. */
export async function embeddingServer(
  answer: (call: Call) => Answer | null = () => null,
) {
  const calls: Call[] = [];
  let closed = 0;
  const server = createServer(async (request, response) => {
    response.once("close", () => {
      if (!response.writableFinished) closed += 1;
    });
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const call = {
      path: request.url ?? "",
      type: request.headers["content-type"] ?? "",
      connection: request.headers.connection ?? "",
      body: Buffer.concat(chunks),
    };
    calls.push(call);
    const answered = fake.answer(call);
    if (!answered) return;
    response.writeHead(answered.status ?? 200, {
      "Content-Type": "application/json",
    });
    response.end(JSON.stringify(answered.body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const fake = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    calls,
    answer,
    /** Requests the client abandoned */
    abandoned: () => closed,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
  return fake;
}
