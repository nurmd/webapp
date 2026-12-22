import type { UnitOfMeasurement, ItemPriceMode } from './item.ts';

export type InvoiceType =
  | 'B2B'           // Registered business to registered business
  | 'B2CS'          // B2C Small (Inter-state <= 2.5 Lakhs or Intra-state any amount)
  | 'B2CL'          // B2C Large (Inter-state invoice > 2.5 Lakhs to unregistered)
  | 'EXPORT'        // Export with or without IGST payment
  | 'SEZ'           // Special Economic Zone supply
  | 'ESTIMATE'      // Non-tax quotation / estimate
  | 'SALES_ORDER'   // Sales Order
  | 'DELIVERY_CHALLAN'
  | 'CREDIT_NOTE'   // Credit note issued to customer (GSTR-1 Table 9B CDNR/CDNUR)
  | 'DEBIT_NOTE';   // Debit note issued to customer (GSTR-1 Table 9B CDNR/CDNUR)

export type PaymentMode = 'CASH' | 'UPI' | 'CARD' | 'NET_BANKING' | 'CHEQUE' | 'CREDIT' | 'SPLIT' | 'BANK' | 'CREDIT_NOTE';
export type PaymentStatus = 'PAID' | 'PARTIAL' | 'UNPAID';

export interface PaymentSplit {
  id: string;
  mode: PaymentMode;
  amount: number;
  accountId?: string;
  accountName?: string;
  reference?: string;
  referenceNo?: string;

  // --- Integer paise twins (Phase 3.2, derived from rupee fields; rupee remains authoritative) ---
  amountPaise?: number;
}

export interface InvoiceItemEntry {
  id?: string;                        // Optional line-item identifier
  itemId: string;
  name: string;
  description?: string;
  hsnSacCode: string;
  hsnCode?: string;                   // Optional alias for hsnSacCode (GSTR Table 12 compatibility)
  unit: UnitOfMeasurement;
  subUnit?: string;
  subUnitQuantity?: number;
  priceTier?: 'RETAIL' | 'SEMI_WHOLESALE' | 'WHOLESALE';
  quantity: number;
  unitPrice: number;
  unitPriceInclusive?: number;
  priceMode?: ItemPriceMode;
  pricePerUnit?: number;              // Optional alias for unitPrice
  rate?: number;                      // Optional alias for unitPrice
  mrp?: number;
  discountPercent?: number;
  discountAmount?: number;
  taxableAmount: number;
  gstRate: number;
  cgstAmount: number;
  sgstAmount: number;
  utgstAmount?: number;
  igstAmount: number;
  cessRate?: number;                  // Optional Cess rate percentage
  cessAmount: number;
  totalAmount: number;
  total?: number;                     // Optional alias for totalAmount

  // --- Immutable cost & profit snapshots (Phase 1A; positive document magnitudes) ---
  purchasePrice?: number;             // Primary-unit catalog purchase cost snapshot (e.g. 648/BAG)
  purchasePriceUnit?: string;         // Primary unit snapshot matching purchasePrice (e.g. BAG)
  unitCost?: number;                  // Cost per billed line unit (e.g. 16.20/KGS)
  lineCogs?: number;                  // Total line COGS (rounded to 2 decimals)
  lineProfit?: number;                // Line taxableAmount - lineCogs (rounded to 2 decimals)

  // --- Integer paise twins (Phase 3.2, derived from rupee fields; rupee remains authoritative) ---
  unitPricePaise?: number;
  discountAmountPaise?: number;
  taxableAmountPaise?: number;
  cgstAmountPaise?: number;
  sgstAmountPaise?: number;
  utgstAmountPaise?: number;
  igstAmountPaise?: number;
  cessAmountPaise?: number;
  totalAmountPaise?: number;
}

export interface Invoice {
  id: string;
  invoiceNumber: string;
  invoiceType: InvoiceType;
  date: string;
  dueDate?: string;
  partyId?: string;
  partyName: string;
  partyPhone?: string;
  partyGstin?: string;
  partyAddress: string;
  partyStateCode: string;
  placeOfSupplyStateCode: string;
  isIntraState: boolean;
  isGstInvoice?: boolean;
  financialYear?: string;                      // Indian Financial Year format: YYYY-YY (e.g. 2026-27)
  partyPincode?: string;                       // Recipient postal PIN code for e-Invoice / e-Way Bill
  shippingAddress?: string;                    // Consignee delivery address for Bill-to Ship-to
  shippingPincode?: string;                    // Consignee destination postal PIN code for e-Way Bill
  supplyType?: string;                         // Supply classification: regular, SEZ, export, deemed export

  items: InvoiceItemEntry[];

  totalGrossAmount: number;
  totalDiscount: number;
  totalTaxableAmount: number;
  totalCgst: number;
  totalSgst: number;
  totalUtgst?: number;
  isUtgst?: boolean;
  totalIgst: number;
  totalCess: number;
  totalTax: number;
  roundOff: number;
  shippingAmount?: number;
  grandTotal: number;
  amountInWords: string;

  // --- Immutable cost & profit snapshots (Phase 1A; positive document magnitudes) ---
  totalCogs?: number;
  grossProfit?: number;
  profitMarginPct?: number;
  profitSnapshotVersion?: number;

  paymentMode: PaymentMode;
  paymentStatus: PaymentStatus;
  paidAmount: number;
  balanceAmount: number;
  paymentSplits?: PaymentSplit[];

  // --- Bank/Cash account attribution (used by cash/bank calculators) ---
  cashAccountId?: string;
  cashAccountName?: string;
  bankAccountId?: string;
  bankAccountName?: string;

  // --- Integer paise twins & schema marker (Phase 3.2, derived from rupee fields; rupee remains authoritative) ---
  paiseSchema?: number;
  __paiseSchema?: number;
  balanceAmountPaise?: number;
  paidAmountPaise?: number;
  grandTotalPaise?: number;
  totalGrossAmountPaise?: number;
  totalDiscountPaise?: number;
  totalTaxableAmountPaise?: number;
  totalCgstPaise?: number;
  totalSgstPaise?: number;
  totalUtgstPaise?: number;
  totalIgstPaise?: number;
  totalCessPaise?: number;
  totalTaxPaise?: number;
  roundOffPaise?: number;
  shippingAmountPaise?: number;

  notes?: string;
  terms?: string;
  createdAt: string;
  updatedAt: string;

  // --- Extended GSTR Compliance & Filing Fields ---
  exportType?: 'WPAY' | 'WOPAY';              // Export with payment ('WPAY') or without payment ('WOPAY') of tax (Table 6A)
  shippingBillNumber?: string;                 // Shipping bill / Bill of export number (Table 6A)
  shippingBillDate?: string;                   // Shipping bill date (YYYY-MM-DD or DD-MM-YYYY) (Table 6A)
  originalInvoiceId?: string;                  // Referenced invoice ID for Credit/Debit notes
  originalInvoiceNumber?: string;              // Referenced invoice number for Credit/Debit notes (Table 9B)
  originalInvoiceDate?: string;                // Referenced invoice date for Credit/Debit notes (Table 9B)
  noteType?: 'C' | 'D';                        // 'C' = Credit Note, 'D' = Debit Note (Table 9B)
  returnReason?: string;                       // Reason for Credit/Debit Note (e.g. Goods Damaged, Billing Error)
  orderStatus?: 'PENDING' | 'FULFILLED' | 'CANCELLED'; // Status for Sales Orders
  challanStatus?: 'DRAFT' | 'DISPATCHED' | 'DELIVERED' | 'CANCELLED'; // Status for Delivery Challans
  challanType?: 'SUPPLY_ON_APPROVAL' | 'JOB_WORK' | 'FOR_REMOVAL' | 'OTHERS'; // Reason for transport per Rule 55
  consigneeName?: string;                      // Consignee name for Bill-to Ship-to / Delivery Challan
  isRcm?: boolean;                             // Reverse Charge Mechanism flag (Table 4 / Table 3.1(d))
  isCancelled?: boolean;                       // Document cancelled status flag (Table 13 doc_issue)

  // --- E-Way Bill & Transport Fields (Rule 138) ---
  ewayBillNumber?: string;                     // Generated 12-digit E-Way Bill Number from GST Portal
  ewayBillDate?: string;                       // E-Way Bill generation timestamp
  transporterId?: string;                      // 15-digit GSTIN / TRANSIN of Transporter
  transporterName?: string;                    // Name of Transport Company / Agency
  transportMode?: '1' | '2' | '3' | '4';       // 1=Road, 2=Rail, 3=Air, 4=Ship
  transportDistance?: number;                  // Approximate transit distance in KM
  transDocNo?: string;                         // Goods Receipt (GR) / Railway Receipt (RR) / Airway Bill No
  transDocDate?: string;                       // Transport Document Date
  vehicleNumber?: string;                      // Vehicle registration number (e.g. MH12AB1234)
  vehicleType?: 'R' | 'O';                     // R=Regular, O=Over Dimensional Cargo

  // --- Document Conversion & Flow Tracking ---
  convertedFromDocType?: 'ESTIMATE' | 'QUOTATION' | 'DELIVERY_CHALLAN' | 'SALES_ORDER' | 'PURCHASE_ORDER';
  convertedFromDocId?: string;
  convertedFromDocNumber?: string;
  isConverted?: boolean;                       // True if this estimate/challan has been converted to an invoice
  convertedToInvoiceId?: string;               // ID of the resulting Tax Invoice
  convertedToInvoiceNumber?: string;           // Number of the resulting Tax Invoice (e.g. INV-001)
}
