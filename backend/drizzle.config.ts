// drizzle-kit's settings. The migrations that make Postgres's tables are in model/tables, and
// drizzle-kit migrate applies them at the address Radius gives whatever connects to Postgres. The
// first is written by hand, so drizzle-kit doesn't read the schema for it, which it asks for anyway.
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./trades.ts",
  out: "../model/tables",
  dbCredentials: {
    host: process.env.CONNECTION_POSTGRES_HOST!,
    port: Number(process.env.CONNECTION_POSTGRES_PORT),
    user: process.env.CONNECTION_POSTGRES_USERNAME,
    password: process.env.CONNECTION_POSTGRES_LOGIN_PASSWORD,
    database: process.env.CONNECTION_POSTGRES_DATABASE!,
    ssl: false,
  },
});
