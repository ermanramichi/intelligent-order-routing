import { afterNextRender, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import * as L from 'leaflet';
import { HlmAlertImports } from '@spartan-ng/helm/alert';
import { HlmBadgeImports } from '@spartan-ng/helm/badge';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { CourierRun, itemsText, mkd, Order, pointAlong, Stock, Store } from './demo';

const COLORS = { route: '#2563eb', placed: '#a1a1aa', done: '#16a34a', ink: '#18181b' };
const DEMO_ORDERS = 6;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const message = (e: unknown, fallback: string) => (e as HttpErrorResponse).error?.message ?? fallback;

/** A courier's delivery run: its packed orders, visited in the fastest order, then delivered one by one. */
@Component({
  selector: 'app-couriers-page',
  imports: [RouterLink, HlmAlertImports, HlmBadgeImports, HlmButtonImports, HlmCardImports],
  templateUrl: './couriers-page.html',
  host: { class: 'block h-full' },
})
export class CouriersPage {
  private readonly http = inject(HttpClient);
  protected readonly mkd = mkd;
  protected readonly itemsText = itemsText;
  protected readonly demoOrders = DEMO_ORDERS;

  protected readonly stores = signal<Store[]>([]);
  protected readonly orders = signal<Order[]>([]);
  protected readonly courierId = signal('');
  protected readonly run = signal<CourierRun | null>(null);
  protected readonly delivered = signal<ReadonlySet<string>>(new Set());
  protected readonly started = signal(false);
  protected readonly home = signal(false); // the courier is back at its location
  protected readonly busy = signal(false);
  protected readonly showPlaced = signal(true);
  protected readonly progress = signal('');
  protected readonly error = signal<string | null>(null);

  /** Packed orders waiting per location: what each courier would take. */
  protected readonly packed = computed(() => {
    const n: Record<string, number> = {};
    for (const o of this.orders()) if (o.status === 'PREPARING') n[o.plan.hubId] = (n[o.plan.hubId] ?? 0) + 1;
    return n;
  });
  protected readonly courier = computed(() => this.stores().find(s => s.id === this.courierId()));
  /** Minutes and % saved against driving the stops in the order they were placed. */
  protected readonly saved = computed(() => {
    const r = this.run();
    if (!r?.stops.length) return null;
    const min = r.naiveMinutes - r.minutes;
    return { min, km: r.naiveKm - r.km, pct: r.naiveMinutes ? (min / r.naiveMinutes) * 100 : 0 };
  });

  private map?: L.Map;
  private readonly layer = L.layerGroup();
  private alive = true;

  constructor() {
    afterNextRender(() => this.initMap());
    inject(DestroyRef).onDestroy(() => {
      this.alive = false; // stops a run that is still animating
      this.map?.remove();
    });
    void this.load();
  }

  protected async load() {
    try {
      const [stores, orders] = await Promise.all([
        firstValueFrom(this.http.get<Store[]>('/api/stores')),
        firstValueFrom(this.http.get<Order[]>('/api/orders')),
      ]);
      this.stores.set(stores);
      this.orders.set(orders);
      if (!this.courierId()) {
        const busiest = Object.entries(this.packed()).sort((a, b) => b[1] - a[1])[0]?.[0];
        this.courierId.set(busiest ?? 'WH-SKOPJE');
      }
      await this.plan();
    } catch (e) {
      this.error.set(message(e, 'Backend not reachable. Start it: cd backend && ./mvnw spring-boot:run'));
    }
  }

  protected async choose(id: string) {
    this.courierId.set(id);
    await this.plan();
  }

  /** Asks the backend for the fastest run over the packed orders. Reserves nothing. */
  private async plan() {
    this.started.set(false);
    this.home.set(false);
    this.delivered.set(new Set());
    this.progress.set('');
    try {
      this.run.set(await firstValueFrom(this.http.get<CourierRun>(`/api/couriers/${this.courierId()}/run`)));
      this.error.set(null);
    } catch (e) {
      this.run.set(null);
      this.error.set(message(e, 'Could not plan the run'));
    }
    this.draw();
  }

  /**
   * Places a few orders around the chosen location and packs them, so there is something to deliver.
   * Routing still picks the best location for each, so a few may land at a neighbouring courier.
   */
  protected async addDemoOrders() {
    const s = this.courier();
    if (!s) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const stock = await firstValueFrom(this.http.get<Stock>('/api/stock'));
      const skus = Object.entries(stock[s.id] ?? {}).filter(([, l]) => l.available > 0).map(([sku]) => sku);
      let failed = 0;
      for (let i = 0; i < DEMO_ORDERS && skus.length; i++) {
        const body = {
          lat: s.lat + (Math.random() - 0.5) * 0.08, lng: s.lng + (Math.random() - 0.5) * 0.11, // ~±4.5 km around it
          items: [{ sku: skus[Math.floor(Math.random() * skus.length)], qty: 1 }],
          payment: Math.random() < 0.5 ? 'CARD' : 'CASH_ON_DELIVERY',
        };
        try {
          const o = await firstValueFrom(this.http.post<Order>('/api/orders', body));
          await firstValueFrom(this.http.post(`/api/orders/${o.id}/status`, { status: 'PREPARING' }));
        } catch {
          failed++; // e.g. that product ran out meanwhile
        }
      }
      if (failed) this.error.set(`${failed} demo order${failed > 1 ? 's' : ''} could not be placed.`);
      await this.load();
    } finally {
      this.busy.set(false);
    }
  }

  /** The courier leaves: every customer is told their stop and ETA, then the stops are driven and delivered in order. */
  protected async start() {
    this.busy.set(true);
    this.error.set(null);
    try {
      const run = await firstValueFrom(this.http.post<CourierRun>(`/api/couriers/${this.courierId()}/run`, {}));
      this.run.set(run);
      this.started.set(true);
      this.draw();
      const courier = L.circleMarker([run.lat, run.lng], { radius: 8, color: '#fff', weight: 2, fillColor: COLORS.route, fillOpacity: 1 })
        .bindTooltip('Courier').addTo(this.layer);
      for (const stop of run.stops) {
        this.progress.set(`Driving to stop ${stop.seq} of ${run.stops.length}, ${stop.orderId}`);
        await this.drive(courier, stop.path, stop.minutes);
        if (!this.alive) return;
        await firstValueFrom(this.http.post(`/api/orders/${stop.orderId}/status`, { status: 'DELIVERED' }));
        this.delivered.update(d => new Set([...d, stop.orderId]));
        this.draw(courier);
        await sleep(300);
      }
      this.progress.set(`All delivered. Driving back to ${run.courierName}`);
      await this.drive(courier, run.returnPath, run.returnMinutes);
      if (!this.alive) return;
      this.home.set(true);
      this.draw(courier);
      this.progress.set(`Run finished: back at ${run.courierName} after ${run.backAtMinutes.toFixed(0)} min. ` + (run.cashToCollect
        ? `The courier collected ${mkd(run.cashToCollect)} in cash and owes it to the company.`
        : 'All orders on it were paid by card.'));
      this.orders.set(await firstValueFrom(this.http.get<Order[]>('/api/orders')));
    } catch (e) {
      this.error.set(message(e, 'The run failed'));
    } finally {
      this.busy.set(false);
    }
  }

  /** Back to planning the next run from this location. */
  protected async next() {
    await this.plan();
  }

  protected togglePlaced() {
    this.showPlaced.update(v => !v);
    this.draw();
  }

  /** Moves the courier along one leg; longer legs take longer on screen. */
  private drive(courier: L.CircleMarker, path: [number, number][], minutes: number): Promise<void> {
    if (!path.length) return Promise.resolve();
    const ms = Math.min(2500, Math.max(700, minutes * 120));
    const start = performance.now();
    return new Promise(resolve => {
      const frame = (now: number) => {
        if (!this.alive) return resolve();
        const t = (now - start) / ms;
        courier.setLatLng(pointAlong(path, t));
        if (t < 1) requestAnimationFrame(frame);
        else resolve();
      };
      requestAnimationFrame(frame);
    });
  }

  // ---- map ----

  private initMap() {
    this.map = L.map('courier-map', { zoomControl: false }).setView([41.62, 21.72], 8);
    L.control.zoom({ position: 'bottomleft' }).addTo(this.map);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors', maxZoom: 19,
    }).addTo(this.map);
    this.layer.addTo(this.map);
    this.draw();
  }

  /** The courier's location, the fastest route with numbered stops and, if shown, the order-placed sequence. */
  private draw(keep?: L.Layer) {
    const map = this.map;
    const r = this.run();
    if (!map || !r) return;
    this.layer.clearLayers();
    if (keep) this.layer.addLayer(keep);
    const bounds = L.latLngBounds([[r.lat, r.lng]]);
    if (this.showPlaced() && r.stops.length > 1) {
      const placed = [...r.stops].sort((a, b) => num(a.orderId) - num(b.orderId));
      L.polyline([[r.lat, r.lng], ...placed.map(s => [s.lat, s.lng] as [number, number]), [r.lat, r.lng]],
        { color: COLORS.placed, weight: 2, dashArray: '5 7' }).addTo(this.layer);
    }
    for (const s of r.stops) {
      const done = this.delivered().has(s.orderId);
      L.polyline(s.path, { color: done ? COLORS.done : COLORS.route, weight: 4, opacity: 0.85 }).addTo(this.layer);
      bounds.extend(L.latLngBounds(s.path));
    }
    if (r.returnPath.length) {
      L.polyline(r.returnPath, { color: this.home() ? COLORS.done : COLORS.route, weight: 4, opacity: 0.85, dashArray: '2 8' }).addTo(this.layer);
    }
    for (const s of r.stops) {
      const done = this.delivered().has(s.orderId);
      L.marker([s.lat, s.lng], {
        icon: L.divIcon({
          className: '',
          html: `<span style="display:grid;place-items:center;width:24px;height:24px;border-radius:9999px;border:2px solid #fff;`
            + `background:${done ? COLORS.done : COLORS.ink};color:#fff;font:600 12px system-ui;box-shadow:0 1px 3px #0005">${done ? '✓' : s.seq}</span>`,
          iconSize: [24, 24], iconAnchor: [12, 12],
        }),
      }).bindTooltip(`Stop ${s.seq} · ${s.orderId} · ${itemsText(s.items)} · ETA ${Math.round(s.etaMinutes)} min`).addTo(this.layer);
    }
    L.marker([r.lat, r.lng], {
      icon: L.divIcon({
        className: '',
        html: `<span style="display:block;width:18px;height:18px;border-radius:4px;border:3px solid #fff;background:${COLORS.route};box-shadow:0 1px 3px #0005"></span>`,
        iconSize: [18, 18], iconAnchor: [9, 9],
      }),
    }).bindTooltip(r.courierName).addTo(this.layer);
    if (r.stops.length) map.flyToBounds(bounds.pad(0.15), { duration: 0.6, maxZoom: 14 });
    else map.flyTo([r.lat, r.lng], 12, { duration: 0.6 });
  }
}

/** "ORD-12" → 12, for the order the orders were placed in. */
function num(orderId: string): number {
  return Number(orderId.split('-')[1]);
}
