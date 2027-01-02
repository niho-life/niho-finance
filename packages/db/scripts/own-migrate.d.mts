import type { BackupSnapshot } from "../src/backup";

export function migrate(dir: string): Promise<void>;
export function restoreOwnTables(snapshot: BackupSnapshot): Promise<void>;
export function installedHash(): string | null;
