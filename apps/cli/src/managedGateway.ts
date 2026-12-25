import { createServer } from "node:http";
import { stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createSessionHost, prepareGateway } from "@agent-workbench/server";
import { mixProxyKeys } from "@agent-workbench/core";
import { WorkbenchService, takeMixProxy } from "./service.js";

type Router = Awaited<ReturnType<typeof prepareGateway>> & { pending: number; retired: boolean };

function retire(router: Router) {
  router.retired = true;
  if (!router.pending) void router.app.close().catch(() => console.error("Could not close the retired gateway."));
}

// Hand each new request to the active router. Already upgraded WebSockets
// stay on their original connection. No terminal data crosses a second socket.
async function listen(host: string, port: number, current: () => Router) {
  const server = createServer((request, response) => {
    const router = current();
    router.pending++;
    response.once("close", () => {
      router.pending--;
      if (router.retired && !router.pending) retire(router);
    });
    router.app.server.emit("request", request, response);
  });
  server.on("upgrade", (request, socket, head) => current().app.server.emit("upgrade", request, socket, head));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => { server.off("error", reject); resolve(); });
  });
  return server;
}

export async function serveManaged(entry: string, host: string, port: number) {
  const token = process.env.AGENT_WORKBENCH_TOKEN;
  if (!token) throw new Error("Use aw start to initialize the managed gateway.");
  const service = new WorkbenchService(entry);
  const mixProxy = takeMixProxy();
  const sessions = await createSessionHost({ mixProxy });
  const stage = async (make: typeof prepareGateway, host: string, port: number): Promise<Router> => {
    const router = await make(sessions, { host, port, token, logger: false }, true);
    try {
      await router.app.ready();
      const check = await router.app.inject({ url: "/api/runtime/config", headers: { authorization: "Bearer " + token } });
      if (check.statusCode !== 200 || check.json().port !== port) throw new Error("Gateway readiness check failed.");
      return { ...router, pending: 0, retired: false };
    } catch (error) {
      await router.app.close();
      throw error;
    }
  };

  let active = await stage(prepareGateway, host, port);
  active.activate();
  let server = await listen(host, port, () => active);
  const version = async () => (await stat(entry, { bigint: true })).mtimeNs;
  const original = await version();
  await service.watchRestarts(async (nextHost, nextPort, proxy, current) => {
    // Resolve only this service's own bundle. Reuse the module for unchanged
    // builds, including repeated restarts of the same release.
    const build = await version();
    let make = prepareGateway;
    if (build !== original) {
      const url = pathToFileURL(entry);
      url.searchParams.set("aw-gateway", String(build));
      const next = await import(url.href);
      if (next.sessionHostVersion !== 1 || typeof next.prepareGateway !== "function") throw new Error("Incompatible gateway build.");
      make = next.prepareGateway;
    }
    const candidate = await stage(make, nextHost, nextPort);
    let replacement: typeof server | undefined;
    try {
      if (host !== nextHost || port !== nextPort) replacement = await listen(nextHost, nextPort, () => active);
      if (!await current()) throw new Error("Restart request expired.");
    } catch (error) {
      replacement?.close();
      retire(candidate);
      throw error;
    }

    const previous = active;
    for (const key of mixProxyKeys) delete mixProxy[key];
    Object.assign(mixProxy, proxy);
    candidate.activate();
    active = candidate;
    if (replacement) {
      server.close();
      server = replacement;
      host = nextHost;
      port = nextPort;
    }
    retire(previous);
  });
}
