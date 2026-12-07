// Request/response contracts shared by server validation and client typing.
import { z } from 'zod';

export const emailSchema = z.string().trim().toLowerCase().email().max(254);
export const usernameSchema = z.string().trim().toLowerCase().regex(/^[a-z0-9_.-]{3,32}$/, '使用者名稱只能用小寫英數字、底線、點與連字號，3 到 32 字');
export const passwordSchema = z.string().min(10, '密碼至少 10 個字元').max(200);
export const displayNameSchema = z.string().trim().min(1, '請輸入顯示名稱').max(80);

export const registerSchema = z.object({
  email: emailSchema,
  username: usernameSchema.optional(),
  displayName: displayNameSchema,
  password: passwordSchema,
  inviteCode: z.string().trim().min(1).max(200).optional(),
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({
  identifier: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(200),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: passwordSchema,
});

export const profileUpdateSchema = z.object({
  displayName: displayNameSchema.optional(),
  username: usernameSchema.nullable().optional(),
});

export const inviteCreateSchema = z.object({
  expiresInHours: z.number().int().min(1).max(720).default(72),
  note: z.string().trim().max(200).optional(),
});

export const userUpdateSchema = z.object({
  disabled: z.boolean().optional(),
  role: z.enum(['admin', 'user']).optional(),
});

export interface UserDto {
  id: string;
  email: string;
  username: string | null;
  displayName: string;
  role: 'admin' | 'user';
  createdAt: number;
}

export interface AdminUserDto extends UserDto { disabledAt: number | null; pageCount: number }

export interface SessionDto {
  user: UserDto; csrfToken: string;
  /** Only when this session is a bound device: its lock setting, and whether the server holds it unlocked right now. */
  device?: { lockAfter: number; open: boolean };
}

export interface InviteDto {
  id: string;
  note: string | null;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
  usedBy: string | null;
  revokedAt: number | null;
}

export interface AuthStatusDto { setupRequired: boolean; /** The first account needs the operator's SETUP_TOKEN. */ setupTokenRequired?: boolean }

// ---- Bound devices ----
/** Browsers a user may keep signed in without the 30/90-day limits. */
export const MAX_BOUND_DEVICES = 5;
export const PIN_LENGTH = 6;
/** Wrong PINs in a row before the device is unbound and has to sign in with the password again. */
export const MAX_PIN_FAILURES = 5;
/** After how many idle seconds a bound device asks for its PIN again; 0 asks every time the site is opened. */
export const LOCK_AFTER_OPTIONS = [0, 300, 600, 1800, 3600] as const;
export type LockAfter = typeof LOCK_AFTER_OPTIONS[number];
/** With "every time", a page that is left open still locks after this long without input. */
export const OPEN_PAGE_IDLE_SECONDS = 300;
/** How long without input until the device locks. */
export const idleLimitSeconds = (lockAfter: number): number => lockAfter > 0 ? lockAfter : OPEN_PAGE_IDLE_SECONDS;
/** One digit repeated, or a run up or down (123456, 987654): the first things anybody would try. */
export function weakPin(pin: string): boolean {
  const digits = [...pin].map(Number);
  const steps = digits.slice(1).map((digit, index) => digit - digits[index]!);
  return steps.every(step => step === 0) || steps.every(step => step === 1) || steps.every(step => step === -1);
}
export const pinSchema = z.string().regex(/^[0-9]{6}$/, 'PIN 必須是 6 位數字').refine(pin => !weakPin(pin), 'PIN 太容易猜到，請不要用相同或連續的數字');
export const lockAfterSchema = z.number().refine((value): value is LockAfter => (LOCK_AFTER_OPTIONS as readonly number[]).includes(value), '不支援的鎖定時間');
export const deviceBindSchema = z.object({
  password: z.string().min(1).max(200),
  name: z.string().trim().min(1, '請輸入裝置名稱').max(60, '裝置名稱最多 60 個字'),
  pin: pinSchema,
  lockAfter: lockAfterSchema,
});
/** Unlocking takes whatever was typed: a wrong PIN and a malformed one are the same refusal and both count. */
export const deviceUnlockSchema = z.object({ pin: z.string().min(1).max(32) });
export const deviceSettingsSchema = z.object({ lockAfter: lockAfterSchema });
/** What a browser gets for the right PIN: it sends `unlockToken` with every request until the device locks again. */
export interface DeviceUnlockDto { unlockToken: string; lockAfter: number }
export type DeviceBindInput = z.infer<typeof deviceBindSchema>;
/** One address and browser family (a `userAgentKey`, e.g. "Mac/Chrome") a bound device was used from. */
export interface DeviceActivityDto { ip: string; agent: string; firstSeenAt: number; lastSeenAt: number }
export interface DeviceDto {
  id: string; name: string; boundAt: number; lastSeenAt: number; lockAfter: number;
  /** The browser family and the address that bound it. */
  agent: string; ip: string | null;
  /** The browser that asked. */
  current: boolean;
  /** Where it was used from, newest first, at most twenty. */
  activity: DeviceActivityDto[];
  /** Some of that use came from another browser family than the one that bound it: possibly a copied cookie. */
  agentChanged: boolean;
}
export const passwordConfirmSchema = z.object({ password: z.string().min(1).max(200) });
export interface DevicesDto { devices: DeviceDto[]; limit: number; /** Binding needs HTTPS; false when this connection is not. */ canBind: boolean }

// ---- Pages ----
export const pageIdSchema = z.string().uuid();
export type PageKind = 'page' | 'database' | 'row';

export interface PageNode {
  id: string; parentId: string | null; kind: PageKind; title: string; icon: string | null; position: number;
  isFavorite: boolean; favoritePosition: number | null; hasChildren: boolean; updatedAt: number;
  /** Only present (and true) on a page the owner shares: it has a public link or at least one member. */
  shared?: boolean;
}
export interface TreeDto { pages: PageNode[] }

export interface PageDto {
  id: string; parentId: string | null; kind: PageKind; databaseId: string | null; title: string; icon: string | null;
  coverUrl: string | null; coverPosition: number; fullWidth: boolean; content: unknown[]; version: number;
  isFavorite: boolean; trashedAt: number | null; createdAt: number; updatedAt: number;
}
export interface Breadcrumb { id: string; title: string; icon: string | null; kind: PageKind }
/** How the reader may use a page that belongs to someone else. Never present on the reader's own pages. */
export interface PageAccess { role: 'viewer' | 'editor'; /** The shared page this one is reached through. */ rootId: string; owner: { id: string; name: string } }
export interface PageResponse { page: PageDto; breadcrumbs: Breadcrumb[]; access?: PageAccess }
export interface PageHeadDto { version: number; updatedAt: number; title: string }

export const createPageSchema = z.object({
  parentId: pageIdSchema.nullable().optional(),
  kind: z.enum(['page', 'database']).default('page'),
  title: z.string().max(500).default(''),
  afterId: pageIdSchema.nullable().optional(),
  icon: z.string().max(16).nullable().optional(),
});
export const patchPageSchema = z.object({
  title: z.string().max(500).optional(),
  icon: z.string().max(16).nullable().optional(),
  coverFileId: z.string().uuid().nullable().optional(),
  coverPreset: z.string().regex(/^gradient:[0-9]$/).nullable().optional(),
  coverPosition: z.number().int().min(0).max(100).optional(),
  fullWidth: z.boolean().optional(),
});
export const movePageSchema = z.object({ parentId: pageIdSchema.nullable(), index: z.number().int().min(0).max(100_000) });
export const favoriteSchema = z.object({ favorite: z.boolean() });
export const contentSchema = z.object({ content: z.array(z.unknown()).max(20_000), overwrite: z.boolean().default(false) });

export interface TrashItemDto {
  id: string; title: string; icon: string | null; kind: PageKind; trashedAt: number;
  /** Pages that went to the trash with it and come back with it. */
  descendantCount: number;
  /** Trash items listed on their own that deleting this one permanently removes too (with what is in them): rows of a database that goes. */
  alsoDeletedCount: number;
}
export interface VersionDto { id: string; version: number; title: string; reason: string; createdAt: number; size: number }

// ---- Search ----
export const searchQuerySchema = z.object({
  q: z.string().trim().max(200).default(''),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});
export interface SearchResult {
  id: string; title: string; icon: string | null; kind: PageKind; updatedAt: number;
  breadcrumbs: Breadcrumb[];
  /** Plain text only. The client renders highlighted pieces as React text nodes. */
  snippet: string;
}
export interface SearchResponse { results: SearchResult[]; total: number; limit: number; offset: number }
