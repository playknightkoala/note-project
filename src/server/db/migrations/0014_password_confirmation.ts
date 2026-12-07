import type { Migration } from '../migrate.ts';

/** Until when this session counts as having just entered the account's password: administrator actions need it. */
export const migration: Migration = {
  id: '0014_password_confirmation',
  up: 'ALTER TABLE sessions ADD COLUMN confirmed_until INTEGER;',
};
