export type Role = 'developer' | 'user';

// Status akun portal. Pendaftar baru lewat daftar tunggu berstatus "waiting" sampai
// developer menyetujui. Hanya "accepted" yang boleh memakai API portal.
export type UserStatus = 'waiting' | 'accepted' | 'suspended' | 'blocked';

export interface Account {
  username: string;
  email: string | null;
  role: Role;
  status: UserStatus;
}

export interface ProjectRow {
  id: number;
  slug: string;
  db_name: string;
  role_name: string;
  managed: 'created' | 'imported';
  owner_role: string | null;
  owner_username: string | null;
  status: 'active' | 'over_quota' | 'over_traffic' | 'no_balance' | 'paused';
  plan_bytes: string | number;
  paused_at: Date | null;
  password_enc: string | null;
  note: string;
  created_at: Date;
  password_rotated_at: Date | null;
  size_bytes: string | number | null;
  // Role akses tambahan (lihat db.ts: provisionAccessRolesAsOwner). NULL untuk project yang dibuat sebelum fitur ini.
  app_role_name: string | null;
  app_password_enc: string | null;
  visitor_role_name: string | null;
  visitor_password_enc: string | null;
}

export interface Variables {
  // Body JSON / buffer QRIS. Route yang memakai body mempersempit sendiri.
  body: any;
  user: string;
  account: Account;
  project: ProjectRow;
}

export interface AppEnv {
  Variables: Variables;
}
