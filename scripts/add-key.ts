import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { homedir } from "node:os";
import { saveKey } from "../server/keys.ts";
import { pathsFor } from "../server/store.ts";

const provider = process.argv[2];
if ((provider !== "claude" && provider !== "codex") || process.argv.length !== 3) {
  console.error("Pipe one API key on stdin to node scripts/add-key.ts <claude|codex>.");
  process.exit(1);
}
let key = "";
process.stdin.setEncoding("utf8");
if (process.stdin.isTTY) {
  const hidden = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const reader = createInterface({ input: process.stdin, output: hidden, terminal: true, historySize: 0 });
  process.stderr.write(provider + " API key (hidden) > ");
  try {
    key = await reader.question("");
  } finally {
    reader.close();
    process.stderr.write("\n");
  }
} else
  for await (const part of process.stdin) {
    key += String(part);
    if (key.length > 4096) throw new Error("Expected one API key.");
  }
await saveKey(pathsFor(homedir(), process.env), provider, key);
console.log("Saved the " + provider + " key. Open the chat's account picker to use it.");
