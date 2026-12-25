declare module "playwright-core" {
  export interface Locator {
    waitFor(options?: { state?: "attached" | "detached" | "visible" | "hidden" }): Promise<void>;
    boundingBox(): Promise<{ x: number; y: number; width: number; height: number } | null>;
    screenshot(options?: { path?: string; type?: "png" | "jpeg" }): Promise<Buffer>;
    evaluate<R>(fn: (element: HTMLElement) => R | Promise<R>): Promise<R>;
    click(): Promise<void>;
    hover(): Promise<void>;
  }

  export interface Route {
    request(): { url(): string };
    continue(): Promise<void>;
    abort(): Promise<void>;
  }

  export interface WebSocketRoute {
    url(): string;
    connectToServer(): unknown;
    close(): Promise<void>;
  }

  export interface Page {
    setDefaultTimeout(timeout: number): void;
    goto(
      url: string,
      options?: { waitUntil?: "load" | "domcontentloaded" | "networkidle" | "commit" },
    ): Promise<{ ok(): boolean } | null>;
    url(): string;
    locator(selector: string): Locator;
    waitForTimeout(timeout: number): Promise<void>;
    screenshot(options?: { path?: string; type?: "png" | "jpeg" }): Promise<Buffer>;
    evaluate<R, Arg>(fn: (arg: Arg) => R | Promise<R>, arg: Arg): Promise<R>;
    screencast: {
      start(options: {
        path: string;
        size: { width: number; height: number };
        fps: number;
        quality: number;
      }): Promise<void>;
      stop(): Promise<void>;
    };
  }

  export interface BrowserContext {
    route(url: string, handler: (route: Route) => unknown): Promise<void>;
    routeWebSocket(url: string, handler: (route: WebSocketRoute) => unknown): Promise<void>;
    newPage(): Promise<Page>;
  }

  export interface Browser {
    newPage(): Promise<Page>;
    newContext(options?: {
      viewport?: { width: number; height: number };
      deviceScaleFactor?: number;
      acceptDownloads?: boolean;
      serviceWorkers?: "allow" | "block";
    }): Promise<BrowserContext>;
    close(): Promise<void>;
  }

  export const chromium: {
    launch(options?: {
      executablePath?: string;
      env?: NodeJS.ProcessEnv;
      args?: string[];
      timeout?: number;
    }): Promise<Browser>;
  };
}
