export interface SessionData {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  displayName: string;
  companyCode: string;
  companyName?: string;
  role?: string;
  branchCode?: string | null;
  serverUrl: string;
  username: string;
}

export interface BranchStatus {
  code: string;
  name: string;
  active: boolean;
  online?: boolean;
  lastSeen: string | null;
  lastSyncOk: string | null;
  lastError: string | null;
  errors24h: number;
  eventsReceived?: number;
  heldEvents?: number;
  todaySales?: number;
  totalSales?: number;
  invoiceCount?: number;
}

export interface StatusResponse {
  companyCode: string;
  companyName?: string;
  connected: number;
  disconnected?: number;
  lastGeneralSync?: string | null;
  branches: BranchStatus[];
  usage?: {
    today: { requests: number; bytesIn: number; bytesOut: number; errors: number };
    month: { requests: number; bytesIn: number; bytesOut: number };
    totalEvents: number;
    pendingPriceApprovals: number;
  };
}

export interface DailySales {
  day: string;
  total: number;
}

export interface RecentSale {
  invoice: string;
  originalInvoice?: string | null;
  isReturn: boolean;
  total: number;
  time: string;
}

export interface TopProduct {
  barcode: string;
  name: string;
  quantity: number;
}

export interface ShiftSummary {
  userName: string;
  status: string;
  startedAt: string;
  closedAt: string;
  cashSales: number;
  cardSales: number;
  traderPayments: number;
  shopPurchases: number;
}

export interface MobileSummary {
  companyCode: string;
  branchCode: string;
  branchName?: string;
  todaySales: number;
  todayGrossSales?: number;
  todayReturns?: number;
  todayInvoices: number;
  purchaseInvoices: number;
  purchaseItems: number;
  todayPurchasesTotal?: number;
  todayExpenses: number;
  todayShopPurchases: number;
  todayTraderPayments: number;
  shiftsStarted: number;
  latestShift: ShiftSummary | null;
  userLatestShift?: ShiftSummary | null;
  products: number;
  sevenDays: DailySales[];
  recentSales: RecentSale[];
  topProducts: TopProduct[];
  lastSync: string | null;
}

export interface MobileEvent {
  id: number;
  eventId: string;
  branchCode: string;
  entityType: string;
  operation: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface MobileEventsResponse {
  branchCode: string;
  events: MobileEvent[];
  hasMore?: boolean;
  nextBeforeId?: number | null;
}

export interface CloudBackupMeta {
  id: string;
  companyCode: string;
  branchCode?: string | null;
  kind: 'cloud' | 'safety' | string;
  label?: string | null;
  encrypted: boolean;
  sizeBytes: number;
  createdBy?: string | null;
  createdAt: string;
}

export interface BackupActivityItem {
  id?: number;
  time: string;
  op: string;
  status: string;
  user: string;
  details: string;
}

export interface BackupOverviewResponse {
  companyCode: string;
  r2Enabled: boolean;
  cloudBackups: CloudBackupMeta[];
  latestCloud: CloudBackupMeta | null;
  activities: BackupActivityItem[];
}

export interface BackupSnapshotPayload {
  app: string;
  schemaVersion?: number;
  exportedAt: string;
  companyCode: string;
  companyName?: string;
  branches: unknown[];
  users?: unknown[];
  productPrices?: unknown[];
  priceChanges: unknown[];
  eventsCount: number;
  events: unknown[];
}

export interface BackupUploadResponse {
  ok: boolean;
  id: string;
  branchCode: string;
  sizeBytes: number;
  encrypted: boolean;
  storage: 'r2' | 'd1' | string;
  eventsCount: number;
  branchesCount: number;
  createdAt: string;
}

export interface BackupRestoreResponse {
  ok: boolean;
  safetyBackupId: string;
  restoredBranches: number;
  restoredUsers?: number;
  restoredPrices: number;
  restoredPriceChanges?: number;
  restoredEvents: number;
  branchPairing?: Array<{ code: string; key: string }>;
}

export interface UserSummary {
  username: string;
  role: string;
  display_name: string | null;
  branch_code?: string | null;
  active: boolean;
  updated_at: string | null;
}

export interface UsersResponse {
  companyCode: string;
  users: UserSummary[];
}

export interface SyncLogEntry {
  id: number;
  ts: string;
  company_code: string;
  branch_code: string | null;
  direction: string;
  entity_type: string | null;
  count: number;
  result: string;
  detail: string | null;
}

export interface CreateBranchResponse {
  code: string;
  name: string;
  key: string;
  note?: string;
}

export interface RotateKeyResponse {
  code: string;
  key: string;
  note?: string;
}

export interface MobileReturnResponse {
  accepted: boolean;
  eventId: string;
  invoiceNo: string;
  originalInvoiceNo: string;
  total: number;
}
