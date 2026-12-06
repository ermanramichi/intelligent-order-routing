import { afterNextRender, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import * as L from 'leaflet';
import { HlmAlertImports } from '@spartan-ng/helm/alert';
import { HlmBadgeImports } from '@spartan-ng/helm/badge';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { HlmSeparatorImports } from '@spartan-ng/helm/separator';
import { HlmSliderImports } from '@spartan-ng/helm/slider';
import { HlmTableImports } from '@spartan-ng/helm/table';
import {
  cell, canShip, DEFAULT_WEIGHTS, PAYMENT_LABELS, PaymentMethod, Status, STATUS_LABELS, hubName, mkd, EVENT_LABELS, EventType, itemsText, Line, Order, PHASES, PhaseKey, Plan,
  planText, pointAlong, RerouteResult, RouteResult, Shipment, Stock, Store, suppliers, Weights,
} from './demo';

const STEP_MS = 1100;
const READ_MS = 2200; // phases with a table stay longer so people can read them
const TRACK_MS = 4000; // the slowest parcel's trip on screen
const COLORS = { core: '#2563eb', transfer: '#d97706', candidate: '#16a34a', out: '#a1a1aa', ink: '#18181b', old: '#dc2626' };
const STALE = Symbol('stale run');
const BATCH_SIZE = 50;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const message = (e: unknown, fallback: string) => (e as HttpErrorResponse).error?.message ?? fallback;

/** What the customer asked for, as sent. */
interface Draft { lat: number; lng: number; items: Line[]; }

@Component({
  selector: 'app-demo-page',
  imports: [HlmAlertImports, HlmBadgeImports, HlmButtonImports, HlmCardImports, HlmSeparatorImports, HlmSliderImports, HlmTableImports],
  templateUrl: './demo-page.html',
  host: { class: 'block h-full' },
})
/** The live demo: one order through the whole pipeline, with disruptions and dispatch. */
export class DemoPage {
  private readonly http = inject(HttpClient);
  protected readonly phases = PHASES;
  protected readonly cell = cell;
  protected readonly canShip = canShip;
  protected readonly planText = planText;
  protected readonly mkd = mkd;
  protected readonly statusLabels = STATUS_LABELS;
  protected readonly paymentMethods = Object.entries(PAYMENT_LABELS) as [PaymentMethod, string][];
  protected readonly eventTypes = Object.entries(EVENT_LABELS) as [EventType, string][];
  protected readonly weightFields: { key: keyof Weights; label: string; unit: string; max: number; step: number }[] = [
    { key: 'timePerMin', label: 'Travel time', unit: 'per minute', max: 5, step: 0.1 },
    { key: 'costPerMkd', label: 'Shipping cost', unit: 'per MKD', max: 0.1, step: 0.001 },
    { key: 'perExtraShipment', label: 'Each transfer', unit: 'per extra pick location', max: 60, step: 1 },
    { key: 'storeLoad', label: 'Store load', unit: '× busy (0–1)', max: 60, step: 1 },
  ];

  protected readonly stores = signal<Store[]>([]);
  protected readonly stock = signal<Stock>({});
  protected readonly products = computed(() =>
    [...new Set(Object.values(this.stock()).flatMap(Object.keys))].sort());
  protected readonly qty = signal<Record<string, number>>({ 'TV-55': 1, 'HDMI-2M': 1 });
  protected readonly cart = computed<Line[]>(() =>
    Object.entries(this.qty()).filter(([, q]) => q > 0).map(([sku, qty]) => ({ sku, qty })));
  protected readonly prices = signal<Record<string, number>>({});
  protected readonly cartTotal = computed(() => this.cart().reduce((sum, l) => sum + (this.prices()[l.sku] ?? 0) * l.qty, 0));
  protected readonly payment = signal<PaymentMethod>('CARD');
  protected readonly customer = signal<{ lat: number; lng: number } | null>(null);
  protected readonly weights = signal<Weights>({ ...DEFAULT_WEIGHTS });

  // State of the run on screen.
  protected readonly draft = signal<Draft | null>(null);
  protected readonly result = signal<RouteResult | null>(null); // the preview from /route
  protected readonly placed = signal<Order | null>(null);       // the reserved order from /orders
  protected readonly plan = computed<Plan | null>(() => this.placed()?.plan ?? this.result()?.best ?? null);
  protected readonly error = signal<string | null>(null);
  protected readonly phase = signal(-1);
  protected readonly opened = signal<number | null>(null);
  protected readonly running = signal(false);
  protected readonly awaitingDispatch = signal(false);
  protected readonly waybill = signal('');
  protected readonly trackStatus = signal('');
  protected readonly loadError = signal<string | null>(null);
  protected readonly plans = computed<Plan[]>(() => {
    const r = this.result();
    return r ? [r.best, ...r.alternatives] : [];
  });

  // The disruption form.
  protected readonly eventType = signal<EventType>('STORE_CLOSED');
  protected readonly eventStore = signal('');
  protected readonly eventSku = signal('');
  protected readonly lastReroute = signal<RerouteResult | null>(null);

  /** The last batch of parallel random orders. reasons: why orders failed, most common first. */
  protected readonly batch = signal<{ placed: number; failed: number; ms: number; reasons: [string, number][] } | null>(null);
  protected readonly batchSize = BATCH_SIZE;
  protected readonly eventError = signal<string | null>(null);

  private map?: L.Map;
  private readonly storeMarkers = new Map<string, L.CircleMarker>();
  private customerMarker?: L.CircleMarker;
  private readonly routeLayer = L.layerGroup();
  private runId = 0;

  constructor() {
    afterNextRender(() => this.initMap());
    this.reload();
    inject(DestroyRef).onDestroy(() => {
      this.runId++; // stops a run that is still animating
      this.map?.remove();
    });
  }

  private reload() {
    const offline = () => this.loadError.set('Backend not reachable. Start it: cd backend && ./mvnw spring-boot:run');
    this.http.get<Store[]>('/api/stores').subscribe({
      next: s => { this.stores.set(s); this.drawStores(); this.loadError.set(null); },
      error: offline,
    });
    this.http.get<Stock>('/api/stock').subscribe({ next: s => this.stock.set(s), error: offline });
    this.http.get<Record<string, number>>('/api/prices').subscribe({ next: p => this.prices.set(p), error: offline });
  }

  // ---- order controls ----

  protected add(sku: string, delta: number) {
    this.qty.update(q => ({ ...q, [sku]: Math.max(0, (q[sku] ?? 0) + delta) }));
  }

  protected setWeight(key: keyof Weights, value: number[]) {
    this.weights.update(w => ({ ...w, [key]: value[0] }));
  }

  protected resetWeights() {
    this.weights.set({ ...DEFAULT_WEIGHTS });
  }

  protected randomOrder() {
    const d = this.randomDraft();
    this.qty.set(Object.fromEntries(d.items.map(l => [l.sku, l.qty])));
    this.setCustomer(d.lat, d.lng);
    void this.run();
  }

  /** 1–3 random products for a customer near a random town with a location (on roads, not on a mountain or across a border). */
  private randomDraft(): Draft {
    const picks = [...this.products()].sort(() => Math.random() - 0.5).slice(0, 1 + Math.floor(Math.random() * 3));
    const town = this.stores()[Math.floor(Math.random() * this.stores().length)];
    return {
      lat: town.lat + (Math.random() - 0.5) * 0.04, lng: town.lng + (Math.random() - 0.5) * 0.05,
      items: picks.map(sku => ({ sku, qty: 1 })),
    };
  }

  /**
   * Places BATCH_SIZE random orders at once, for real: all requests are in flight together and the
   * backend reserves them one by one, so no unit is sold twice. Later orders may fail once stock runs out.
   */
  protected async routeBatch() {
    this.runId++; // stops an animated run
    this.clearRun();
    this.phase.set(-1);
    this.running.set(true);
    this.batch.set(null);
    const drafts = Array.from({ length: BATCH_SIZE }, () => this.randomDraft());
    const started = performance.now();
    const results = await Promise.allSettled(drafts.map(d =>
      firstValueFrom(this.http.post<Order>('/api/orders', { ...d, weights: this.weights(), payment: this.payment() }))));
    const ms = performance.now() - started;

    const placed = results.flatMap(r => (r.status === 'fulfilled' ? [r.value] : []));
    const reasons = new Map<string, number>();
    for (const r of results) {
      if (r.status === 'rejected') {
        const why = message(r.reason, 'Request failed');
        reasons.set(why, (reasons.get(why) ?? 0) + 1);
      }
    }
    this.batch.set({ placed: placed.length, failed: results.length - placed.length, ms, reasons: [...reasons].sort((a, b) => b[1] - a[1]) });

    // Every placed order's courier trips, and its customer, on one map.
    const bounds = L.latLngBounds([]);
    for (const o of placed) {
      for (const s of o.plan.shipments) {
        this.line(s, { color: s.kind === 'TRANSFER' ? COLORS.transfer : COLORS.core, weight: 2, opacity: 0.6 });
        bounds.extend(L.latLngBounds(s.path));
      }
      L.circleMarker([o.request.lat, o.request.lng], { radius: 4, color: COLORS.ink, weight: 1.5, fillColor: '#fff', fillOpacity: 1 })
        .bindTooltip(`${o.id}: ${itemsText(o.request.items)}`, { direction: 'top' }).addTo(this.routeLayer);
    }
    const used = new Set(placed.flatMap(o => o.plan.picks.map(k => k.storeId)));
    this.styleStores(s => (used.has(s.id) ? 'chosen' : 'idle'));
    if (bounds.isValid()) this.map?.flyToBounds(bounds.pad(0.1), { duration: 0.8 });
    this.reloadStock();
    this.running.set(false);
  }

  protected toggle(i: number) {
    if (i <= this.phase()) this.opened.update(o => (o === i ? null : i));
  }

  protected expanded(i: number): boolean {
    return i === this.opened() || (this.opened() === null && i === this.phase());
  }

  /** Back to the seed data with no orders. */
  protected async resetDemo() {
    this.runId++;
    await firstValueFrom(this.http.post('/api/reset', {}));
    this.clearRun();
    this.phase.set(-1);
    this.draft.set(null);
    this.lastReroute.set(null);
    this.batch.set(null);
    this.eventError.set(null);
    this.running.set(false);
    this.reload();
  }

  private clearRun() {
    this.result.set(null);
    this.placed.set(null);
    this.error.set(null);
    this.opened.set(null);
    this.waybill.set('');
    this.trackStatus.set('');
    this.awaitingDispatch.set(false);
    this.routeLayer.clearLayers();
    this.styleStores(() => 'idle');
  }

  // ---- the live run: phases 1–8, then it waits for Dispatch ----

  protected async run() {
    const customer = this.customer();
    const items = this.cart();
    if (!customer || !items.length || !this.map) return;
    const id = ++this.runId;
    const draft = { ...customer, items };
    this.draft.set(draft);
    this.clearRun();
    this.running.set(true);

    let preview: RouteResult | null = null;
    let failure: string | null = null;
    try {
      preview = await firstValueFrom(this.http.post<RouteResult>('/api/route', { ...draft, weights: this.weights() }));
    } catch (e) {
      failure = message(e, 'Routing request failed');
    }

    try {
      await this.step(id, 'received');
      await this.step(id, 'locate', () => {
        this.customerMarker?.setRadius(14);
        this.map!.flyTo([draft.lat, draft.lng], 11, { duration: 0.8 });
        setTimeout(() => this.customerMarker?.setRadius(9), 600);
      });
      const ok = suppliers(this.stores(), this.stock(), draft.items);
      await this.step(id, 'matrix', () => {
        this.styleStores(s => (ok.has(s.id) ? 'candidate' : 'out'));
        if (failure) this.error.set(failure);
      }, READ_MS);
      if (!preview) return;
      this.result.set(preview);

      await this.step(id, 'plans', () => {
        const seen = new Set<string>();
        for (const s of this.plans().flatMap(p => p.shipments)) {
          if (seen.has(s.fromId + '>' + s.toId)) continue;
          seen.add(s.fromId + '>' + s.toId);
          this.line(s, { color: COLORS.out, weight: 2, dashArray: '4 6' });
        }
      });
      await this.step(id, 'score', () => this.showPlan(preview.best), READ_MS);

      // Reserve for real: the backend routes again and locks the units in one step.
      await this.step(id, 'reserve', undefined, 0);
      try {
        const order = await firstValueFrom(this.http.post<Order>('/api/orders', { ...draft, weights: this.weights(), payment: this.payment() }));
        if (id !== this.runId) return;
        this.placed.set(order);
        this.showPlan(order.plan); // the same as the preview unless stock moved in between
        this.reloadStock();
      } catch (e) {
        this.error.set(message(e, 'Could not reserve stock'));
        return;
      }
      await this.pause(id, STEP_MS);
      await this.step(id, 'doc', () => this.waybill.set('WB-' + Math.floor(10000 + Math.random() * 90000)));
      await this.step(id, 'notify');
      await this.step(id, 'track', () => {
        this.trackStatus.set('Packed, waiting for the courier. Try a disruption now, or dispatch.');
        this.awaitingDispatch.set(true);
        this.eventStore.set(this.placed()!.plan.picks[0].storeId);
        this.eventSku.set(this.placed()!.plan.picks[0].items[0].sku);
      }, 0);
    } catch (e) {
      if (e !== STALE) throw e;
    } finally {
      if (id === this.runId) this.running.set(false);
    }
  }

  /**
   * The order is prepared (stock leaves the shelf, transfers drive to the hub), goes out for delivery, then is delivered.
   * Each status change sends the customer a message.
   */
  protected async dispatch() {
    const order = this.placed();
    if (!order || order.status !== 'RESERVED') return;
    const id = this.runId;
    const plan = order.plan;
    this.running.set(true);
    this.awaitingDispatch.set(false);
    try {
      await this.setStatus(order.id, 'PREPARING');
      this.reloadStock();
      const transfers = plan.shipments.filter(s => s.kind === 'TRANSFER');
      if (transfers.length) {
        this.trackStatus.set(`Preparing: transferring to the hub, ${hubName(plan)}`);
        await this.drive(id, transfers, COLORS.transfer);
        if (id !== this.runId) return;
        this.trackStatus.set(`Preparing: gathered at ${hubName(plan)}, repacking into one parcel`);
      } else {
        this.trackStatus.set(`Preparing at ${hubName(plan)}`);
      }
      await sleep(900);
      if (id !== this.runId) return;
      await this.setStatus(order.id, 'DISPATCHED');
      this.trackStatus.set('Out for delivery');
      await this.drive(id, plan.shipments.filter(s => s.kind === 'DELIVERY'), COLORS.core);
      if (id !== this.runId) return;
      await this.setStatus(order.id, 'DELIVERED');
      this.trackStatus.set(order.paymentMethod === 'CASH_ON_DELIVERY' ? `Delivered, ${mkd(order.total)} collected in cash` : 'Delivered');
    } catch (e) {
      this.error.set(message(e, 'Status update failed'));
    } finally {
      if (id === this.runId) this.running.set(false);
    }
  }

  private async setStatus(orderId: string, status: Status) {
    this.placed.set(await firstValueFrom(this.http.post<Order>(`/api/orders/${orderId}/status`, { status })));
  }

  /** Sends a disruption; the backend reroutes every reserved order it hits. */
  protected async sendEvent() {
    const type = this.eventType();
    this.eventError.set(null);
    try {
      const r = await firstValueFrom(this.http.post<RerouteResult>('/api/reroute', {
        type, storeId: this.eventStore(), sku: type === 'STOCK_OUT' ? this.eventSku() : null,
      }));
      this.lastReroute.set(r);
      this.reload();
      const mine = r.changes.find(c => c.orderId === this.placed()?.id);
      if (!mine) return;
      // The server's copy carries the new plan, status and the message the customer was sent.
      const orders = await firstValueFrom(this.http.get<Order[]>('/api/orders'));
      this.placed.set(orders.find(o => o.id === mine.orderId) ?? this.placed());
      if (mine.after) {
        this.showPlan(mine.after, mine.before);
        this.trackStatus.set(`Rerouted to ${planText(mine.after)}. Waiting for the courier.`);
        this.eventStore.set(mine.after.picks[0].storeId);
      } else {
        this.awaitingDispatch.set(false);
        this.routeLayer.clearLayers();
        this.showPlan(null, mine.before);
        this.error.set(mine.problem ?? 'No plan left for this order');
      }
    } catch (e) {
      this.eventError.set(message(e, 'Event failed'));
    }
  }

  protected storeName(id: string): string {
    return this.stores().find(s => s.id === id)?.name ?? id;
  }

  private reloadStock() {
    this.http.get<Stock>('/api/stock').subscribe(s => this.stock.set(s));
  }

  /** Shows one phase; throws STALE if a newer run started meanwhile. */
  private async step(id: number, key: PhaseKey, effect?: () => void, ms = STEP_MS) {
    if (id !== this.runId) throw STALE;
    const i = PHASES.findIndex(p => p.key === key);
    this.phase.set(i);
    effect?.();
    // Keep the live phase in view; wait one frame so its details have rendered.
    requestAnimationFrame(() => document.querySelector(`[data-phase="${i}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    await this.pause(id, ms);
  }

  private async pause(id: number, ms: number) {
    await sleep(ms);
    if (id !== this.runId) throw STALE;
  }

  /** Moves one courier dot along each shipment's road; the longest trip takes TRACK_MS. */
  private drive(id: number, shipments: Shipment[], color: string): Promise<void> {
    const longest = Math.max(...shipments.map(s => s.minutes), 1);
    const trips = shipments.map(s => {
      const marker = L.circleMarker(s.path[0], { radius: 7, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 })
        .bindTooltip(`Courier from ${s.fromName} to ${s.toName} · ${s.minutes.toFixed(0)} min`).addTo(this.routeLayer);
      return { marker, path: s.path, ms: TRACK_MS * Math.max(0.15, s.minutes / longest) };
    });
    const start = performance.now();
    return new Promise(resolve => {
      const frame = (now: number) => {
        if (id !== this.runId) return resolve();
        const elapsed = now - start;
        trips.forEach(t => t.marker.setLatLng(pointAlong(t.path, elapsed / t.ms)));
        if (trips.some(t => elapsed < t.ms)) requestAnimationFrame(frame);
        else resolve();
      };
      requestAnimationFrame(frame);
    });
  }

  // ---- text for the phase list ----

  protected summary(key: PhaseKey): string {
    const d = this.draft();
    const r = this.result();
    const p = this.plan();
    const o = this.placed();
    if (!d) return '';
    const times = (r?.travelSource ?? o?.travelSource) === 'graphhopper' ? 'road routes by GraphHopper' : 'estimated drive times';
    switch (key) {
      case 'received': return itemsText(d.items);
      case 'locate': return `${d.lat.toFixed(4)}, ${d.lng.toFixed(4)}`;
      case 'matrix': return (!r && this.error()) || `${suppliers(this.stores(), this.stock(), d.items).size} of ${this.stores().length} locations can ship at least one line in full`;
      case 'plans': return r ? `${r.plansConsidered} whole plans built (at most 2 pick locations) · ${times}` : '';
      case 'score':
        if (!p) return '';
        return `${o?.reroutes ? `Rerouted ${o.reroutes}×, now: ` : 'Winner: '}${planText(p)} · ${p.minutes.toFixed(0)} min · ${mkd(p.cost)}`;
      case 'reserve':
        if (o) return `${o.id}: ` + o.plan.picks.map(k => `${itemsText(k.items)} reserved at ${k.storeName}`).join('; ');
        return this.error() ?? 'Reserving…';
      case 'doc': {
        if (!p) return '';
        const n = p.picks.length - 1;
        return `Waybill ${this.waybill()} · ${n ? `${n} transfer${n > 1 ? 's' : ''} to ${hubName(p)} + ` : ''}1 delivery booked`;
      }
      case 'notify': return p ? `Prep sent to ${planText(p)} · customer told: ${o?.notifications[0]?.message ?? '…'}` : '';
      case 'track': return o?.status === 'UNFULFILLABLE' ? `Cannot ship: ${o.problem}` : this.trackStatus();
    }
  }

  // ---- map ----

  private initMap() {
    this.map = L.map('map', { zoomControl: false }).setView([41.62, 21.72], 9); // North Macedonia
    L.control.zoom({ position: 'bottomleft' }).addTo(this.map);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors', maxZoom: 19,
    }).addTo(this.map);
    this.routeLayer.addTo(this.map);
    this.map.on('click', e => { if (!this.running()) this.setCustomer(e.latlng.lat, e.latlng.lng); });
    this.drawStores();
  }

  private drawStores() {
    if (!this.map) return;
    for (const s of this.stores()) {
      const label = `${s.name}${!s.open ? ' (closed)' : !s.courierAvailable ? ' (no courier)' : ''}`;
      const existing = this.storeMarkers.get(s.id);
      if (existing) {
        existing.setTooltipContent(label);
        continue;
      }
      const m = L.circleMarker([s.lat, s.lng], { radius: s.type === 'WAREHOUSE' ? 11 : 8 })
        .bindTooltip(label, { direction: 'top' })
        .addTo(this.map);
      this.storeMarkers.set(s.id, m);
    }
    const chosen = new Set(this.plan()?.picks.map(x => x.storeId) ?? []);
    this.styleStores(s => (chosen.has(s.id) ? 'chosen' : 'idle'));
  }

  private styleStores(state: (s: Store) => 'idle' | 'candidate' | 'out' | 'chosen') {
    for (const s of this.stores()) {
      const st = state(s);
      const color = st === 'idle' && !canShip(s) ? COLORS.out
        : { idle: COLORS.ink, candidate: COLORS.candidate, out: COLORS.out, chosen: COLORS.core }[st];
      this.storeMarkers.get(s.id)?.setStyle({ color: '#fff', weight: 2, fillColor: color, fillOpacity: 0.95 });
    }
  }

  /** Draws a plan (transfers amber, delivery blue); a replaced plan, if given, in dashed red. */
  private showPlan(plan: Plan | null, replaced?: Plan) {
    const d = this.draft()!;
    this.routeLayer.clearLayers();
    replaced?.shipments.forEach(s => this.line(s, { color: COLORS.old, weight: 3, dashArray: '6 8' }));
    plan?.shipments.forEach(s => this.line(s, { color: s.kind === 'TRANSFER' ? COLORS.transfer : COLORS.core, weight: 4 }));
    const chosen = new Set(plan?.picks.map(s => s.storeId) ?? []);
    const ok = suppliers(this.stores(), this.stock(), d.items);
    this.styleStores(s => (chosen.has(s.id) ? 'chosen' : ok.has(s.id) ? 'candidate' : 'out'));
    const bounds = L.latLngBounds([[d.lat, d.lng]]);
    [...(plan?.shipments ?? []), ...(replaced?.shipments ?? [])].forEach(s => bounds.extend(L.latLngBounds(s.path)));
    this.map!.flyToBounds(bounds.pad(0.3), { duration: 0.8 });
  }

  private setCustomer(lat: number, lng: number) {
    this.customer.set({ lat, lng });
    if (!this.map) return;
    this.customerMarker ??= L.circleMarker([lat, lng], {
      radius: 9, color: COLORS.ink, weight: 3, fillColor: '#fff', fillOpacity: 1,
    }).bindTooltip('Customer', { direction: 'top' }).addTo(this.map);
    this.customerMarker.setLatLng([lat, lng]);
  }

  /** A shipment's driving route (straight only when the backend had to estimate). */
  private line(s: Shipment, style: L.PolylineOptions) {
    L.polyline(s.path, style).addTo(this.routeLayer);
  }
}
