// An instrument's limits, and the gate that checks each trade against them. Restate runs one check at
// a time for each instrument, so two trades can't both take the last of a limit. A check writes its
// trade as Requested first, so the view counts it.
import * as restate from "@restatedev/restate-sdk";
import { eq } from "drizzle-orm";
import { boolean, integer, pgMaterializedView, text } from "drizzle-orm/pg-core";
import { TradeStatus } from "../enums.ts";
import { views } from "./database.ts";
import { insertTrade, updateTrade } from "./trades.ts";

// The gate's answer, with the approval wait in seconds
export type Checked = { status: TradeStatus.Booked | TradeStatus.Pending | TradeStatus.Rejected; approvalWait: number };

export const limits = restate.object({
  name: "limits",
  options: { journalRetention: { days: 30 } },
  handlers: {
    // Decides a trade of this quantity. If the check fails or is cancelled, it rejects the trade before
    // the next check runs.
    check: async (ctx: restate.ObjectContext, trade: { id: string; quantity: number; price: number }): Promise<Checked> => {
      try {
        const written = await ctx.run("write the request", () => insertTrade(trade.id, Number(ctx.key), trade.quantity, trade.price));
        if (!written) throw new restate.TerminalError(`instrument ${ctx.key} can't be traded`);
        // An id used before already has its outcome
        if (written !== TradeStatus.Requested) throw new restate.TerminalError(`trade ${trade.id} is already ${written}`);
        const view = await ctx.run("read the limits", () => readLimitCheck(trade.id));
        if (!view) throw new restate.TerminalError(`limit_checks has no row for trade ${trade.id}`);

        const status = !view.fits ? TradeStatus.Rejected : view.needsApproval ? TradeStatus.Pending : TradeStatus.Booked;
        await ctx.run("write the outcome", () => updateTrade(trade.id, status));
        return { status, approvalWait: view.approvalWaitSeconds };
      } catch (error) {
        if (error instanceof restate.TerminalError) {
          await ctx.run("write the rejection", () => updateTrade(trade.id, TradeStatus.Rejected));
        }
        throw error;
      }
    },
  },
});

const limitChecks = pgMaterializedView("limit_checks", {
  id: text("id").notNull(),
  fits: boolean("fits").notNull(),
  needsApproval: boolean("needs_approval").notNull(),
  approvalWaitSeconds: integer("approval_wait_seconds").notNull(),
}).existing();

// The read waits for the view to have every write to the record before it, so it has the trade's
// request, and the outcome of the check before.
async function readLimitCheck(id: string) {
  const [row] = await views.select().from(limitChecks).where(eq(limitChecks.id, id));
  return row;
}
