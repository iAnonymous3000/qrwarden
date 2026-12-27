import { createServer, get } from "node:http";

// A page route cannot reliably intercept the worker's own network traffic
// across engines. Give each install a disposable origin with an actual socket.
export async function serveInstallation(
  baseURL: string | undefined,
  allow: (path: string) => Promise<boolean> = async () => true,
) {
  if (baseURL === undefined) throw new Error("Missing local test server");
  const proxy = createServer((request, response) => {
    const path = request.url ?? "/";
    void allow(path).then((permitted) => {
      if (!permitted) {
        response.writeHead(503).end("Fixture interrupted");
        return;
      }
      get(baseURL, { path }, (result) => {
        response.writeHead(result.statusCode ?? 502, result.headers);
        result.pipe(response);
      }).on("error", () => response.destroy());
    });
  });
  await new Promise<void>((resolve, reject) => {
    proxy.once("error", reject);
    proxy.listen(0, "127.0.0.1", resolve);
  });
  const address = proxy.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  return {
    origin: "http://127.0.0.1:" + address.port,
    async stop() {
      if (!proxy.listening) return;
      await new Promise<void>((resolve) => {
        proxy.close(() => resolve());
        proxy.closeAllConnections();
      });
    },
  };
}
