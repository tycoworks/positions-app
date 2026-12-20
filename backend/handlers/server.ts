// The handlers as a server that Restate calls.
import * as restate from "@restatedev/restate-sdk";
import { limits } from "./limits.ts";
import { trades, tradesMutations } from "./trades.ts";

restate.serve({ services: [trades, tradesMutations, limits] });
