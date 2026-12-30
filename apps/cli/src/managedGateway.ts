import { createServer } from "node:http";
import { stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createSessionHost, prepareGateway } from "@agent-workbench/server";
import { WorkbenchService } from "./service.js";

type Prepared = Awaited<ReturnType<typeof prepareGateway>>;
type Router = Prepared & { pending: number; retired: boolean; closing: boolean };

function retire(router: Router): void {
  router.retired = true;
  if (router.pending || router.closing) return;
  router.closing = true;
  void router.app.close().catch(() => console.error("Could not close the retired gateway."));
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
    try {
      router.app.server.emit("request", request, response);
    } catch {
      if (!response.headersSent) response.statusCode = 500;
      if (!response.writableEnded) response.end();
    }
  });
  server.on("upgrade", (request, socket, head) => {
    try {
      current().app.server.emit("upgrade", request, socket, head);
    } catch {
      socket.destroy();
    }
  });
  await new Promise<void>((resolve, reject) => {
    const failed = (error: Error) => reject(error);
    server.once("error", failed);
    server.listen(port, host, () => {
      server.off("error", failed);
      resolve();
    });
  });
  return server;
}

export async function serveManaged(entry: string, host: string, port: number): Promise<void> {
  const token = process.env.AGENT_WORKBENCH_TOKEN;
  if (!token || /[\u0000\r\n]/.test(token)) throw new Error("Use aw start to initialize the managed gateway.");
  const service = new WorkbenchService(entry);
  const sessions = await createSessionHost({});
  const stage = async (
    make: typeof prepareGateway,
    nextHost: string,
    nextPort: number,
  ): Promise<Router> => {
    const router = await make(sessions, { host: nextHost, port: nextPort, token, logger: false }, true);
    try {
      await router.app.ready();
      const denied = await router.app.inject({ url: "/api/runtime/config" });
      if (denied.statusCode !== 401) throw new Error("Gateway authentication check failed.");
      const check = await router.app.inject({
        url: "/api/runtime/config",
        headers: { authorization: "Bearer " + token },
      });
      const config = check.json() as {
        host?: unknown;
        port?: unknown;
        security?: { tokenSource?: unknown };
      };
      if (check.statusCode !== 200 || config.host !== nextHost || config.port !== nextPort ||
          config.security?.tokenSource !== "environment") {
        throw new Error("Gateway readiness check failed.");
      }
      return { ...router, pending: 0, retired: false, closing: false };
    } catch (error) {
      await router.app.close();
      throw error;
    }
  };

  let active: Router | undefined;
  let server: ReturnType<typeof createServer> | undefined;
  try {
    active = await stage(prepareGateway, host, port);
    active.activate();
    server = await listen(host, port, () => active!);
    const version = async () => (await stat(entry, { bigint: true })).mtimeNs;
    const original = await version();
    await service.watchRestarts(async (nextHost, nextPort, current) => {
      // Resolve only this service's own bundle. Reuse the module for unchanged
      // builds, including repeated restarts of the same release.
      const build = await version();
      let make = prepareGateway;
      if (build !== original) {
        const url = pathToFileURL(entry);
        url.searchParams.set("aw-gateway", String(build));
        const next = await import(url.href) as { sessionHostVersion?: unknown; prepareGateway?: unknown };
        if (next.sessionHostVersion !== 1 || typeof next.prepareGateway !== "function") {
          throw new Error("Incompatible gateway build.");
        }
        make = next.prepareGateway as typeof prepareGateway;
      }
      const candidate = await stage(make, nextHost, nextPort);
      let replacement: ReturnType<typeof createServer> | undefined;
      try {
        if (host !== nextHost || port !== nextPort) replacement = await listen(nextHost, nextPort, () => active!);
        if (!await current()) throw new Error("Restart request expired.");
      } catch (error) {
        replacement?.close();
        retire(candidate);
        throw error;
      }

      const previous = active!;
      candidate.activate();
      active = candidate;
      if (replacement) {
        server?.close();
        server = replacement;
        host = nextHost;
        port = nextPort;
      }
      retire(previous);
    });
  } catch (error) {
    server?.close();
    if (active) await active.app.close().catch(() => undefined);
    await sessions.close().catch(() => undefined);
    throw error;
  }

  const shutdown = () => {
    server?.close();
    void sessions.close().finally(() => process.exit(0));
    const force = setTimeout(() => process.exit(1), 5000);
    force.unref();
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
