// The two databases, by the names Radius gives whatever connects to them, which compose.yaml gives
// too. The function writes the record, the tables in Postgres, and reads the views in Materialize,
// which tycostream reads too. It does both through Drizzle.
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

const recordPool = new pg.Pool({
  host: process.env.CONNECTION_POSTGRES_HOST,
  port: Number(process.env.CONNECTION_POSTGRES_PORT),
  user: process.env.CONNECTION_POSTGRES_USERNAME,
  password: process.env.CONNECTION_POSTGRES_LOGIN_PASSWORD,
  database: process.env.CONNECTION_POSTGRES_DATABASE,
});
const materialize = {
  host: process.env.CONNECTION_MATERIALIZE_HOST,
  port: Number(process.env.CONNECTION_MATERIALIZE_PORT),
  user: process.env.CONNECTION_MATERIALIZE_USERNAME,
  database: process.env.CONNECTION_MATERIALIZE_DATABASE,
};
// The views two ways. A plain read gives what Materialize has now, which is enough for a price. A read
// with real-time recency waits until Materialize has every change Postgres had when it was sent, so a
// read straight after a write sees it. It takes about a second. Setup lets Materialize do it.
const viewsPool = new pg.Pool(materialize);
const realTimeViewsPool = new pg.Pool({ ...materialize, options: "-c real_time_recency=true" });
// A connection that drops while idle is replaced on the next statement
for (const pool of [recordPool, viewsPool, realTimeViewsPool]) {
  pool.on("error", (error: Error) => console.warn(`database connection lost: ${error.message}`));
}

export const record = drizzle(recordPool);
export const views = drizzle(viewsPool);
export const realTimeViews = drizzle(realTimeViewsPool);
