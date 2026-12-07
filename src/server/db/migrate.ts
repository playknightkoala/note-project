import type { Db } from './driver.ts';
import { migration as init } from './migrations/0001_init.ts';
import { migration as coverPreset } from './migrations/0002_cover_preset.ts';
import { migration as searchContent } from './migrations/0003_search_content.ts';
import { migration as databaseVersions } from './migrations/0004_database_versions.ts';
import { migration as annotations } from './migrations/0005_annotations.ts';
import { migration as databaseViews } from './migrations/0006_database_views.ts';
import { migration as offlineOperations } from './migrations/0007_offline_operations.ts';
import { migration as offlineReceipts } from './migrations/0008_offline_receipts.ts';
import { migration as shares } from './migrations/0009_shares.ts';
import { migration as shareAccountLink } from './migrations/0010_share_account_link.ts';
import { migration as shareSingleLink } from './migrations/0011_share_single_link.ts';
import { migration as shareInvitations } from './migrations/0012_share_invitations.ts';
import { migration as boundDevices } from './migrations/0013_bound_devices.ts';
import { migration as passwordConfirmation } from './migrations/0014_password_confirmation.ts';

export interface Migration { id: string; up: string }
export const migrations: Migration[] = [init, coverPreset, searchContent, databaseVersions, annotations, databaseViews, offlineOperations, offlineReceipts, shares, shareAccountLink, shareSingleLink, shareInvitations, boundDevices, passwordConfirmation];

/** Applies every migration whose id is not yet recorded, each in its own immediate transaction. Idempotent. */
export function migrate(db: Db, list: Migration[] = migrations): string[] {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const applied = new Set(db.all<{ id: string }>('SELECT id FROM schema_migrations').map(row => row.id));
  const ran: string[] = [];
  for (const migration of list) {
    if (applied.has(migration.id)) continue;
    db.transaction(() => {
      db.exec(migration.up);
      db.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', migration.id, Date.now());
    });
    ran.push(migration.id);
  }
  return ran;
}
