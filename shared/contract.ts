// JSON wire contract. Times are Unix milliseconds. Fiber quantities use 0x hex in
// proofs. assetAmount is a decimal integer string in shannons or UDT base units.
export type Country = string;
export type Asset = "CKB" | "cWBTC";
export type FiberMode = "fiber_live" | "fiber_sim";
export type ProviderMode = "vtpass_sandbox" | "provider_sim";
export type FaultMode = "none" | "provider_reject" | "ambiguous_timeout";
export type InvoiceStatus = "Open" | "Received" | "Paid" | "Cancelled" | "Expired";
export type PaymentStatus = "Created" | "Inflight" | "Success" | "Failed";
export type OrderState = "CREATING" | "OPEN" | "PAYING" | "FULFILLING" | "RECONCILING"
  | "SETTLING" | "CANCELLING" | "SETTLED" | "CANCELLED" | "EXPIRED";
// CANCELLING includes waiting for channel removal after an invoice says Cancelled.
// Without a hosted payment, CANCELLED confirms only the merchant's hop.
export type Hex = `0x${string}`;
export type ByNode<T> = { payer: T; merchant: T; router?: T };
export interface PendingTlc {
  id: Hex;
  payment_hash: Hex;
  amount: Hex;
  expiry: Hex;
  status: { Inbound: string } | { Outbound: string };
}
export interface Channel {
  channel_id: Hex;
  local_balance: Hex;
  remote_balance: Hex;
  offered_tlc_balance: Hex;
  received_tlc_balance: Hex;
  pending_tlcs: PendingTlc[];
  [key: string]: unknown;
}
export interface FiberInvoice {
  invoice_address: string;
  invoice: {
    currency: "Fibt" | "Fibb" | "Fibd";
    amount: Hex;
    data: { payment_hash: Hex; timestamp: Hex; attrs: unknown[] };
  };
  status: InvoiceStatus;
}
export interface FiberPayment {
  payment_hash: Hex;
  status: PaymentStatus;
  created_at?: Hex;
  last_updated_at?: Hex;
  fee?: Hex;
  failed_error?: string | null;
}
export interface FiberProof {
  get_invoice: FiberInvoice | null;
  get_payment: FiberPayment | null; // No hosted payment for an external payer
  list_channels: ByNode<Channel[]>;
}
export interface WalletResponse {
  asset: Asset;
  channels: ByNode<Channel[]>;
}
export interface HealthResponse extends WalletResponse {
  fiberMode: FiberMode;
  providerMode: ProviderMode;
  nodes: ByNode<{ version: string; pubkey: string }>;
}
export interface CountryInfo { code: Country; name: string; prefix: string; currency: string }
export interface CountriesResponse { countries: CountryInfo[] }
export interface Choice { id: string; name: string }
export interface ProductSummary extends Choice { serviceID: string; image?: string }
export interface Field {
  key: string;
  label: string;
  type: "text" | "number" | "select" | "date" | "email";
  required: boolean;
  options?: Choice[];
  optionsKey?: string; // GET /api/options
  dependsOn?: string; // pass this field's value as parent
}
export interface Variation {
  code: string;
  name: string;
  amount: number | null; // fixed NGN or null for user input
  assetAmount?: string;
  rate?: number; // NGN per unit of input currency for a flexible foreign amount
  min?: number;
  max?: number;
}
export interface Product extends ProductSummary {
  accountLabel: string;
  verify: boolean;
  min?: number;
  max?: number;
  amountCurrency: string;
  pricingNote?: string;
  variations: Variation[]; // empty = enter amount
  fields: Field[];
}
export interface CatalogQuery { country?: Country; category?: string; productId?: string }
export interface CatalogResponse {
  country: Country;
  asset: Asset;
  providerMode: ProviderMode;
  unitsPerNaira: number;
  categories: Choice[];
  products: ProductSummary[];
  product?: Product;
}
export interface OptionsQuery { key: string; parent?: string }
export interface OptionsResponse { options: Choice[] }
export interface VerifyRequest {
  country: Country;
  category: string;
  productId: string;
  billersCode: string;
  variationCode?: string;
  extras?: Record<string, string>;
}
export interface VerifyResponse {
  customerName: string;
  accounts?: Choice[]; // Smile account IDs, submit one as extras.accountId
  address?: string;
  currentBouquet?: string;
  renewalAmount?: number;
  dueDate?: string;
  minAmount?: number;
  canVend?: boolean;
}
export interface CreateOrderRequest extends VerifyRequest {
  phone: string;
  amount?: number; // user input only, in product.amountCurrency
}
// Hosted payments are CKB only. Omit the body or send only the optional faultMode.
export interface PayDemoRequest { faultMode?: FaultMode }
export interface ExpiryClocks {
  invoice_expiry_at: number;
  final_expiry_delta_ms: number;
  tlc_expiry_at: number | null;
}
export interface Order extends CreateOrderRequest, ExpiryClocks {
  id: string;
  createdAt: number;
  state: OrderState;
  serviceID: string;
  productName: string;
  label: string;
  inputAmount: number; // per item, in product.amountCurrency
  amount: number; // total quoted NGN
  currency: "NGN";
  asset: Asset;
  assetAmount: string;
  payment_hash: Hex;
  invoice_address: string | null;
  customIdentifier: string | null; // assigned at dispatch
  providerDeadline: number | null;
  review?: "PENDING" | "DELIVERED_LATE" | "REFUNDED";
}
export interface Transaction {
  transactionId: string;
  customIdentifier: string;
  status: "PROCESSING" | "SUCCESSFUL" | "REFUNDED";
  code?: string;
  // Receipt fields below appear only after the order reaches SETTLED.
  token?: string;
  pins?: string[];
  serials?: string[]; // index matches pins
  units?: string;
  certificateUrl?: string;
}
export interface OrderEvent { at: number; state: OrderState; message: string }
export interface CreateOrderResponse extends ExpiryClocks { order: Order; invoice_address: string }
export interface OrderCheck {
  merchant_pubkey: string;
  invoice_address: string | null;
  preimage: Hex | null; // Only SETTLED and Paid.
  hold: { channel_id: Hex; via: "payer" | "bracer" | "other"; amount: Hex; expiry: Hex; status: string } | null;
  route: { from: "demo" | "visitor" | "outside"; hops: string[]; fee: Hex | null } | null;
  funding: { label: string; tx_hash: Hex; url: string }[];
}
export interface OrderDetail {
  order: Order;
  events: OrderEvent[];
  transaction: Transaction | null;
  proof: FiberProof;
  check: OrderCheck;
}
export interface ApiError { error: string }
export interface Api {
  "GET /api/health": { response: HealthResponse };
  "GET /api/countries": { response: CountriesResponse };
  "GET /api/options": { query: OptionsQuery; response: OptionsResponse };
  "POST /api/verify": { body: VerifyRequest; response: VerifyResponse };
  "GET /api/catalog": { query: CatalogQuery; response: CatalogResponse };
  "GET /api/wallet": { response: WalletResponse };
  "POST /api/orders": { body: CreateOrderRequest; response: CreateOrderResponse };
  "POST /api/orders/:id/pay-demo": { body?: PayDemoRequest; response: OrderDetail };
  "GET /api/orders/:id": { response: OrderDetail };
  "POST /api/orders/:id/reconcile": { response: OrderDetail };
}
