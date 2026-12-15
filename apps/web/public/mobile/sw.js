// Never save authenticated pages, terminal contents or API responses for offline use.
self.addEventListener("fetch", event => {
  if (event.request.mode !== "navigate" || new URL(event.request.url).pathname !== "/mobile/") return;
  event.respondWith(fetch(event.request).catch(() => new Response(`<!doctype html>
    <html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Agent Workbench</title>
    <body style="background:#101415;color:#edf4ee;font:16px system-ui;padding:12vh 8vw">
      <strong style="color:#d7ff7a">AW · Agent Workbench</strong>
      <h1>Connection lost</h1><p>Check your connection to the Workbench server.</p>
      <a href="" style="color:#d7ff7a">Try again</a>
    </body></html>`, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } })));
});
