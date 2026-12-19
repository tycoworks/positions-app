// A trade, from request to outcome, as a state machine declared in XState: its statuses, and the
// moves allowed between them. Restate runs the machine as the `trades` Virtual Object, one for each
// trade under the request's id, and keeps its snapshot. The instrument's limits write the row as
// Requested and then the outcome, and each later move writes its status, through Drizzle, at the foot
// of the file. The trades table's mutations, which start the machine and answer it, come after it.
import * as restate from "@restatedev/restate-sdk/lambda";
import { createMachineObject, fromHandler, fromPromise } from "@restatedev/xstate";
import { and, eq, inArray, sql } from "drizzle-orm";
import { integer, numeric, pgEnum, pgMaterializedView, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { type EventFrom, setup, types } from "xstate";
import { z } from "zod";
import { TradeStatus } from "../model/enums.ts";
import { record, views } from "./database.ts";
import { type Checked, limits } from "./limits.ts";

// The state a trade has no status for: when its check fails, as for an instrument with no price
const INVALID = "Invalid";

// What the machine starts from. The quantity is positive to buy and negative to sell. A request that
// doesn't fit this is turned away before the machine is created.
const Request = z.object({
  instrumentId: z.number().int(),
  quantity: z.number().int().refine((quantity) => quantity !== 0, "quantity can't be zero"),
});
type Request = z.infer<typeof Request>;

// What the machine keeps for a trade. The id, and how long an approval may take, in seconds, arrive
// with the check. The wait is the instrument's, from the limit rules.
type Context = Request & { id: string | null; approvalWait: number | null };

// Asks the instrument's limits to decide the trade
const check = fromHandler<Checked & { id: string }, Request>(async ({ input, ctx }) => {
  const checked = await ctx.objectClient(limits, String(input.instrumentId)).check({ id: ctx.key, quantity: input.quantity });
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
  // How long a pending trade waits for an answer before it expires: its instrument's approval wait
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
        input: ({ context }) => ({ instrumentId: context.instrumentId, quantity: context.quantity }),
        onDone: ({ output }) => ({
          target: output.status,
          context: { id: output.id, approvalWait: output.approvalWait },
        }),
        onError: { target: INVALID },
      },
    },
    // Waits for a second person's answer. If none comes in time, it expires: Restate keeps the timer.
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
// writes the table as it would through Hasura. Each body holds the mutation's arguments. Each mutation
// goes to the trade's machine, the one writer of its row: an insert starts it, and setting the status
// answers it. The service is named for the table, and the gateway takes every service named this way.
// They're written by hand, in the shape a generator reading the table and the machine would give.
const InsertTradesOne = z
  .object({
    object: z
      .object({ id: z.string(), instrument_id: z.number().int(), quantity: z.number().int() })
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
    // Asks for a trade, by starting its machine under the trade's id. The id is the start's idempotency
    // key too, so the same request sent again books nothing more. What happens next comes as the
    // trade's status.
    insert_trades_one: restate.handlers.handler(
      { input: restate.serde.schema(InsertTradesOne) },
      async (ctx: restate.Context, { object }: z.infer<typeof InsertTradesOne>): Promise<void> => {
        await ctx
          .objectClient(trades, object.id)
          .create({ instrumentId: object.instrument_id, quantity: object.quantity }, restate.rpc.opts({ idempotencyKey: object.id }));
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

// The trades table, in the record, and the limits view that gives an instrument its latest price, as
// model/tables and model/views define them. In a firm, these writes would go to whatever owns
// its trades.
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
  latestPrice: numeric("latest_price", { mode: "number" }).notNull(),
}).existing();

// Writes a trade as a new row, Requested, at the instrument's latest price, and gives the status its
// row has. The price is the one Materialize has, without waiting for Postgres's newest. An instrument the limits view doesn't have writes nothing, and gives none. A trade that is
// already written is left as it is, so this is safe to repeat.
export async function insertTrade(id: string, instrumentId: number, quantity: number): Promise<TradeStatus | undefined> {
  const [instrument] = await views
    .select({ price: limitsView.latestPrice })
    .from(limitsView)
    .where(eq(limitsView.instrumentId, instrumentId));
  if (!instrument) return undefined;
  await record
    .insert(tradesTable)
    .values({
      id,
      instrumentId,
      quantity,
      price: instrument.price,
      executedAt: sql`now()::timestamp`,
      status: TradeStatus.Requested,
    })
    .onConflictDoNothing();
  const [row] = await record.select({ status: tradesTable.status }).from(tradesTable).where(eq(tradesTable.id, id));
  return row.status;
}

// Moves a request, or a pending trade, to its next status. A trade that is neither is left as it is,
// so this is safe to repeat. Only booking moves its time, since that is when it executes: a rejected
// or expired request keeps the time it was made.
export async function updateTrade(id: string, status: TradeStatus): Promise<void> {
  await record
    .update(tradesTable)
    .set(status === TradeStatus.Booked ? { status, executedAt: sql`now()::timestamp` } : { status })
    .where(and(eq(tradesTable.id, id), inArray(tradesTable.status, [TradeStatus.Requested, TradeStatus.Pending])));
}
