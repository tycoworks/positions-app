// The handlers write the record, the tables in Postgres, and read the views where the backend reads
// them: in Materialize for tycoworks, and in Postgres beside the record for hasura.
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

const recordPool = new pg.Pool({
  host: process.env.CONNECTION_POSTGRES_HOST,
  port: Number(process.env.CONNECTION_POSTGRES_PORT),
  user: process.env.CONNECTION_POSTGRES_USERNAME,
  password: process.env.CONNECTION_POSTGRES_LOGIN_PASSWORD,
  database: process.env.CONNECTION_POSTGRES_DATABASE,
});
// In Materialize, each read waits until it has every change Postgres had when it was sent, so a read
// straight after a write sees it. In Postgres, a read sees every committed write already.
const viewsPool =
  process.env.BACKEND === "tycoworks"
    ? new pg.Pool({
        host: process.env.CONNECTION_MATERIALIZE_HOST,
        port: Number(process.env.CONNECTION_MATERIALIZE_PORT),
        user: process.env.CONNECTION_MATERIALIZE_USERNAME,
        database: process.env.CONNECTION_MATERIALIZE_DATABASE,
        options: "-c real_time_recency=true",
      })
    : recordPool;
// A connection that drops while idle is replaced on the next statement
for (const pool of new Set([recordPool, viewsPool])) {
  pool.on("error", (error: Error) => console.warn(`database connection lost: ${error.message}`));
}

export const record = drizzle(recordPool);
export const views = drizzle(viewsPool);
