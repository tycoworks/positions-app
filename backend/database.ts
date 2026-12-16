// The two databases compose.yaml names. The function writes the record, the tables in Postgres, and
// reads the views in Materialize, which tycostream reads too. It does both through Drizzle.
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";

const recordPool = new pg.Pool({
  host: process.env.RECORD_HOST,
  port: Number(process.env.RECORD_PORT),
  user: process.env.RECORD_USER,
  password: process.env.RECORD_PASSWORD,
  database: process.env.RECORD_NAME,
});
const viewsPool = new pg.Pool({
  host: process.env.DATABASE_HOST,
  port: Number(process.env.DATABASE_PORT),
  user: process.env.DATABASE_USER,
  password: process.env.DATABASE_PASSWORD,
  database: process.env.DATABASE_NAME,
  options: process.env.DATABASE_OPTIONS,   // settings for each session, from compose.yaml
});
// A connection that drops while idle is replaced on the next statement
for (const pool of [recordPool, viewsPool]) {
  pool.on("error", (error: Error) => console.warn(`database connection lost: ${error.message}`));
}

export const record = drizzle(recordPool);
export const views = drizzle(viewsPool);
