// Measure the built app against a private, empty gateway. Only numbers go to Checks.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const root = await mkdtemp(join(tmpdir(), "aw-performance-"));
const timings = [];
let app, browser;
try {
  await stat("apps/web/dist/mobile/index.html");
  Object.assign(process.env, {
    HOME:root, AGENT_WORKBENCH_TEST_SKILLS_HOME:root, AGENT_WORKBENCH_CAPTURE_DIR: join(root, "captures"),
    AGENT_WORKBENCH_STORE_PATH:join(root,"store.json")
  });
  const { createWorkbenchServer } = await import("../apps/server/src/index.ts");
  ({app} = await createWorkbenchServer({ host:"127.0.0.1", port:0, token:randomUUID(),
    skillHome:root, worktreeRoot:join(root, "worktrees") }));
  const base = "http://127.0.0.1:" + app.server.address().port;
  browser = await chromium.launch({executablePath:process.env.AGENT_WORKBENCH_CHROME_PATH});
  for (let i=0; i<3; i++) {
    const page = await browser.newPage({viewport:{width:390,height:844}});
    const unexpected = [];
    page.on("request", request => {
      if (request.url().includes("commit-checks") || request.url().includes("CommitChecks-")) unexpected.push("checks");
    });
    page.on("pageerror", () => unexpected.push("browser error"));
    await page.goto(base + "/mobile/", {waitUntil:"domcontentloaded"});
    await page.locator(".mobile-login button").waitFor({timeout:6000});
    timings.push(await page.evaluate(() => Math.round(performance.now())));
    assert.deepEqual(unexpected,[]);
    await page.close();
  }
  const health = [];
  for (let i=0; i<21; i++) {
    const start = performance.now();
    const response = await fetch(base + "/api/health");
    assert.equal((await response.json()).ok,true);
    if (i>0) health.push(performance.now() - start);
  }
  const median = timings.sort((a,b)=>a-b)[1];
  const p95 = Math.ceil(health.sort((a,b)=>a-b)[18]*10)/10;
  console.log("Mobile login median " + median + " ms · gateway p95 " + p95 + " ms");
} finally {
  await browser?.close();
  await app?.close();
  await rm(root,{recursive:true,force:true});
}
