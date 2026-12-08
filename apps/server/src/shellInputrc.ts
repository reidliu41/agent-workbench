import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** Readline 8.0 defaults to unsafe, unbracketed multiline paste. Keep the
 * user's bindings and enable bracketed paste only in Workbench's own shells. */
export class ShellInputrc {
  private configuration?: Promise<string>;

  path(): Promise<string> {
    return this.configuration ??= this.create().catch((error: unknown) => {
      this.configuration = undefined;
      throw error;
    });
  }

  async close(): Promise<void> {
    if (this.configuration) {
      const path = await this.configuration.catch(() => undefined);
      if (path) await rm(dirname(path), { recursive: true, force: true });
    }
  }

  private async create(): Promise<string> {
    let source = process.env.INPUTRC ?? join(homedir(), ".inputrc");
    try { await access(source); } catch { source = "/etc/inputrc"; }
    const directory = await mkdtemp(join(tmpdir(), "aw-shell-inputrc-"));
    const path = join(directory, "inputrc");
    try {
      // Readline's $include takes the rest of the line as the filename.
      const include = /[\r\n]/.test(source) ? "" : `$include ${source}\n`;
      await writeFile(path, `${include}set enable-bracketed-paste on\n`, { mode: 0o600 });
      return path;
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }
}
