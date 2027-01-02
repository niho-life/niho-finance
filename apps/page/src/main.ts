import { Pool } from "pg";
import { readEnv } from "./env";
import { createPageServer } from "./server";

const env = readEnv(process.env);
const pool = new Pool({
  connectionString: env.databaseUrl,
  max: 5,
  statement_timeout: 5000,
  connectionTimeoutMillis: 5000,
});
pool.on("error", () => process.stdout.write('{"status":503,"ms":0}\n'));
const server = createPageServer(pool, env.onCloudRun, (record) => {
  process.stdout.write(JSON.stringify(record) + "\n");
});
server.listen(env.port, env.host);

function stop() {
  setTimeout(() => process.exit(1), 9000).unref();
  server.close(() => void pool.end().then(() => process.exit(0)));
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
