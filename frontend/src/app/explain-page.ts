import { afterNextRender, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import * as L from 'leaflet';
import { HlmAlertImports } from '@spartan-ng/helm/alert';
import { HlmBadgeImports } from '@spartan-ng/helm/badge';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { HlmTableImports } from '@spartan-ng/helm/table';
import {
  canShip, cell, Explanation, hubName, itemsText, Line, mkd, Plan, planText, ScoredPlan, scoreParts, Shipment, Stock,
  StockLevel, Store,
} from './demo';

const COLORS = { delivery: '#2563eb', transfer: '#d97706', candidate: '#16a34a', out: '#a1a1aa', ink: '#18181b', faint: '#94a3b8' };

type StepKey = 'order' | 'filters' | 'legs' | 'plans' | 'hub' | 'score' | 'winner' | 'next';
const STEPS: { key: StepKey; title: string }[] = [
  { key: 'order', title: 'The order' },
  { key: 'filters', title: 'Hard filters' },
  { key: 'legs', title: 'Drive to the customer' },
  { key: 'plans', title: 'Candidate plans' },
  { key: 'hub', title: 'Gather at one hub' },
  { key: 'score', title: 'Score every plan' },
  { key: 'winner', title: 'The winner' },
  { key: 'next', title: 'Reserve and deliver' },
];

/** Scenarios that each show one rule; the customer can be moved by clicking the map. */
const PRESETS: { label: string; lat: number; lng: number; items: Line[] }[] = [
  { label: 'TV + console to Strumica: picked in two places, gathered at a hub', lat: 41.4400, lng: 22.6350,
    items: [{ sku: 'TV-55', qty: 1 }, { sku: 'CONSOLE', qty: 1 }] },
  { label: 'TV + HDMI cable in Skopje: one location has both', lat: 41.9981, lng: 21.4254,
    items: [{ sku: 'TV-55', qty: 1 }, { sku: 'HDMI-2M', qty: 1 }] },
  { label: 'Soundbar in Tetovo: display units never ship', lat: 42.0060, lng: 20.9750,
    items: [{ sku: 'SOUNDBAR', qty: 1 }] },
  { label: 'Laptop + headphones in Ohrid', lat: 41.1150, lng: 20.8000,
    items: [{ sku: 'LAPTOP-14', qty: 1 }, { sku: 'HEADPHONES', qty: 1 }] },
];

/** All seeded data, and one routing decision walked through step by step. Reserves nothing. */
@Component({
  selector: 'app-explain-page',
  imports: [RouterLink, HlmAlertImports, HlmBadgeImports, HlmButtonImports, HlmCardImports, HlmTableImports],
  templateUrl: './explain-page.html',
  host: {
    class: 'block h-full overflow-y-auto',
    '(document:keydown.arrowright)': 'next()',
    '(document:keydown.arrowleft)': 'prev()',
  },
})
export class ExplainPage {
  private readonly http = inject(HttpClient);
  protected readonly presets = PRESETS;
  protected readonly cell = cell;
  protected readonly canShip = canShip;
  protected readonly planText = planText;
  protected readonly hubName = hubName;
  protected readonly itemsText = itemsText;
  protected readonly mkd = mkd;
  protected readonly Math = Math;

  protected readonly stores = signal<Store[]>([]);
  protected readonly stock = signal<Stock>({});
  protected readonly skus = computed(() => [...new Set(Object.values(this.stock()).flatMap(Object.keys))].sort());

  protected readonly preset = signal(0);
  protected readonly customer = signal({ lat: PRESETS[0].lat, lng: PRESETS[0].lng });
  protected readonly items = signal<Line[]>(PRESETS[0].items);
  protected readonly x = signal<Explanation | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly step = signal(0);

  /** When nothing can be routed, the walk stops after the filters. */
  protected readonly steps = computed(() => (this.x()?.problem ? STEPS.slice(0, 2) : STEPS));
  protected readonly current = computed(() => this.steps()[Math.min(this.step(), this.steps().length - 1)].key);
  protected readonly best = computed<ScoredPlan | null>(() => this.x()?.plans[0] ?? null);
  /** Up to three of the top plans that use more than one location: the ones a hub matters for. */
  protected readonly gathered = computed(() => (this.x()?.plans ?? []).filter(p => p.plan.picks.length > 1).slice(0, 3));

  private map?: L.Map;
  private readonly layer = L.layerGroup();
  private readonly storeMarkers = new Map<string, L.CircleMarker>();
  private customerMarker?: L.CircleMarker;

  constructor() {
    afterNextRender(() => this.initMap());
    inject(DestroyRef).onDestroy(() => this.map?.remove());
    this.http.get<Store[]>('/api/stores').subscribe(s => { this.stores.set(s); this.draw(); });
    this.http.get<Stock>('/api/stock').subscribe(s => this.stock.set(s));
    void this.explain();
  }

  protected choose(i: number) {
    this.preset.set(i);
    this.customer.set({ lat: PRESETS[i].lat, lng: PRESETS[i].lng });
    this.items.set(PRESETS[i].items);
    void this.explain();
  }

  protected next() {
    this.go(this.step() + 1);
  }

  protected prev() {
    this.go(this.step() - 1);
  }

  protected go(i: number) {
    const clamped = Math.max(0, Math.min(this.steps().length - 1, i));
    if (clamped === this.step()) return;
    this.step.set(clamped);
    this.draw();
  }

  private async explain() {
    this.error.set(null);
    try {
      const x = await firstValueFrom(this.http.post<Explanation>('/api/route/explain', { ...this.customer(), items: this.items() }));
      this.x.set(x);
      this.step.set(0);
      this.draw();
    } catch (e) {
      this.error.set((e as HttpErrorResponse).error?.message ?? 'Backend not reachable. Start it: cd backend && ./mvnw spring-boot:run');
    }
  }

  // ---- numbers for the templates ----

  protected level(storeId: string, sku: string): StockLevel | undefined {
    return this.stock()[storeId]?.[sku];
  }

  protected parts(p: Plan) {
    return scoreParts(p, this.x()!.weights);
  }

  /** Why the winner beats the runner-up: the part where it gains the most points. */
  protected margin(): string {
    const plans = this.x()?.plans ?? [];
    if (plans.length < 2) return 'It is the only plan that passed the filters.';
    const a = this.parts(plans[0].plan), b = this.parts(plans[1].plan);
    const gains = [
      { label: 'faster delivery', d: b.time - a.time },
      { label: 'lower shipping cost', d: b.cost - a.cost },
      { label: 'fewer transfers', d: b.transfers - a.transfers },
      { label: 'less busy stores', d: b.load - a.load },
    ].sort((p, q) => q.d - p.d);
    return `It beats the runner-up (${planText(plans[1].plan)}) by ${(b.total - a.total).toFixed(1)} points, mostly through ${gains[0].label} (${gains[0].d.toFixed(1)} points).`;
  }

  protected shipmentText(s: Shipment): string {
    return `${s.kind === 'TRANSFER' ? 'Transfer' : 'Delivery'}: ${s.fromName} → ${s.toName} · ${itemsText(s.items)} · ${s.distanceKm.toFixed(0)} km, ${s.minutes.toFixed(0)} min, ${mkd(s.cost)}`;
  }

  protected passes(storeId: string): number {
    return (this.x()?.filters ?? []).filter(l => l.stores.find(c => c.storeId === storeId)?.ok).length;
  }

  // ---- map ----

  private initMap() {
    this.map = L.map('explain-map', { zoomControl: false }).setView([41.62, 21.72], 8);
    L.control.zoom({ position: 'bottomleft' }).addTo(this.map);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors', maxZoom: 19,
    }).addTo(this.map);
    this.layer.addTo(this.map);
    this.map.on('click', e => {
      this.customer.set({ lat: e.latlng.lat, lng: e.latlng.lng });
      void this.explain();
    });
    this.draw();
  }

  /** Redraws the map for the current step. */
  private draw() {
    const map = this.map;
    if (!map) return;
    for (const s of this.stores()) {
      if (!this.storeMarkers.has(s.id)) {
        this.storeMarkers.set(s.id, L.circleMarker([s.lat, s.lng], { radius: s.type === 'WAREHOUSE' ? 10 : 7 })
          .bindTooltip(s.name, { direction: 'top' }).addTo(map));
      }
    }
    const c = this.customer();
    this.customerMarker ??= L.circleMarker([c.lat, c.lng], { radius: 9, color: COLORS.ink, weight: 3, fillColor: '#fff', fillOpacity: 1 })
      .bindTooltip('Customer', { direction: 'top' }).addTo(map);
    this.customerMarker.setLatLng([c.lat, c.lng]);
    this.layer.clearLayers();

    const x = this.x();
    const key = this.current();
    const candidate = new Set((x?.legs ?? []).map(l => l.storeId));
    const best = this.best()?.plan;
    const picked = new Set(best?.picks.map(p => p.storeId) ?? []);
    this.styleStores(s =>
      key === 'order' || !x ? (canShip(s) ? COLORS.ink : COLORS.out)
        : (key === 'winner' || key === 'next') && picked.has(s.id) ? COLORS.delivery
          : candidate.has(s.id) || this.passes(s.id) ? COLORS.candidate : COLORS.out);
    if (!x) return;

    const bounds = L.latLngBounds([[c.lat, c.lng]]);
    const route = (path: [number, number][], style: L.PolylineOptions) => {
      L.polyline(path, style).addTo(this.layer);
      bounds.extend(L.latLngBounds(path));
    };
    const plan = (p: Plan, faint = false) => p.shipments.forEach(s => route(s.path, {
      color: faint ? COLORS.faint : s.kind === 'TRANSFER' ? COLORS.transfer : COLORS.delivery,
      weight: faint ? 2 : 4, opacity: faint ? 0.7 : 1, dashArray: faint ? '4 6' : undefined,
    }));

    if (key === 'filters') x.filters.forEach(l => l.stores.filter(s => s.ok).forEach(s => {
      const st = this.stores().find(z => z.id === s.storeId);
      if (st) bounds.extend([st.lat, st.lng]);
    }));
    if (key === 'legs') x.legs.forEach(l => route(l.path, { color: COLORS.candidate, weight: 3, opacity: 0.8 }));
    if (key === 'plans') x.plans.slice(0, 6).forEach(p => plan(p.plan, true));
    if (key === 'hub') {
      const shown = this.gathered()[0]?.plan;
      if (shown) plan(shown);
    }
    if (key === 'score') x.plans.slice(0, 6).forEach((p, i) => (i === 0 ? plan(p.plan) : plan(p.plan, true)));
    if ((key === 'winner' || key === 'next') && best) plan(best);
    if (key !== 'order') map.flyToBounds(bounds.pad(0.2), { duration: 0.6, maxZoom: 12 });
    else map.flyTo([c.lat, c.lng], 9, { duration: 0.6 });
  }

  private styleStores(color: (s: Store) => string) {
    for (const s of this.stores()) {
      this.storeMarkers.get(s.id)?.setStyle({ color: '#fff', weight: 2, fillColor: color(s), fillOpacity: 0.95 });
    }
  }
}
