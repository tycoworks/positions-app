// drizzle-kit's settings.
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
