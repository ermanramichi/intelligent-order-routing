// API shapes (mirror backend/src/main/java/com/ior/routing/Api.java) and the pipeline phases.

export interface Line { sku: string; qty: number; }
export interface Store {
  id: string; name: string; type: 'WAREHOUSE' | 'STORE'; lat: number; lng: number;
  open: boolean; courierAvailable: boolean; load: number; baseCost: number; costPerKm: number;
}
/** available = sellable − reserved: the only units routing may use. */
export interface StockLevel { sellable: number; damaged: number; display: number; reserved: number; available: number; total: number; }
export type Stock = Record<string, Record<string, StockLevel>>;
/** Where one location's units come from: they are reserved there. */
export interface Pick { storeId: string; storeName: string; items: Line[]; }
/**
 * One courier trip. TRANSFER: a pick location to the hub. DELIVERY: the hub to the customer (toId null), the whole order.
 * path: the driving route as [lat, lng] points, start first.
 */
export interface Shipment {
  kind: 'TRANSFER' | 'DELIVERY'; fromId: string; fromName: string; toId: string | null; toName: string;
  items: Line[]; distanceKm: number; minutes: number; cost: number; path: [number, number][];
}
/** Items from several locations are gathered at the hub first; minutes = slowest transfer + handling + delivery. */
export interface Plan {
  picks: Pick[]; shipments: Shipment[]; hubId: string; minutes: number; cost: number; storeLoad: number; score: number;
}
/** travelSource: 'graphhopper' (road routes on OpenStreetMap) or 'estimate'. */
export interface RouteResult { best: Plan; alternatives: Plan[]; plansConsidered: number; travelSource: string; }
export type Status = 'RESERVED' | 'PREPARING' | 'DISPATCHED' | 'DELIVERED' | 'CANCELLED' | 'UNFULFILLABLE';
export type PaymentMethod = 'CARD' | 'CASH_ON_DELIVERY';
export type PaymentStatus = 'PAID' | 'REFUNDED' | 'DUE' | 'COLLECTED' | 'VOID';
export interface Notification { at: string; status: Status; message: string; }
/** total: what the customer pays (MKD). collectedBy: the location whose courier took the cash. */
export interface Order {
  id: string; request: { lat: number; lng: number; items: Line[] }; plan: Plan; status: Status;
  reroutes: number; travelSource: string; problem: string | null;
  paymentMethod: PaymentMethod; total: number; payment: PaymentStatus; collectedBy: string | null; notifications: Notification[];
}
export interface CourierBalance { courierId: string; courierName: string; deliveries: number; collected: number; settled: number; owed: number; }
export interface Settlement { courierId: string; courierName: string; amount: number; at: string; }
export interface PaymentReport {
  cardPaid: number; cardOrders: number; cardRefunded: number; codDue: number; codCollected: number; codOrders: number;
  codSettled: number; codOwed: number; couriers: CourierBalance[]; settlements: Settlement[];
}

/** One delivery on a courier run. km/minutes: from the previous stop; etaMinutes: from the start of the run. */
export interface Stop {
  seq: number; orderId: string; lat: number; lng: number; items: Line[]; paymentMethod: PaymentMethod; cashToCollect: number;
  km: number; minutes: number; etaMinutes: number; path: [number, number][];
}
/** A round trip: out, every stop, back. return*: the drive home; km/minutes include it. naive*: stops in the order placed. */
export interface CourierRun {
  courierId: string; courierName: string; lat: number; lng: number; stops: Stop[];
  returnKm: number; returnMinutes: number; returnPath: [number, number][]; backAtMinutes: number; km: number; minutes: number;
  naiveKm: number; naiveMinutes: number; cashToCollect: number; waiting: number; maxStops: number; stopMinutes: number; travelSource: string;
}

/** What the customer sees for each status. */
export const STATUS_LABELS: Record<Status, string> = {
  RESERVED: 'Confirmed', PREPARING: 'Preparing', DISPATCHED: 'Out for delivery', DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled', UNFULFILLABLE: 'Cannot deliver',
};
export const PAYMENT_LABELS: Record<PaymentMethod, string> = { CARD: 'Card', CASH_ON_DELIVERY: 'Cash on delivery' };
export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  PAID: 'Paid', REFUNDED: 'Refunded', DUE: 'Due on delivery', COLLECTED: 'Cash collected', VOID: 'Nothing due',
};
export type EventType = 'STORE_CLOSED' | 'COURIER_UNAVAILABLE' | 'STOCK_OUT';
export const EVENT_LABELS: Record<EventType, string> = {
  STORE_CLOSED: 'Store closed', COURIER_UNAVAILABLE: 'Courier unavailable', STOCK_OUT: 'Stock-out',
};
export interface Change { orderId: string; before: Plan; after: Plan | null; status: Status; problem: string | null; }
export interface RerouteResult { event: { type: EventType; storeId: string; sku?: string }; changes: Change[]; }
// ---- /route/explain ----
export interface StoreCheck {
  storeId: string; storeName: string; level: StockLevel | null; open: boolean; courierAvailable: boolean; ok: boolean; reason: string;
}
export interface LineCheck { sku: string; qty: number; stores: StoreCheck[]; }
export interface CustomerLeg { storeId: string; storeName: string; distanceKm: number; minutes: number; path: [number, number][]; }
export interface HubOption {
  hubId: string; hubName: string; transferMinutes: number; handlingMinutes: number; deliveryMinutes: number;
  minutes: number; cost: number; score: number;
}
export interface ScoredPlan { plan: Plan; hubOptions: HubOption[]; }
export interface Explanation {
  items: Line[]; lat: number; lng: number; weights: Weights; maxLocations: number; hubHandlingMinutes: number;
  filters: LineCheck[]; legs: CustomerLeg[]; plansConsidered: number; plans: ScoredPlan[]; travelSource: string; problem: string | null;
}

export interface Weights { timePerMin: number; costPerMkd: number; perExtraShipment: number; storeLoad: number; }

/** costPerMkd 0.016 ≈ 1 point per euro (61.5 MKD). */
export const DEFAULT_WEIGHTS: Weights = { timePerMin: 1, costPerMkd: 0.016, perExtraShipment: 15, storeLoad: 10 };

export type PhaseKey = 'received' | 'locate' | 'matrix' | 'plans' | 'score' | 'reserve' | 'doc' | 'notify' | 'track';

/** The routing pipeline from the whiteboard. simulated: shown in the UI, not built in the backend yet. */
export const PHASES: { key: PhaseKey; title: string; owner: 'core' | 'n8n'; simulated?: boolean }[] = [
  { key: 'received', title: 'Order received', owner: 'n8n' },
  { key: 'locate', title: 'Locate customer', owner: 'core' },
  { key: 'matrix', title: 'Stock matrix', owner: 'core' },
  { key: 'plans', title: 'Candidate plans', owner: 'core' },
  { key: 'score', title: 'Score plans', owner: 'core' },
  { key: 'reserve', title: 'Reserve stock', owner: 'core' },
  { key: 'doc', title: 'Delivery doc', owner: 'n8n', simulated: true },
  { key: 'notify', title: 'Notify', owner: 'n8n', simulated: true },
  { key: 'track', title: 'Track', owner: 'n8n', simulated: true },
];

export function canShip(store: Store): boolean {
  return store.open && store.courierAvailable;
}

/** How one location covers one order line: only available units (sellable, not reserved) count. */
export function cell(level: StockLevel | undefined, qty: number): { text: string; ok: boolean } {
  const available = level?.available ?? 0;
  const reserved = level?.reserved ?? 0;
  const blocked = (level?.damaged ?? 0) + (level?.display ?? 0);
  const notes = [reserved && `+${reserved} reserved`, blocked && `+${blocked} not sellable`].filter(Boolean);
  return { ok: available >= qty, text: notes.length ? `${available} (${notes.join(', ')})` : `${available}` };
}

/** Locations that are open and can fill at least one line in full. */
export function suppliers(stores: Store[], stock: Stock, items: Line[]): Set<string> {
  return new Set(stores
    .filter(s => canShip(s) && items.some(l => cell(stock[s.id]?.[l.sku], l.qty).ok))
    .map(s => s.id));
}

/** A cost in whole denars, e.g. "1,234 MKD". */
export function mkd(amount: number): string {
  return `${Math.round(amount).toLocaleString('en-US')} MKD`;
}

export function itemsText(items: Line[]): string {
  return items.map(l => `${l.qty}× ${l.sku}`).join(', ');
}

export function hubName(p: Plan): string {
  return p.picks.find(k => k.storeId === p.hubId)?.storeName ?? p.hubId;
}

/** "A" for one location; "A + B, gathered at B" when the order is picked in several places. */
export function planText(p: Plan): string {
  const names = p.picks.map(k => k.storeName).join(' + ');
  return p.picks.length > 1 ? `${names}, gathered at ${hubName(p)}` : names;
}

/** How a plan's score adds up: each part's points under the given weights. */
export function scoreParts(p: Plan, w: Weights): { time: number; cost: number; transfers: number; load: number; total: number } {
  const time = w.timePerMin * p.minutes;
  const cost = w.costPerMkd * p.cost;
  const transfers = w.perExtraShipment * (p.picks.length - 1);
  const load = w.storeLoad * p.storeLoad;
  return { time, cost, transfers, load, total: time + cost + transfers + load };
}

/** The point a fraction t (0..1) of the way along a path, measured by length. */
export function pointAlong(path: [number, number][], t: number): [number, number] {
  const seg = path.slice(1).map((p, i) => Math.hypot(p[0] - path[i][0], p[1] - path[i][1]));
  let left = Math.max(0, Math.min(1, t)) * seg.reduce((a, b) => a + b, 0);
  for (let i = 0; i < seg.length; i++) {
    if (left <= seg[i] && seg[i] > 0) {
      const f = left / seg[i];
      return [path[i][0] + (path[i + 1][0] - path[i][0]) * f, path[i][1] + (path[i + 1][1] - path[i][1]) * f];
    }
    left -= seg[i];
  }
  return path[path.length - 1];
}
