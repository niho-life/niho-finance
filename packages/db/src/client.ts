import { PrismaPg } from "@prisma/adapter-pg";
import { assertNihoFinanceDatabase, requireDatabaseUrl } from "./env";
import { PrismaClient } from "./prisma";

export interface CreatePrismaClientOptions {
  /** Defaults to `DATABASE_URL` (checked to be a niho-finance database). */
  databaseUrl?: string;
}

export function createPrismaClient(options: CreatePrismaClientOptions = {}): PrismaClient {
  const connectionString = options.databaseUrl ?? requireDatabaseUrl();
  assertNihoFinanceDatabase(connectionString);
  const schema = new URL(connectionString).searchParams.get("schema") || undefined;
  const adapter = new PrismaPg(
    {
      connectionString,
      max: 3,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 300_000,
      // 送信の順番や期限を SQL の時刻で比べる。サーバーの時間帯が UTC でなくても同じに動かす。
      options: "-c timezone=UTC",
    },
    { schema },
  );
  return new PrismaClient({ adapter });
}

const globalForPrisma = globalThis as typeof globalThis & { __nihoFinancePrisma?: PrismaClient };

/** One shared client per process (Next.js dev reloads modules; the client must not multiply). */
export function getPrismaClient(): PrismaClient {
  globalForPrisma.__nihoFinancePrisma ??= createPrismaClient();
  return globalForPrisma.__nihoFinancePrisma;
}
