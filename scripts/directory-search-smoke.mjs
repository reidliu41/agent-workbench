import assert from "node:assert/strict";
import { directorySearch, matchingDirectories, sameDirectoryPath } from "../apps/web/src/directorySearch.ts";
const home = "/home/example", base = "/workspace/sample";
for (const [input, parent, prefix, target] of [
  ["/workspace/al", "/workspace", "al", "/workspace/al"],
  ["/workspace/alpha/", "/workspace/alpha", "", "/workspace/alpha"],
  ["alpha/ch", base + "/alpha", "ch", base + "/alpha/ch"],
  ["../alpha", "/workspace", "alpha", "/workspace/alpha"],
  ["..", "/workspace", "", "/workspace"],
  [".", base, ".", base + "/."],
  ["/workspace/.", "/workspace", ".", "/workspace/."],
  ["/.", "/", ".", "/."],
  ["~/docs/", home + "/docs", "", home + "/docs"],
  ["~", home, "", home],
  ["", home, "", home],
  ["/", "/", "", "/"],
  ["/workspace/alpha space", "/workspace", "alpha space", "/workspace/alpha space"],
  ["/workspace/测试目录", "/workspace", "测试目录", "/workspace/测试目录"],
]) assert.deepEqual(directorySearch(input, base, home), { parent, prefix, target });
assert.deepEqual(directorySearch("C:/work/al", "C:\\work", "C:\\Users\\example"), { parent: "C:\\work", prefix: "al", target: "C:\\work\\al" });
assert.deepEqual(directorySearch("C:/work/.", "C:\\work", "C:\\Users\\example"), { parent: "C:\\work", prefix: ".", target: "C:\\work\\." });
assert.deepEqual(directorySearch("..\\alpha\\", "C:\\work\\sample", "C:\\Users\\example"), { parent: "C:\\work\\alpha", prefix: "", target: "C:\\work\\alpha" });
assert.deepEqual(directorySearch("\\\\server\\share\\alpha", "C:\\work", "C:\\Users\\example"), { parent: "\\\\server\\share\\", prefix: "alpha", target: "\\\\server\\share\\alpha" });
assert.ok(sameDirectoryPath("/workspace/sample/", "/workspace/sample"));
assert.equal(sameDirectoryPath("/workspace/Sample", "/workspace/sample"), false);
assert.ok(sameDirectoryPath("C:/WORK/Sample/", "c:\\work\\sample"));
const entries = ["alpha", "alphabet", "alpine", "beta", ".alpha"].map((name) => ({ name, path: base + "/" + name, hidden: name.startsWith("."), gitRepository: false }));
assert.deepEqual(matchingDirectories(entries, "al", false).map((entry) => entry.name), ["alpha", "alphabet", "alpine"]);
assert.deepEqual(matchingDirectories(entries, "alpha", false).map((entry) => entry.name), ["alpha"]);
assert.deepEqual(matchingDirectories(entries, "ALP", false).map((entry) => entry.name), ["alpha", "alphabet", "alpine"]);
assert.equal(matchingDirectories(entries, ".", false).length, 0);
assert.deepEqual(matchingDirectories(entries, ".", true).map((entry) => entry.name), [".alpha"]);
assert.equal(matchingDirectories(entries, "missing", false).length, 0);
console.log("Directory search checks passed: parent/prefix separation, exact-match preference, relative paths, Home expansion, spaces, Unicode, Windows/UNC roots, case handling and hidden folders.");
