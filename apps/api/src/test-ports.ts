import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";

/** Ask the OS for a free loopback port when the test target needs a number before it can bind. */
export async function freePort(): Promise<number> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
