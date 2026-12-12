import assert from "node:assert/strict";
import headless from "@xterm/headless";
import { attachTerminalWebLinks, terminalWebUrl } from "../apps/web/src/terminalLinks.ts";

for (const value of ["javascript:alert(1)", "data:text/html,test", "file:///tmp/sample", "mailto:test@example.test", "not a URL", "https://exa\nmple.test/", "https://example.test/" + "x".repeat(8192)]) assert.equal(terminalWebUrl(value), undefined);
assert.equal(terminalWebUrl("https://example.test/docs?q=sample#L92").href, "https://example.test/docs?q=sample#L92");
assert.equal(terminalWebUrl("https://shown.example.test@actual.example.test/path").host, "actual.example.test");

async function sample(text, cols = 40) {
  const terminal = new headless.Terminal({ cols, rows: 10, scrollback: 2000, allowProposedApi: true });
  await new Promise((done) => terminal.write(text, done));
  let provider;
  const calls = [];
  const disposable = attachTerminalWebLinks({ cols, buffer: terminal.buffer, registerLinkProvider(value) { provider = value; return { dispose() {} }; } }, { activate(event, uri, range) { calls.push({ event, uri, range }); } });
  const links = new Map();
  for (let row = 1; row <= terminal.buffer.active.length; row++) provider.provideLinks(row, (items) => { for (const item of items ?? []) links.set(item.text + JSON.stringify(item.range), item); });
  return { terminal, provider, links: [...links.values()], calls, dispose() { disposable.dispose(); terminal.dispose(); } };
}
let value = await sample("中文 https://example.test/docs#L92");
assert.equal(value.links.length, 1); assert.equal(value.links[0].range.start.x, 6);
assert.equal(value.links[0].text, "https://example.test/docs#L92"); value.dispose();
const wrapped = "https://example.test/" + "sample/".repeat(17) + "组件/🙂#L92";
value = await sample("See " + wrapped, 31);
assert.equal(value.links.length, 1); assert.equal(value.links[0].text, wrapped); assert.ok(value.links[0].range.end.y > value.links[0].range.start.y);
value.links[0].activate({}, wrapped); assert.equal(value.calls[0].uri, wrapped); value.dispose();
value = await sample("(https://example.test/wiki_(sample)). [https://example.test/second#L92]).", 240);
assert.deepEqual(value.links.map((link) => link.text), ["https://example.test/wiki_(sample)", "https://example.test/second#L92"]); value.dispose();
value = await sample("https://example.test/first\r\nsecond", 40);
assert.equal(value.links[0].text, "https://example.test/first"); value.dispose();
value = await sample("https://example.test/" + "x".repeat(20000));
assert.equal(value.links.length, 0, "do not turn a truncated giant URL into a different destination"); value.dispose();
value = await sample("data:text/html,sample file:///tmp/sample javascript:alert(1)"); assert.equal(value.links.length, 0); value.dispose();
console.log("Terminal link checks passed: web-only destinations, actual host identity, Unicode cell positions, soft wrapping, punctuation, hard-line boundaries and bounded giant-link handling.");
