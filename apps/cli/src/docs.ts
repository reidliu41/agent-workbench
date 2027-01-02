import { randomUUID } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import { DocTitleConflict, DocumentStore, docBytes, documentReply, assertSessionId } from "@agent-workbench/core";
import type { DocOwner, DocKind, WorkbenchDoc } from "@agent-workbench/protocol";

async function stdin() {
  if (process.stdin.isTTY) throw new Error("Pipe Markdown into this command on stdin.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    if ((size += chunk.length) > docBytes) throw new Error("Markdown exceeds 2 MiB.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function registerDocs(program: Command) {
  const docs = program.command("docs").description("Manage private Markdown documents in Study → Docs.")
    .option("--backend <agent>", "Native CLI outside AW").option("--session <id>", "Native session outside AW");
  const run = async (action: (store: DocumentStore, owner: DocOwner) => Promise<unknown>) => {
    const env = process.env;
    const store = new DocumentStore(env.AGENT_WORKBENCH_DOCS_DIR);
    try {
      const flags = docs.opts();
      const native = env.AGENT_WORKBENCH_CAPTURE_BACKEND;
      const thread = !native && env.CODEX_THREAD_ID;
      if ((native || thread) && (flags.backend || flags.session)) throw new Error("This terminal already belongs to a session.");
      if (!!flags.backend !== !!flags.session) throw new Error("Specify --backend and --session together.");
      const backend = native || (thread ? "codex" : flags.backend || "local");
      const session = native ? env.AGENT_WORKBENCH_AGENT_SESSION_ID : thread || flags.session || "manual";
      if (!["codex", "claude", "opencode", "local"].includes(backend)) throw new Error("Unknown backend.");
      assertSessionId(session, backend);
      const owner = { backend, session, project: resolve(env.AGENT_WORKBENCH_WORKTREE || process.cwd()) };
      console.log(JSON.stringify(await action(store, owner), null, 2));
    } catch (err) {
      console.error(err instanceof Error ? err.message : "Could not access Docs.");
      if (err instanceof DocTitleConflict) {
        const { existing, suggestedTitle, replyKey } = err.conflict;
        console.error(JSON.stringify({ id: existing.id, version: existing.version, title: existing.title, suggestedTitle, replyKey }));
        console.error(`Retry with --update ${existing.id} --revision ${existing.version} or --as-new.` +
          (replyKey ? " Include --reply-key with the key above to confirm the same reply." : ""));
      }
      process.exitCode = 1;
    } finally { store.close(); }
  };
  async function notify(store: DocumentStore, owner: DocOwner, doc: WorkbenchDoc, show: boolean) {
    // A one-shot filename, never document content or a CLI command.
    if (owner.backend !== "local") {
      const signal = join(store.root, [".notice", owner.backend, owner.session, show ? "open" : "changed", doc.id, randomUUID()].join("."));
      await writeFile(signal, "", { flag: "wx", mode: 0o600 }).then(() => unlink(signal)).catch(() => {});
    }
    return { id: doc.id, title: doc.title, version: doc.version, kind: doc.kind };
  }

  for (const name of ["list", "search"]) {
    const command = docs.command(name).description("List matching titles, types and previews in the current project.");
    if (name === "search") command.argument("<query>");
    command.option("--scope <scope>", "session, project or all", "project").option("--offset <n>", "Skip results", "0")
      .action((...args) => run(async (store, owner) => {
        const opts = command.opts();
        return store.list(owner, opts.scope, name === "search" ? args[0] : "", Number(opts.offset));
      }));
  }
  docs.command("read <id>").description("Read Markdown and version metadata.").option("--revision <n>", "Read a retained version")
    .action((id, opts) => run((store) => store.read(id, opts.revision ? Number(opts.revision) : undefined)));
  docs.command("open <id>").description("Request this document in the connected session.")
    .action(id => run(async (store, owner) => {
      if (owner.backend === "local") throw new Error("Open Docs from an AW session.");
      return notify(store, owner, await store.read(id), true);
    }));
  for (const name of ["create", "save-last"]) {
    docs.command(name).description(name === "create" ? "Save Markdown from stdin." : "Save the last completed reply verbatim.")
      .option("--title <title>", "Display title").option("--kind <kind>", "Plan, Analysis, Research, Review, Guide, Report or General")
      .option("--as-new", "Keep both documents with a numbered title if the text differs")
      .option("--update <id>", "Save a new version of the matching document")
      .option("--revision <n>", "Expected version for --update")
      .option("--reply-key <key>", "Confirm the reply from a save-last title conflict")
      .option("--open", "Show in the connected session")
      .action(opts => run(async (store, owner) => {
        if ((opts.update !== undefined) !== (opts.revision !== undefined) || (opts.asNew && opts.update !== undefined))
          throw new Error("Use --update <id> with --revision <n>, or --as-new.");
        const resolution = opts.asNew ? "new" : opts.update !== undefined ? { id: opts.update, version: Number(opts.revision) } : undefined;
        const answer = name === "save-last" ? await documentReply(owner.backend, owner.session) : undefined;
        if (name === "save-last" && !answer) throw new Error("No completed reply available. Select text in the session instead.");
        if ((answer && opts.update !== undefined && !opts.replyKey) || (opts.replyKey && opts.replyKey !== answer?.key))
          throw new Error("Run save-last again and include the current --reply-key when resolving a title conflict.");
        const doc = await store.save(owner, { text: answer?.text ?? await stdin(), title: opts.title, kind: opts.kind as DocKind, resolution }, answer?.key);
        return notify(store, owner, doc, !!opts.open);
      }));
  }
  for (const action of ["update", "append"]) {
    docs.command(action + " <id>").description("Read Markdown from stdin and save a new version.")
      .requiredOption("--revision <n>", "Current version from read").option("--title <title>").option("--kind <kind>").option("--open")
      .action((id, opts) => run(async (store, owner) => {
        const input = await stdin();
        const text = action === "append" ? (await store.read(id)).text + "\n\n" + input : input;
        const doc = await store.save(owner, { text, id, version: Number(opts.revision), title: opts.title, kind: opts.kind });
        return notify(store, owner, doc, !!opts.open);
      }));
  }
}
