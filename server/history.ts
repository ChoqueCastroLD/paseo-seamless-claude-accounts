import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";

// Read the active timeline through the host, never provider files or other agents.
// The cut is the marker committed by Paseo, including after a restart or rewind.
export const earlierChat = defineAgentTool({
  name: "earlier_chat",
  title: "Read earlier turns in this chat",
  description:
    "Page backwards through this chat before the latest provider switch. Includes prior requests, answers and tool results. For a long result use its seq and offset.",
  input: z.object({
    before: z.number().int().positive().optional(),
    seq: z.number().int().positive().optional(),
    offset: z.number().int().nonnegative().optional(),
    query: z.string().min(1).max(200).optional(),
  }),
  async execute({ before, seq, offset = 0, query }, { agent, paseo }) {
    const timeline = paseo.agents.ref(agent.id).timeline;
    const head = await timeline.refetch({ direction: "tail", limit: 1 });
    const cut = head.activeSegmentStartSeq ?? 0;
    if (!cut) return { text: "No previous provider in this chat." };
    const cursor = { epoch: head.epoch, seq: Math.min(cut, seq !== undefined ? seq + 1 : (before ?? cut)) };
    const page = await timeline.refetch({
      direction: "before",
      cursor,
      limit: seq === undefined ? 24 : 1,
      projection: "canonical",
    });
    if (page.staleCursor || page.epoch !== head.epoch || page.error)
      return { text: "History changed. Read it again.", isError: true };
    const rows = [];
    let next: number | null = null;
    let left = 12000;
    for (const entry of [...page.entries].reverse()) {
      if (entry.seqStart >= cut || (seq !== undefined && entry.seqStart !== seq)) continue;
      if (left <= 0) break;
      next = entry.seqStart;
      const item = entry.item;
      const body =
        item.type === "user_message" || item.type === "assistant_message"
          ? item.text
          : item.type === "tool_call" && item.status !== "running"
            ? JSON.stringify({ name: item.name, detail: item.detail, error: item.error })
            : null;
      if (!body || (query && !body.toLowerCase().includes(query.toLowerCase()))) continue;
      const start = seq === undefined ? 0 : offset;
      const text = body.slice(start, start + Math.min(left, seq === undefined ? 2400 : 12000));
      rows.unshift({
        seq: entry.seqStart,
        role: item.type,
        text,
        ...(start + text.length < body.length && { nextOffset: start + text.length }),
      });
      left -= text.length;
    }
    return { text: JSON.stringify({ rows, before: page.hasOlder || left <= 0 ? next : null }) };
  },
});
