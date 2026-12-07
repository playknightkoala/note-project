import type { Migration } from '../migrate.ts';

/**
 * A bound device is a session that is exempt from the 30/90-day limits: `bound_at` marks it, `device_id` names it in
 * the API. Each has its own PIN: `pin_hash`, the wrong guesses since the last right one, after how many idle seconds
 * it locks (0: every time the site is opened), and the unlock token that the browser gets for the PIN and has to send
 * with its requests until `unlocked_until`. `device_activity` keeps where each one was used from (address and browser
 * family), so that a copied cookie shows up in the owner's list; its rows go with the device, however the session ends.
 */
export const migration: Migration = {
  id: '0013_bound_devices',
  up: `ALTER TABLE sessions ADD COLUMN bound_at INTEGER;
  ALTER TABLE sessions ADD COLUMN device_id TEXT;
  ALTER TABLE sessions ADD COLUMN device_name TEXT;
  ALTER TABLE sessions ADD COLUMN pin_hash TEXT;
  ALTER TABLE sessions ADD COLUMN pin_failures INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sessions ADD COLUMN lock_after INTEGER;
  ALTER TABLE sessions ADD COLUMN unlock_token TEXT;
  ALTER TABLE sessions ADD COLUMN unlocked_until INTEGER;
  CREATE UNIQUE INDEX IF NOT EXISTS sessions_device ON sessions(device_id) WHERE device_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS device_activity (
    device_id TEXT NOT NULL,
    ip TEXT NOT NULL,
    agent TEXT NOT NULL,
    first_seen_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    PRIMARY KEY (device_id, ip, agent)
  );
  CREATE TRIGGER IF NOT EXISTS sessions_device_deleted AFTER DELETE ON sessions WHEN OLD.device_id IS NOT NULL
  BEGIN
    DELETE FROM device_activity WHERE device_id = OLD.device_id;
  END;
  CREATE TRIGGER IF NOT EXISTS sessions_device_unbound AFTER UPDATE OF device_id ON sessions WHEN OLD.device_id IS NOT NULL AND NEW.device_id IS NOT OLD.device_id
  BEGIN
    DELETE FROM device_activity WHERE device_id = OLD.device_id;
  END;`,
};
