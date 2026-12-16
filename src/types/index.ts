// ─── API Response Wrapper ──────────────────────────────────────────────────────
export interface ApiResponse<T = unknown> {
  success: boolean
  data:    T
  message?: string
  errors?:  Record<string, string[]>
  pagination?: Pagination
}

export interface Pagination {
  page:        number
  limit:       number
  total:       number
  total_pages: number
}

// ─── Auth ──────────────────────────────────────────────────────────────────────
// 'auditor' exists in the backend's role constraint (utils/roles.js).
// 'manager' is a real role (backend migration 056),
// even though users.role has never actually accepted it.
export type UserRole = 'owner' | 'admin' | 'manager' | 'accountant' | 'cashier' | 'auditor' | 'viewer'

export interface User {
  id:              string
  name:            string
  email:           string | null
  phone?:          string | null
  phone_verified?: boolean
  email_verified?: boolean
  role:            UserRole
  is_active:       boolean
  company_id:      string
  created_at:      string
  last_login_at?:  string
  /** Whether this user can reverse posted entries — also gates editing a posted voucher. */
  can_reverse_entries?: boolean
  /** Real, backend-enforced permission flags (see requirePermission() in the API). */
  can_post_vouchers?:   boolean
  can_approve_vouchers?: boolean
  can_lock_periods?:    boolean
  /** Whether a Security PIN is set for step-up verification (never the
   *  hash itself — that's never sent to the frontend). */
  hasPin?: boolean
  /** Effective permissions computed by the SERVER (role defaults + per-user switches). The only source for can(). */
  permissions?: string[]
  /** Two-stage login: the user's Role IDs (public identifiers; the Role Password is never sent). Admin list only. */
  role_credentials?: { role: string; role_code: string; is_active: boolean; locked?: boolean; last_verified_at?: string | null }[]
  can_backdate_entries?: boolean
}

export interface Company {
  id:              string
  name:            string
  address?:        string
  phone?:          string
  email?:          string
  website?:        string
  pan_no?:         string
  registration_no?: string
  logo_url?:       string
  date_system:     'BS' | 'AD'
  invoice_prefix:  string
  currency:        string
  vat_percent:     number
}

// ─── Multi-Company ──────────────────────────────────────────────────────────
// A row from GET /companies — a Company the current user can access, plus
// membership metadata (which one is their default, which one is active now).
export interface UserCompany extends Company {
  is_default: boolean
  is_current: boolean
  is_active?: boolean
}

// ─── Settings Center (companies.settings jsonb) ────────────────────────────────
export interface CompanyPreferences {
  general: {
    dateDisplayMode:     'AD' | 'BS' | 'BOTH'
    numberFormat:        string
    timeZone:            string
    defaultPaymentMode:  string // 'none' | 'cash' | 'credit' | ...
    roundOff:            boolean
  }
  salesPurchase: {
    invoicePrefixOverride: string
    roundOff:              boolean
    taxPercentOverride:    number | null
    creditDays:            number
    allowNegativeStock:    boolean
    allowExpiredBatchSale: boolean
    requireBatchOnSale:    boolean
    requireExpiryOnBatch:  boolean
  }
  accounting: {
    voucherNumberingPrefix:   Record<string, string>
    defaultCashAccountId:     string | null
    defaultBankAccountId:     string | null
    customerControlAccountId: string | null
    supplierControlAccountId: string | null
    discountAccountId:        string | null
    roundOffAccountId:        string | null
  }
  notifications: {
    lowStock:           boolean
    expiry:             boolean
    outstandingBalance: boolean
    paymentDue:         boolean
    backupFailure:      boolean
    systemAlerts:       boolean
  }
  sensitiveActions: {
    paymentModeEdit:  boolean
    invoiceCancel:    boolean
    fiscalYearChange: boolean
    companySettings:  boolean
  }
  backup: {
    autoEnabled: boolean
    frequency:   'daily' | 'weekly' | 'monthly'
  }
}

export interface Backup {
  id:            string
  company_id:    string
  type:          'manual' | 'auto'
  status:        'pending' | 'success' | 'failed'
  file_name?:    string | null
  size_bytes?:   number | null
  checksum?:     string | null
  verified:      boolean
  verified_at?:  string | null
  error_message?: string | null
  created_at:    string
  updated_at:    string
}

/** One row from GET /accounting/ledger/:account_id (see reportingEngine.js `ledger()`). */
export interface AccountLedgerRow {
  entry_date:      string
  event_type?:     string
  period_ref?:     string
  voucher_id?:      string
  voucher_no?:      string
  voucher_type?:    string
  reference_no?:    string
  account_id:       string
  debit:            number
  credit:           number
  description?:     string
  party_name?:      string
  is_edited?:       boolean
  running_balance:  number
}

export interface AccountLedgerResponse {
  account:          Account
  opening_balance:  number
  closing_balance:  number
  total_debit:      number
  total_credit:     number
  rows:             AccountLedgerRow[]
  total:            number
  page:             number
  limit:            number
}

export interface AuthState {
  token:           string | null
  user:            User | null
  company:         Company | null
  isAuthenticated: boolean
}

// ─── Products / Inventory ─────────────────────────────────────────────────────
export interface Product {
  id:            string
  item_code:     string
  barcode?:      string
  name:          string
  generic_name?: string
  company_name?: string
  category?:     string
  unit:          string
  mrp:           number
  sales_rate:    number
  purchase_rate: number
  tax_rate?:     number   // actual DB column name
  vat_percent?:  number   // aliased in /search route; use tax_rate ?? vat_percent ?? 13
  cc_pct?:       number   // C.C% — actual DB column name on products
  min_stock:     number
  current_stock: number
  is_active:     boolean
  online_image_url?: string | null  // product photo URL (legacy column name)
  created_at?:   string
  // ── Inventory Planning (Smart Purchase Suggestions) — all optional,
  // null/undefined means "use the company default" (see PurchaseSuggestionSettings).
  preferred_supplier_id?:    string | null
  supplier_lead_time_days?:  number | null
  safety_stock_days?:        number | null
  safety_stock_qty?:         number | null
  reorder_point_override?:   number | null
  exclude_from_suggestions?: boolean
  // ── Retail Sale (blister cutting) profile — migration 048, all optional.
  tablets_per_strip?: number | null
  tablet_shape?:      'round' | 'oval' | 'capsule' | 'square' | 'oblong' | 'diamond' | null
  tablet_colors?:     string | null   // "#rrggbb" or "#rrggbb,#rrggbb" (two-tone)
  blister_color?:     string | null   // "#rrggbb" — colour of the blister foil itself (null = default silver)
}

// ─── Smart Purchase Suggestions ────────────────────────────────────────────────
export type SuggestionStatus = 'critical' | 'low_stock' | 'reorder_recommended' | 'healthy' | 'no_sales_data'

export interface PurchaseSuggestion {
  product_id:               string
  item_code:                string
  name:                     string
  category?:                string
  unit:                     string
  current_stock:            number
  available_stock:          number
  reserved_stock:           number
  avg_daily_sales:          number
  total_sold:               number
  returned_qty:             number
  lead_time_days:           number
  lead_time_demand:         number
  safety_stock:             number
  reorder_point:            number
  incoming_stock:           number
  suggested_qty:            number
  days_remaining:           number | null
  status:                   SuggestionStatus
  status_label:             string
  preferred_supplier_id?:   string | null
  preferred_supplier_name?: string | null
  latest_purchase_price?:   number | null
  estimated_value?:         number | null
}

export interface PurchaseSuggestionSummary {
  products_to_purchase:  number
  critical_products:     number
  total_suggested_qty:   number
  total_estimated_value: number
  dateFrom?: string
  dateTo?:   string
  days?:     number
}

export interface PurchaseSuggestionSettings {
  defaultPeriodDays:          number
  includeZeroSalesProducts:   boolean
  salesAnalysisMethod:        string
  defaultLeadTimeDays:        number
  safetyStockDays:            number
  criticalStockDays:          number
  lowStockDays:               number
  considerIncomingPurchaseOrders: boolean
  considerReservedStock:      boolean
  useProductSpecificSettings: boolean
}

export type PurchaseOrderStatus = 'pending' | 'approved' | 'partially_received' | 'received' | 'cancelled'

export interface PurchaseOrderItem {
  id?:            string
  product_id:     string | null
  product_name:   string
  qty_ordered:    number
  qty_received:   number
  rate:           number
  amount:         number
}

export interface PurchaseOrder {
  id:               string
  company_id:       string
  supplier_id?:     string | null
  supplier_name?:   string | null
  order_no:         string
  order_date:       string
  expected_date?:   string | null
  source:           'manual' | 'suggestion'
  status:           PurchaseOrderStatus
  estimated_total:  number
  notes?:           string | null
  created_at:       string
  items?:           PurchaseOrderItem[]
  bills?:           { id: string; bill_no: string; date_ad: string; net_total: number; status: string }[]
}

/**
 * A manufacturer/brand directory entry for the Product form's Manufacturer
 * selector. There's no backend Manufacturer table yet — Product only has
 * a plain `company_name` string column (see Product below). This type is
 * a client-side "master data" record maintained by services/manufacturers.ts;
 * only its `name` ever gets written into a product's `company_name` field.
 */
export interface Manufacturer {
  id:             string
  name:           string
  short_name?:    string
  contact_person?:string
  phone?:         string
  email?:         string
  address?:       string
  website?:       string
  pan_no?:        string
  is_active:      boolean
  notes?:         string
  /** Default C.C% (bonus-quantity charge, see calcRowAmount) for products
   *  from this manufacturer. Only ever used to pre-fill a *new* product's
   *  own cc_pct when this manufacturer is selected — it's a starting
   *  point, not a live link; changing it later never touches products
   *  already created under it. */
  cc_pct?:        number
  created_at:     string
}

export interface StockBatch {
  id:           string
  product_id:   string
  product_name: string
  item_code:    string
  batch_no?:    string
  expiry?:      string
  expiry_date?: string
  qty_available: number
  purchase_rate: number
  sales_rate:   number
  // Optional — not guaranteed to be sent by every backend deployment yet.
  // The Batch Selection popup shows whichever of these is present (if
  // any) and falls back to "—" otherwise; see utils/batch.ts:getRackLocation.
  rack_location?:  string | null
  location?:       string | null
  shelf_location?: string | null
  bin_location?:   string | null
}

// One opening-inventory batch/line for a product, as returned by
// GET /products/:id/opening-batches. Each row is an independent batch —
// never merged with, or a replacement for, any other row.
export interface OpeningInventoryBatch {
  id:            string
  batch_no?:     string
  expiry?:       string
  expiry_date?:  string
  receipt_date:  string
  qty_received:  number
  qty_remaining: number
  unit_cost:     number
  total_cost:    number
  created_at?:   string
}

// ─── Parties ──────────────────────────────────────────────────────────────────
export type PartyType = 'customer' | 'supplier'

export interface Party {
  id:                   string
  code:                 string
  name:                 string
  type:                 PartyType
  phone?:               string
  email?:               string
  address?:             string
  pan_no?:              string
  credit_limit?:        number
  credit_days?:         number
  opening_balance:      number
  current_balance:      number
  is_active:            boolean
  created_at:           string
  control_account_id?:  string
  control_account_name?: string
  control_account_code?: string
}

export interface LedgerEntry {
  date:            string
  reference:       string
  description:     string
  debit:           number
  credit:          number
  running_balance: number
  voucher_type?:   string
}

// ─── Sales ────────────────────────────────────────────────────────────────────
export type PaymentMode   = 'cash' | 'credit' | 'bank' | 'cheque' | 'upi' | 'card' | 'online'
export type InvoiceStatus = 'active' | 'cancelled' | 'returned'

export interface SaleItem {
  product_id:    string
  product_name:  string
  batch_no?:     string
  /** Exact inventory_batches lot id selected in the Batch Selection popup —
   *  ensures the backend deducts from that precise batch, not just any lot
   *  sharing the same batch_no. */
  batch_id?:     string
  expiry?:       string
  qty:           number
  bonus?:        number
  rate:          number
  discount_pct?: number
  cc_pct?:       number
  vat_pct?:      number
  amount:        number
  cc_amount?:    number
  /** Extra read-only fields returned by GET /sales/:id (invoice-detail popup). */
  id?:           string
  expiry_date?:  string
  mrp?:          number | string
  unit?:         string
  product_code?: string
  manufacturer?: string
  generic_name?: string
}

/** One Sales Return made against an invoice (incl. the automatic cancellation return) — GET /sales/:id → returns[]. */
export interface SaleReturnSummary {
  id: string; return_no: string; return_date?: string; return_type?: string; status?: string; is_cancellation?: boolean
  return_reason?: string | null; cancel_reason?: string | null; void_reason?: string | null; voided_at?: string | null
  goods_amount?: number | string; discount_amount?: number | string; cc_amount?: number | string; tax_amount?: number | string
  round_off?: number | string; net_credit?: number | string; applied_to_invoice?: number | string; customer_credit?: number | string
  refund_amount?: number | string; settlement?: string; narration?: string | null; created_at?: string
  items?: { product_name: string; batch_no?: string | null; expiry?: string | null; qty: number | string; bonus?: number | string; rate: number | string
    discount_pct?: number | string; cc_pct?: number | string; cc_amount?: number | string; net_amount?: number | string }[]
}

export interface Sale {
  id:           string
  /** Set when the invoice was cancelled through the automatic Sales Return (migration 063). */
  cancel_return?: { id: string; return_no: string; return_date?: string; net_credit?: number } | null
  cancel_reason?: string | null
  invoice_no:   string
  date_ad:      string
  date_bs?:     string
  party_id?:    string
  party_name?:  string
  payment_mode: PaymentMode
  subtotal:     number
  discount_pct: number
  discount_amt: number
  cc_amount?:   number
  net_total:    number
  /** Difference applied to reach a whole-number Grand Total (nearest rupee).
   *  0 (or absent, for invoices posted before this field existed) means no
   *  rounding was applied. */
  round_off?:   number
  paid_amount:  number
  due_amount:   number
  /** Customer's balance immediately before / after this invoice (customer invoices only) — from the server, see saleBalanceService. */
  previous_balance?: number
  current_balance?:  number
  notes?:       string
  status:       InvoiceStatus
  items?:       SaleItem[]
  created_at:   string
  /** Only ever set on a sale that was created via the offline sync engine
   *  replaying a queued transaction — see erp-unified-backend migration
   *  024 and src/offline/. Absent on every normal (online) sale. */
  client_txn_id?: string
  /** true only on the specific response that replayed an already-synced
   *  offline sale (see routes/sales.js POST / idempotency check) rather
   *  than creating a new one — lets the sync engine log/display this
   *  distinctly from a fresh success without treating it as an error. */
  replayed?:      boolean
  // ── extra read-only fields returned by GET /sales/:id (all optional; older responses simply lack them) ──
  party_phone?: string | null; party_address?: string | null; party_pan?: string | null; party_code?: string | null; party_email?: string | null
  party_credit_limit?: number | string | null; party_credit_days?: number | null
  created_by_name?: string | null; cancelled_by_name?: string | null; cancelled_at?: string | null
  voucher_id?: string | null; voucher_no?: string | null; reference_no?: string | null
  discount_amount?: number | string; vat_amount?: number | string; updated_at?: string; device_id?: string | null
  balance_source?: string
  returns?: SaleReturnSummary[]
}

// ─── Purchases ────────────────────────────────────────────────────────────────
export interface PurchaseItem {
  product_id:   string
  product_name: string
  batch_no?:    string
  expiry?:      string
  qty:          number
  bonus?:       number
  rate:         number
  vat_pct?:     number
  /** Per-line discount % — same field/meaning as SaleItem.discount_pct
   *  (migration 043). Absent/0 on bills saved before the Purchase page
   *  gained discounts. */
  discount_pct?: number
  cc_pct?:      number
  cc_amount?:   number
  amount:       number
}

export interface Purchase {
  id:            string
  bill_no:       string
  supplier_bill_no?: string | null
  date_ad:       string
  party_id?:     string
  party_name?:   string
  payment_mode:  PaymentMode
  /** Sum of already-discounted line amounts (same meaning as Sale.subtotal). */
  subtotal?:     number
  cc_amount?:    number
  net_total:     number
  /** Difference applied to reach a whole-number Grand Total (nearest rupee).
   *  0 (or absent, for bills posted before this field existed) means no
   *  rounding was applied. */
  round_off?:    number
  paid_amount:   number
  due_amount:    number
  status:        'active' | 'cancelled'
  items?:        PurchaseItem[]
  created_at:    string
  /** 'scanned' when this purchase was created via Scan Purchase Bill
   *  (migration 039); absent/'manual' otherwise. Drives the "View
   *  Original Scanned Bill" link in the purchase detail view. */
  source?:          'manual' | 'scanned'
  source_scan_id?:  string | null
}

// ─── Accounting ───────────────────────────────────────────────────────────────
export type AccountType = 'asset' | 'liability' | 'income' | 'expense' | 'equity'
export type VoucherType = 'SALES' | 'PURCHASE' | 'RECEIPT' | 'PAYMENT' | 'JOURNAL' | 'CONTRA' | 'DEBIT_NOTE' | 'CREDIT_NOTE' | 'OPENING'
export type VoucherStatus = 'draft' | 'posted' | 'cancelled' | 'reversed'

export interface Account {
  id:           string
  code:         string
  name:         string
  type:         AccountType
  sub_type?:    string
  is_group:     boolean
  parent_id?:   string
  /** Closing balance magnitude (always >= 0); the side is in `balance_side`. Present when requested with include_balance. */
  balance:      number
  balance_side?: 'Dr' | 'Cr' | null
  /** Signed Dr − Cr. */
  net_balance?: number
  total_debit?: number
  total_credit?: number
  closing_debit?: number
  closing_credit?: number
  is_active:    boolean
}

export interface VoucherLine {
  account_id:   string
  account_name?: string
  description?: string
  debit:        number
  credit:       number
  party_id?:    string
}

export interface Voucher {
  id:           string
  voucher_no:   string
  voucher_type: VoucherType
  voucher_date: string
  party_id?:    string
  party_name?:  string
  narration?:   string
  total_amount: number
  status:       VoucherStatus
  lines?:       VoucherLine[]
  created_at:   string
  /** True once this posted voucher has gone through the password-protected edit workflow. */
  is_edited?:   boolean
}

/** PostgreSQL NUMERIC columns arrive as strings ("1000.50") — convert with Number() before any arithmetic. */
export type DecimalValue = string | number

/** `voucher` in GET /accounting/vouchers/:id. */
export interface VoucherDetailHeader {
  id:           string
  voucher_no:   string
  voucher_type: VoucherType
  voucher_date: string
  /** The server stores capitals. */
  status:       Uppercase<VoucherStatus>
  party_id:     string | null
  party_name:   string | null
  narration:    string | null
  total_amount: DecimalValue
  is_edited:    boolean
}

/** One of `lines` in GET /accounting/vouchers/:id. */
export interface VoucherDetailLine {
  id:           string
  line_no:      number
  account_id:   string
  account_name: string | null
  account_code: string | null
  description:  string | null
  debit:        DecimalValue
  credit:       DecimalValue
}

/** GET /accounting/vouchers/:id (backend VoucherService.get). Only the fields the app relies on are listed. */
export interface VoucherDetailResponse {
  voucher:       VoucherDetailHeader
  lines:         VoucherDetailLine[]
  /** null until the voucher is posted. */
  journal_entry: Record<string, unknown> | null
  journal_lines: Array<Record<string, unknown>>
  accounting:    VoucherAccountingRef
}

/** Current accounting reference of a voucher (see backend services/currentEntry.js). */
export interface VoucherAccountingRef {
  /** Internal anchor that owns the CURRENT journal entry (the voucher's own id if never edited). */
  active_entry_voucher_id: string
  is_corrected:            boolean
  correction_count:        number
  journal_entry_id:        string | null
}

/**
 * Shape returned by GET /accounting/vouchers/:id AND by every edit endpoint
 * (PUT /accounting/{vouchers,receipts,payments}/:id/edit): the updated voucher,
 * its current lines, and the CURRENT journal entry — never the superseded original.
 */
export interface VoucherEditResult {
  voucher:       Voucher
  lines:         VoucherLine[]
  journal_entry: Record<string, any> | null
  journal_lines: Array<Record<string, any>>
  accounting:    VoucherAccountingRef
  correction_voucher_id?: string
  previous_party_id?:     string | null
}

export interface TrialBalanceRow {
  account_id:     string
  account_code:   string
  name:           string
  account_type:   AccountType
  opening_debit:  number
  opening_credit: number
  period_debit:   number
  period_credit:  number
  closing_debit:  number
  closing_credit: number
  /** Signed (Dr − Cr) companions. opening_balance + period_balance = closing_balance. */
  opening_balance?: number
  period_balance?:  number
  closing_balance?: number
}

// ─── Reports ──────────────────────────────────────────────────────────────────
export interface DashboardStats {
  today?:             { sales_total: number; sales_count: number; purchase_total: number }
  this_month?:        { revenue: number; purchases: number; profit: number }
  receivable:         number
  payable:            number
  stock_value:        number
  low_stock_items:    number
  expiry_alerts:      number
  total_customers:    number
  total_products:     number
  cash_balance?:      number
  bank_balance?:      number
  payment_modes?:     Array<{ name: string; total: number; count: number; percent: number }>
  /** Comparison figures behind the KPI trend badges (yesterday; last month up to the same day-of-month). */
  compare?:           { yesterday_sales: number; last_month_revenue: number }
}

export type DashboardRange = '7d' | '30d' | '12m'
/** GET /reports/dashboard-trend — sales vs purchases per day (7d, 30d) or calendar month (12m). */
export interface DashboardTrend {
  range:       DashboardRange
  granularity: 'day' | 'month'
  date_from:   string
  date_to:     string
  /** key: 'YYYY-MM-DD' (day) or 'YYYY-MM' (month) */
  buckets:     Array<{ key: string; sales: number; purchases: number }>
  totals:      { sales: number; purchases: number }
  previous:    { sales: number; purchases: number }
}

export interface LowStockItem {
  id: string; item_code?: string; name: string; unit?: string
  min_stock: number; current_stock: number
}

export interface PnLReport {
  income:     Array<{ name: string; balance: number }>
  expenses:   Array<{ name: string; balance: number }>
  gross_profit: number
  net_profit:   number
  total_income: number
  total_expense:number
}


// ─── Posting Engine ───────────────────────────────────────────────────────────
export interface AccountDefault {
  id:           string
  role:         string
  description?: string
  is_active:    boolean
  account_id:   string
  account_code: string
  account_name: string
  account_type: AccountType
  sub_type?:    string
  // Engine Setup auto-defaults
  is_default:            boolean          // true = still using the system-assigned default
  default_account_id?:   string | null    // the originally auto-assigned account, if any
  default_account_code?: string | null
  default_account_name?: string | null
}

export const ACCOUNT_DEFAULT_ROLES = [
  { value: 'accounts_receivable', label: 'Accounts Receivable',  hint: 'Debit side of credit sales'         },
  { value: 'accounts_payable',    label: 'Accounts Payable',     hint: 'Credit side of credit purchases'    },
  { value: 'sales_revenue',       label: 'Sales Revenue',        hint: 'Credit side of all sales'           },
  { value: 'purchase_expense',    label: 'Purchase / Inventory', hint: 'Debit side of purchases (expense)'  },
  { value: 'inventory',           label: 'Inventory Asset',      hint: 'Debit side of purchase (asset COA)' },
  { value: 'cogs',                label: 'Cost of Goods Sold',   hint: 'Debit on sale when using COGS'      },
  { value: 'cash',                label: 'Cash in Hand',         hint: 'Used for cash sales / payments'     },
  { value: 'bank',                label: 'Bank Account',         hint: 'Used for bank / UPI / card payments'},
  { value: 'tax_payable',         label: 'Tax Payable (VAT)',    hint: 'Credit side of output VAT'          },
  { value: 'tax_input',           label: 'Input Tax Credit',     hint: 'Debit side of input VAT'            },
  { value: 'discount_given',      label: 'Discount Expense',     hint: 'Discount given on sales'            },
  { value: 'discount_received',   label: 'Discount Income',      hint: 'Discount received on purchases'     },
] as const

export type AccountDefaultRole = typeof ACCOUNT_DEFAULT_ROLES[number]['value']

export interface VoucherPosting {
  id:               string
  source_type:      string
  source_ref:       string | null
  posted_at:        string | null
  sale_id?:         string
  purchase_id?:     string
  receive_id?:      string
  voucher_id:       string
  voucher_no:       string
  voucher_status:   VoucherStatus
  total_amount:     number
  journal_entry_id: string | null
  total_debit:      number | null
}

export interface PostingStatus {
  posted:           boolean
  source_type:      string
  source_id:        string
  voucher_no?:      string
  voucher_status?:  VoucherStatus
  journal_entry_id?: string
  total_debit?:     number
  entry_hash?:      string
}
// ─── Settings ─────────────────────────────────────────────────────────────────
export interface InvoiceTemplate {
  id:           string
  name:         string
  is_default:   boolean
  config:       Record<string, unknown>
}

export interface FiscalYear {
  id:               string
  name:             string
  start_date:       string   // alias of start_date_ad
  end_date:         string   // alias of end_date_ad
  start_date_ad:    string
  end_date_ad:      string
  start_date_bs?:   string | null
  end_date_bs?:     string | null
  is_active:        boolean
  is_current:       boolean
  is_locked:        boolean
  period_count?:    number
  locked_period_count?: number
  /** OPEN | CLOSED — mirrors is_locked (generated in the database, cannot drift). */
  status?:          'OPEN' | 'CLOSED'
  /** The year new forms start on. Does NOT decide which years accept postings. */
  is_default?:      boolean
  created_date?:    string | null
  closed_date?:     string | null
  closed_by?:       string | null
  /** Closed WITH year-end entries and carried-forward balances (vs. a plain lock). */
  year_end_closed?: boolean
  closing_net_profit?: number | null
}

/** Accounting period — always belongs to a fiscal year (Settings → Fiscal Years is authoritative). */
export interface AccountingPeriod {
  id:                     string
  name:                   string
  start_date:             string
  end_date:               string
  is_locked:              boolean
  fiscal_year_id:         string | null
  fiscal_year_name:       string | null
  fiscal_year_start_ad:   string | null
  fiscal_year_end_ad:     string | null
  fiscal_year_start_bs?:  string | null
  fiscal_year_end_bs?:    string | null
  fiscal_year_is_locked:  boolean
  fiscal_year_is_active:  boolean
  fiscal_year_is_current: boolean
  is_effectively_locked:  boolean
  lock_source:            'period' | 'fiscal_year' | 'both' | null
  needs_review:           boolean
}

export interface AuditLog {
  id:          string
  user_name:   string
  action:      string
  entity:      string
  entity_id:   string
  old_value?:  string
  new_value?:  string
  ip_address?: string
  created_at:  string
}

// ─── Credit-Risk & Bad-Debt Scoring ─────────────────────────────────────────────
export type RiskCategory = 'low' | 'medium' | 'high' | 'insufficient_data'
export type PaymentTrend = 'improving' | 'stable' | 'worsening'

export interface CreditRiskFactorBreakdown {
  factor: string
  weight_pct: number
  score: number | null
  note?: string
}

export interface CreditRiskFactors {
  explanation: string[]
  breakdown: CreditRiskFactorBreakdown[]
  raw?: Record<string, number | null>
}

export interface CustomerCreditProfile {
  id?: string
  customer_id: string
  customer_name?: string
  customer_code?: string
  current_risk_score: number | null
  risk_category: RiskCategory
  bad_debt_probability: number | null
  expected_credit_loss: number | null
  payment_trend: PaymentTrend
  outstanding_amount: number
  overdue_amount: number
  credit_utilization: number | null
  recommended_credit_limit: number | null
  recommended_payment_terms_days: number | null
  recommended_action: string
  factors: CreditRiskFactors
  last_calculated_at?: string
}

export interface CreditRiskDashboard {
  summary: {
    total_customers: number
    low_risk_customers: number
    medium_risk_customers: number
    high_risk_customers: number
    insufficient_data_customers: number
    total_outstanding: number
    at_risk_outstanding: number
    estimated_credit_loss: number
  }
  risk_distribution: Record<RiskCategory, number>
  payment_risk_trend: Record<PaymentTrend, number>
  high_risk_customers: CreditRiskCustomerSummary[]
  highest_potential_loss: CreditRiskCustomerSummary[]
}

export interface CreditRiskCustomerSummary {
  customer_id: string
  customer_name: string
  customer_code: string
  risk_score: number | null
  risk_category: RiskCategory
  outstanding_amount: number
  overdue_amount: number
  bad_debt_probability: number | null
  expected_credit_loss: number | null
  payment_trend: PaymentTrend
  recommended_action: string
}

export interface CreditRiskHistoryEntry {
  id: string
  risk_score: number | null
  risk_category: RiskCategory
  bad_debt_probability: number | null
  expected_credit_loss: number | null
  payment_trend: PaymentTrend
  trigger: string
  calculated_at: string
}

export interface CreditRiskSettings {
  scoringPeriodDays: number
  weights: {
    onTimePaymentRate: number
    paymentDelay: number
    overdueExposure: number
    creditUtilization: number
    latePaymentFrequency: number
    defaultHistory: number
  }
  thresholds: { lowRiskMin: number; mediumRiskMin: number }
  delayScorePenaltyPerDay: number
  onTimeGraceDays: number
  badDebt: { probabilityMultiplier: number; perIncidentBump: number }
  trendRecentWindowDays: number
  trendChangeThresholdDays: number
  recommendations: {
    mediumRiskLimitPct: number
    highRiskLowLimit: number
    mediumRiskTermsDays: number
    highRiskTermsDays: number
  }
  automaticActions: 'recommendation_only' | 'require_approval' | 'block_high_risk'
  alerts: {
    highRiskEnabled: boolean
    scoreDropThreshold: number
    scoreDropWindowDays: number
    badDebtProbabilityThreshold: number
    criticalOverdueAmount: number
  }
}

export interface CreditRiskCheckResult {
  customer_id: string
  customer_name: string
  risk_score: number | null
  risk_category: RiskCategory
  credit_limit: number
  outstanding: number
  available_credit: number | null
  invoice_amount: number
  exceeds_available_credit: boolean
  exceeds_recommended_exposure: boolean
  recommended_action: string
  blocked: boolean
  requires_approval: boolean
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected'

export interface Approval {
  id: string
  type: string
  status: ApprovalStatus
  customer_id?: string | null
  customer_name?: string | null
  related_sale_id?: string | null
  reason?: string | null
  payload: Record<string, any>
  requested_by?: string | null
  requested_by_name?: string | null
  decided_by?: string | null
  decision_reason?: string | null
  decided_at?: string | null
  created_at: string
}

// ─── Top Selling Items ───────────────────────────────────────────────────────────
export interface TopSellingItem {
  rank:                    number
  product_id:              string
  item_code:               string
  name:                    string
  category?:               string | null
  unit?:                   string | null
  qty_sold:                number          // net of returns
  gross_qty:               number
  returned_qty:            number
  current_stock:           number
  available_stock:         number
  incoming_stock:          number | null   // open purchase orders (null = product excluded from Smart Purchase Suggestions)
  avg_daily_sales:         number
  last_sold_date:          string | null
  preferred_supplier_id:   string | null
  preferred_supplier_name: string | null
  suggested_qty:           number | null   // Smart Purchase Suggestions figure; null = no calculation exists
  reorder_point:           number | null
  order_rate:              number | null   // purchase cost; null unless the user may see cost
}
export interface TopSellingMeta {
  dateFrom: string; dateTo: string; days: number; mode: 'preset' | 'custom'; period: number | null
  clamped_to_fiscal_year: boolean
  fiscal_year: { id: string; name: string; from: string; to: string } | null
}
export interface OrderCheckIssue { level: 'error' | 'warning'; code: string; message: string; excess?: number }
export interface OrderCheckItem {
  product_id: string; name: string | null; qty: number | null
  available_stock: number; incoming_stock: number | null; suggested_qty: number | null; max_without_warning: number | null
  level: 'ok' | 'warning' | 'error'; issues: OrderCheckIssue[]
}
export interface OrderCheckResult {
  items: OrderCheckItem[]; summary: { lines: number; errors: number; warnings: number }
  can_proceed: boolean; requires_acknowledgement: boolean
}
