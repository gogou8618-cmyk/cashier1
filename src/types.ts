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
