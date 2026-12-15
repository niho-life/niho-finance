import { createPrismaClient } from "../src/client";
import { migrateYearEndAddresses } from "../src/year-end-addresses";

async function main() {
  const prisma = createPrismaClient();
  try {
    const count = await migrateYearEndAddresses(prisma, "system:year-end-address-migration");
    console.log(`移行した年末調整の申告: ${count} 件`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch(() => {
  console.error("住所の移行を完了できませんでした。接続先と個人情報の鍵の設定を確認してください");
  process.exitCode = 1;
});
