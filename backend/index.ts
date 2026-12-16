// The function Restate calls. It holds the trades, the trades table's mutations, and the limits.
import * as restate from "@restatedev/restate-sdk/lambda";
import { limits } from "./limits.ts";
import { trades, tradesMutations } from "./trades.ts";

export const handler = restate.createEndpointHandler({ services: [trades, tradesMutations, limits] });
