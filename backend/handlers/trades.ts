// A trade, from request to outcome, as a state machine. Restate runs one for each trade and keeps its
// snapshot.
import * as restate from "@restatedev/restate-sdk";
import { createMachineObject, fromHandler, fromPromise } from "@restatedev/xstate";
import { and, eq, inArray, sql } from "drizzle-orm";
import { integer, numeric, pgEnum, pgMaterializedView, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { type EventFrom, setup, types } from "xstate";
import { z } from "zod";
import { TradeStatus } from "../enums.ts";
import { record, views } from "./database.ts";
import { type Checked, limits } from "./limits.ts";

// The state a trade has no status for, when its check fails
const INVALID = "Invalid";

// What the machine starts from. A request that doesn't fit this is turned away before the machine is
// created.
const Request = z.object({
  instrumentId: z.number().int(),
  quantity: z.number().int().refine((quantity) => quantity !== 0, "quantity can't be zero"),
  price: z.number().positive(),
});
type Request = z.infer<typeof Request>;

// What the machine keeps for a trade. The id, and how long an approval may take, in seconds, arrive
// with the check.
type Context = Request & { id: string | null; approvalWait: number | null };

// Asks the instrument's limits to decide the trade
const check = fromHandler<Checked & { id: string }, Request>(async ({ input, ctx }) => {
  const checked = await ctx.objectClient(limits, String(input.instrumentId)).check({ id: ctx.key, quantity: input.quantity, price: input.price });
  return { ...checked, id: ctx.key };
});

// Writes the status a trade enters, unless the check has written it already
const write = fromPromise<void, { id: string; status: TradeStatus }>(
  async ({ input }) => {
    await updateTrade(input.id, input.status);
  },
  { retry: true },
);

// Rejects the row of a check that failed. The check rejects it itself, unless it was killed.
const reject = fromHandler<void, undefined>(async ({ ctx }) => {
  await ctx.run("write the rejection", () => updateTrade(ctx.key, TradeStatus.Rejected));
});

// Entering a status writes it to the trade's row
const writes = (status: TradeStatus) => ({
  src: "write" as const,
  input: ({ context }: { context: Context }) => ({ id: context.id!, status }),
});

const machine = setup({
  schemas: {
    input: Request,
    context: types<Context>(),
    // A second person's answer, named for the status it moves a pending trade to
    events: { [TradeStatus.Booked]: z.object({}), [TradeStatus.Rejected]: z.object({}) },
  },
  actors: { check, reject, write },
  delays: { approvalWait: ({ context }) => context.approvalWait! * 1000 },
}).createMachine({
  id: "trade",
  initial: TradeStatus.Requested,
  context: ({ input }) => ({ ...input, id: null, approvalWait: null }),
  states: {
    // Waits for the instrument's limits to decide
    [TradeStatus.Requested]: {
      invoke: {
        src: "check",
        input: ({ context }) => ({ instrumentId: context.instrumentId, quantity: context.quantity, price: context.price }),
        onDone: ({ output }) => ({
          target: output.status,
          context: { id: output.id, approvalWait: output.approvalWait },
        }),
        onError: { target: INVALID },
      },
    },
    // Waits for a second person's answer. Restate keeps the timer.
    [TradeStatus.Pending]: {
      after: { approvalWait: { target: TradeStatus.Expired } },
      on: {
        [TradeStatus.Booked]: { target: TradeStatus.Booked },
        [TradeStatus.Rejected]: { target: TradeStatus.Rejected },
      },
    },
    [TradeStatus.Booked]: { invoke: writes(TradeStatus.Booked) },
    [TradeStatus.Rejected]: { invoke: writes(TradeStatus.Rejected) },
    [TradeStatus.Expired]: { invoke: writes(TradeStatus.Expired) },
    // A trade whose check failed. Any row it has is rejected.
    [INVALID]: { invoke: { src: "reject" } },
  },
});

export const trades = createMachineObject("trades", machine, { journalRetention: { days: 30 } });

// The trades table's mutations, with the names and types Hasura generates for a table, so a client
// writes the table as it would through Hasura. They're written by hand, in the shape a generator
// reading the table and the machine would give.
const InsertTradesOne = z
  .object({
    object: z
      .object({
        id: z.string(),
        instrument_id: z.number().int(),
        quantity: z.number().int().refine((quantity) => quantity !== 0, "quantity can't be zero"),
        price: z.number().positive(),
      })
      .meta({ title: "trades_insert_input" }),
  })
  .meta({ title: "insert_trades_one_input" });
const UpdateTradesByPk = z
  .object({
    pk_columns: z.object({ id: z.string() }).meta({ title: "trades_pk_columns_input" }),
    _set: z.object({ status: z.enum(TradeStatus).meta({ title: "trade_status" }) }).meta({ title: "trades_set_input" }),
  })
  .meta({ title: "update_trades_by_pk_input" });

export const tradesMutations = restate.service({
  name: "trades_mutations",
  handlers: {
    // Asks for a trade. It writes the request's row first, Submitted, as Hasura's insert does, then
    // starts the trade. Its id is the start's idempotency key, so the same request sent again books
    // nothing more. What happens next comes as the trade's status.
    insert_trades_one: restate.handlers.handler(
      { input: restate.serde.schema(InsertTradesOne) },
      async (ctx: restate.Context, { object }: z.infer<typeof InsertTradesOne>): Promise<void> => {
        await ctx.run("write the request", async () => {
          await record
            .insert(tradesTable)
            .values({
              id: object.id,
              instrumentId: object.instrument_id,
              quantity: object.quantity,
              price: object.price,
              executedAt: sql`now()::timestamp`,
              status: TradeStatus.Submitted,
            })
            .onConflictDoNothing();
        });
        await ctx
          .objectClient(trades, object.id)
          .create(
            { instrumentId: object.instrument_id, quantity: object.quantity, price: object.price },
            restate.rpc.opts({ idempotencyKey: object.id }),
          );
      },
    ),

    // Answers a pending trade: Booked approves it, and Rejected rejects it. The machine has an event
    // for each status a client may set, and turns away any other. A trade that isn't pending has no move
    // for either answer, so its machine ignores it.
    update_trades_by_pk: restate.handlers.handler(
      { input: restate.serde.schema(UpdateTradesByPk) },
      async (ctx: restate.Context, { pk_columns, _set }: z.infer<typeof UpdateTradesByPk>): Promise<void> => {
        await ctx.objectClient(trades, pk_columns.id).send({ type: _set.status } as EventFrom<typeof machine>);
      },
    ),
  },
});

// The trades table, in the record, and the limits view, which has a row for each instrument that can be
// traded. In a firm, these writes would go to whatever owns its trades.
const tradeStatus = pgEnum("trade_status", TradeStatus);
const tradesTable = pgTable("trades", {
  id: text("id").primaryKey(),
  instrumentId: integer("instrument_id"),
  quantity: integer("quantity").notNull(),
  price: numeric("price", { mode: "number" }).notNull(),
  executedAt: timestamp("executed_at").notNull(),
  status: tradeStatus("status").notNull(),
});
const limitsView = pgMaterializedView("limits", {
  instrumentId: integer("instrument_id").notNull(),
}).existing();

// Writes a trade as a new row, Requested, at the price it was booked at, and gives the status its row
// has. A row the client wrote first, Submitted, moves to Requested instead. A trade for an instrument
// with no limits isn't written. A trade that is already written is otherwise left as it is, so this is
// safe to repeat.
export async function insertTrade(id: string, instrumentId: number, quantity: number, price: number): Promise<TradeStatus | undefined> {
  const [instrument] = await views.select().from(limitsView).where(eq(limitsView.instrumentId, instrumentId));
  if (!instrument) return undefined;
  await record
    .insert(tradesTable)
    .values({
      id,
      instrumentId,
      quantity,
      price,
      executedAt: sql`now()::timestamp`,
      status: TradeStatus.Requested,
    })
    .onConflictDoNothing();
  await record
    .update(tradesTable)
    .set({ status: TradeStatus.Requested })
    .where(and(eq(tradesTable.id, id), eq(tradesTable.status, TradeStatus.Submitted)));
  const [row] = await record.select({ status: tradesTable.status }).from(tradesTable).where(eq(tradesTable.id, id));
  return row.status;
}

// Moves a request, or a pending trade, to its next status. A trade that is neither is left as it is,
// so this is safe to repeat. Only booking moves its time, since that is when it executes.
export async function updateTrade(id: string, status: TradeStatus): Promise<void> {
  await record
    .update(tradesTable)
    .set(status === TradeStatus.Booked ? { status, executedAt: sql`now()::timestamp` } : { status })
    .where(and(eq(tradesTable.id, id), inArray(tradesTable.status, [TradeStatus.Submitted, TradeStatus.Requested, TradeStatus.Pending])));
}
