import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import {
  expectedHeadersForPath,
  parseHeaderRules,
} from "./release/header-rules.mjs";
import { collectRegularFiles } from "./release/release-contract.mjs";

const HOST = "127.0.0.1";

const mediaTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".pub", "text/plain; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".wasm", "application/wasm"],
  [".webmanifest", "application/manifest+json"],
]);

// Redeployment tests replace the directory while the server is running.
// Even when the rules are identical, an interrupted copy can temporarily
// remove an asset and restore it on the next request.
async function loadDeployment(dist) {
  const source = await readFile(path.join(dist, "_headers"), "utf8");
  const rules = parseHeaderRules(source);
  const routes = new Map();
  // Exact lookup avoids encoded aliases and case-insensitive file matches.
  for (const { relative, absolute } of await collectRegularFiles(dist)) {
    if (relative === "_headers") continue;
    const route = relative === "index.html" ? "/" : relative === "404.html" ? "/404" : `/${relative}`;
    routes.set(route, absolute);
  }
  return { rules, routes };
}

function sendNotFound(response, method, notFound) {
  response.statusCode = 404;
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.setHeader("Cache-Control", "no-cache, must-revalidate");
  response.setHeader("Content-Length", String(notFound.byteLength));
  response.end(method === "HEAD" ? undefined : notFound);
}

function applyContractHeaders(response, pathname, rules) {
  for (const [name, value] of expectedHeadersForPath(rules, pathname)) {
    response.setHeader(name, value);
  }
}

function sendText(response, requestMethod, status, text) {
  const bytes = Buffer.from(text, "utf8");
  response.statusCode = status;
  response.setHeader("Content-Type", "text/plain; charset=utf-8");
  response.setHeader("Content-Length", String(bytes.byteLength));
  response.end(requestMethod === "HEAD" ? undefined : bytes);
}

// Each browser worker can own its own replaceable deployment. The main
// build and its manifest stay unchanged even if a redeployment test aborts.
export async function createDistServer(directory) {
  const dist = path.resolve(directory);
  await loadDeployment(dist);
  const notFound = await readFile(path.join(dist, "404.html"));
  return createServer(async (request, response) => {
    const method = request.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") {
      response.setHeader("Allow", "GET, HEAD");
      sendText(response, method, 405, "Method not allowed\n");
      return;
    }

    const url = URL.parse(request.url ?? "/", `http://${HOST}`);
    if (url === null) return sendNotFound(response, method, notFound);
    const pathname = url.pathname;
    let deployment;
    try {
      deployment = await loadDeployment(dist);
    } catch {
      sendText(response, method, 503, "Deployment unavailable\n");
      return;
    }
    applyContractHeaders(response, pathname, deployment.rules);

    if (pathname === "/index.html" || pathname === "/404.html") {
      response.statusCode = 307;
      response.setHeader("Location", (pathname === "/index.html" ? "/" : "/404") + url.search);
      response.setHeader("Content-Length", "0");
      response.end();
      return;
    }
    const absolute = deployment.routes.get(pathname);
    if (absolute === undefined) return sendNotFound(response, method, notFound);

    try {
      const bytes = await readFile(absolute);
      response.statusCode = 200;
      response.setHeader(
        "Content-Type",
        mediaTypes.get(path.extname(absolute)) ?? "application/octet-stream",
      );
      response.setHeader("Content-Length", String(bytes.byteLength));
      response.end(method === "HEAD" ? undefined : bytes);
    } catch {
      sendNotFound(response, method, notFound);
    }
  });
}

if (import.meta.main) {
  const port = Number.parseInt(process.env.PORT ?? "4173", 10);
  const server = await createDistServer("dist");
  server.listen(port, HOST, () => {
    process.stdout.write(`serving verified dist at http://${HOST}:${server.address().port}\n`);
  });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => server.close(() => process.exit(0)));
  }
}
