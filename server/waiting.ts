import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { switchRow } from "../shared/contracts.ts";
import { routes } from "../shared/routes.ts";
import { writeAtomic } from "./store.ts";

// Keep just the identity of a stopped turn. No prompt, transcript, raw error,
// credential or continuation text is ever part of this file.
const record = z.object({
  id: z.string().min(1),
  turnId: z.string().min(1),
  workspace: z.string().min(1),
  from: z.enum(routes),
  row: switchRow.schema,
});
export type Stopped = z.infer<typeof record>;
const state = z.object({ turns: z.array(record), blocked: z.array(z.tuple([z.string(), z.number().nullable()])) });
export class WaitingTurns {
  readonly #dir: string;
  readonly #file: string;
  #queue: Promise<unknown> = Promise.resolve();
  constructor(dir: string) {
    this.#dir = dir;
    this.#file = join(dir, "waiting.json");
  }
  async read() {
    try {
      return state.parse(JSON.parse(await readFile(this.#file, "utf8")));
    } catch {
      return { turns: [], blocked: [] };
    }
  }
  save(turns: Iterable<Stopped>, blocked: Map<string, number>) {
    const pending = [...turns];
    const body = state.parse({
      turns: pending,
      blocked: pending.length ? [...blocked].map(([id, until]) => [id, Number.isFinite(until) ? until : null]) : [],
    });
    const run = this.#queue.then(async () => {
      await mkdir(this.#dir, { recursive: true, mode: 0o700 });
      await writeAtomic(this.#file, JSON.stringify(body));
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }
}
