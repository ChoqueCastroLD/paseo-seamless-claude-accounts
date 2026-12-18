import { subscription, prepareSubscription, codexConnected, profilePaths } from "./profiles.ts";
import { namedId } from "../shared/priority.ts";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { writeAtomic, type StorePaths } from "./store.ts";
import type { codexLogin } from "../shared/contracts.ts";
import type { z } from "zod";

type Reply = z.infer<typeof codexLogin.output>;
type Request = z.infer<typeof codexLogin.input>;

// Never forward arbitrary CLI output (including links or credentials) to the UI.
export function deviceCode(output: string) {
  const clean = stripVTControlCharacters(output);
  if (!clean.includes("https://auth.openai.com/codex/device")) return null;
  return /^\s*([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\s*$/m.exec(clean)?.[1] ?? null;
}

export class CodexLogin {
  readonly #paths: StorePaths;
  readonly #binary: string;
  #target: string | undefined;
  get target() {
    return this.#target;
  }
  #active?: { id: string; stop: () => void; status: Reply; installing: boolean };
  constructor(paths: StorePaths, binary = "codex") {
    this.#paths = paths;
    this.#binary = binary;
  }
  dispose() {
    this.#active?.stop();
    this.#active = undefined;
  }

  async handle(input: Request): Promise<Reply> {
    if (input.action !== "start") {
      const active = this.#active;
      if (!active || input.session !== active.id) return { status: "expired" };
      if (input.action === "cancel" && !active.installing) active.stop();
      return active.status;
    }
    if (this.#active?.status.status === "pending") return { status: "busy" };
    const id = randomUUID();
    const active: { id: string; stop: () => void; status: Reply; installing: boolean } = {
      id,
      stop: () => {
        active.status = { status: "cancelled" };
      },
      status: { status: "pending" },
      installing: false,
    };
    this.#active = active;
    this.#target = namedId("codex", input.profile);
    const paths = this.#paths;
    let dir: string | undefined;
    try {
      const destination = await profilePaths(paths, input.profile, true);
      if (input.profile && !input.replace && (await codexConnected(destination))) {
        active.status = { status: "failed" };
        return active.status;
      }
      // Isolate failed and cancelled sign-ins from the working CLI account.
      await mkdir(paths.data, { recursive: true, mode: 0o700 });
      dir = await mkdtemp(join(paths.data, "codex-login-"));
      await writeAtomic(join(dir, "config.toml"), 'cli_auth_credentials_store = "file"\n');
      if (this.#active !== active) return { status: "cancelled" };
      const env = { ...process.env, CODEX_HOME: dir, NO_COLOR: "1", BROWSER: "true" } as NodeJS.ProcessEnv;
      for (const key of ["OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_ACCESS_TOKEN", "CODEX_API_KEY"])
        Reflect.deleteProperty(env, key);
      const stage = dir;
      const child = spawn(this.#binary, ["login", "--device-auth"], {
        env,
        cwd: dir,
        stdio: ["ignore", "pipe", "pipe"],
      });
      dir = undefined; // now owned by the close handler
      return await new Promise<Reply>((resolve) => {
        let shown = false;
        let buffer = "";
        const finish = (status: "expired" | "cancelled" | "failed" | "connected") => {
          if (active.status.status !== "pending") return;
          clearTimeout(timer);
          active.status = { status };
          if (child.exitCode === null && !child.killed) child.kill();
          resolve(active.status);
        };
        let timer = setTimeout(() => finish("failed"), 20000);
        active.stop = () => finish("cancelled");
        const read = (chunk: Buffer) => {
          if (shown || active.status.status !== "pending") return;
          buffer = (buffer + chunk.toString()).slice(-8192);
          const code = deviceCode(buffer);
          if (!code) return;
          shown = true;
          clearTimeout(timer);
          timer = setTimeout(() => finish("expired"), 15 * 60_000);
          resolve({ status: "code", code, session: id });
        };
        child.stdout.on("data", read);
        child.stderr.on("data", read);
        child.on("error", () => finish("failed"));
        child.once("close", (exit) => {
          void (async () => {
            try {
              if (exit !== 0 || !shown || active.status.status !== "pending") return finish("failed");
              const raw = await subscription(stage);
              const install = await prepareSubscription(paths, input.profile);
              if (active.status.status !== "pending" || this.#active !== active) return;
              active.installing = true;
              clearTimeout(timer);
              await writeAtomic(join(install, "auth.json"), raw);
              finish("connected");
            } catch {
              finish("failed");
            } finally {
              await rm(stage, { recursive: true, force: true }).catch(() => undefined);
            }
          })();
        });
      });
    } catch {
      active.status = { status: "failed" };
      return active.status;
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
