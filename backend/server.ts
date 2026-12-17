// The handlers as a server that Restate calls, on Kubernetes. It holds what index.ts holds, and listens
// on 9080, the port Restate's operator looks for.
import * as restate from "@restatedev/restate-sdk";
import { limits } from "./limits.ts";
import { trades, tradesMutations } from "./trades.ts";

restate.serve({ services: [trades, tradesMutations, limits] });
