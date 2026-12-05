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
/** icon: lucide-style SVG path data (24×24) for the workflow node. */
const STEPS: { key: StepKey; title: string; icon: string }[] = [
  { key: 'order', title: 'The order', icon: 'M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4ZM3 6h18M16 10a4 4 0 0 1-8 0' },
  { key: 'filters', title: 'Hard filters', icon: 'M22 3H2l8 9.46V19l4 2v-8.54L22 3z' },
  { key: 'legs', title: 'Drive to the customer', icon: 'M12 22s8-6 8-12a8 8 0 0 0-16 0c0 6 8 12 8 12zM12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z' },
  { key: 'plans', title: 'Candidate plans', icon: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9' },
  { key: 'hub', title: 'Gather at one hub', icon: 'M21 8 12 3 3 8v8l9 5 9-5V8zM3 8l9 5 9-5M12 13v8' },
  { key: 'score', title: 'Score every plan', icon: 'M3 3v18h18M7 16v-4M12 16V8M17 16v-7' },
  { key: 'winner', title: 'The winner', icon: 'M12 15a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM8.2 13.9 7 23l5-3 5 3-1.2-9.1' },
  { key: 'next', title: 'Reserve and deliver', icon: 'M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2M15 18H9M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62L18.3 9.38A1 1 0 0 0 17.52 9H14M7 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4z' },
];
const RUN_MS = 650; // a node "executes" this long before it turns green
const PLAY_MS = 1600; // Run workflow: time per step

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
  styleUrl: './explain-page.css',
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
  /** The current node is "executing" (spinner, data dot on its incoming edge). */
  protected readonly running = signal(false);
  protected readonly playing = signal(false);
  private runTimer?: ReturnType<typeof setTimeout>;
  private playTimer?: ReturnType<typeof setInterval>;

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
    inject(DestroyRef).onDestroy(() => {
      this.map?.remove();
      this.stop();
      clearTimeout(this.runTimer);
    });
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
    this.stop();
    this.go(this.step() + 1);
  }

  protected prev() {
    this.stop();
    this.go(this.step() - 1);
  }

  /** A click on a workflow node. */
  protected pick(i: number) {
    this.stop();
    this.go(i);
  }

  /** Run workflow: executes every node in turn from the first, like n8n. */
  protected play() {
    this.stop();
    if (!this.x()) return;
    this.step.set(0);
    this.execute();
    this.draw();
    this.playing.set(true);
    this.playTimer = setInterval(() => (this.step() >= this.steps().length - 1 ? this.stop() : this.go(this.step() + 1)), PLAY_MS);
  }

  private stop() {
    clearInterval(this.playTimer);
    this.playing.set(false);
  }

  private go(i: number) {
    const clamped = Math.max(0, Math.min(this.steps().length - 1, i));
    if (clamped === this.step()) return;
    const forward = clamped > this.step();
    this.step.set(clamped);
    if (forward) this.execute();
    else this.running.set(false);
    this.draw();
  }

  /** The current node runs for a moment, then turns green. */
  private execute() {
    clearTimeout(this.runTimer);
    this.running.set(true);
    this.runTimer = setTimeout(() => this.running.set(false), RUN_MS);
  }

  /** Workflow node state: done (green check), running, error, or not reached yet. */
  protected nodeState(i: number): 'done' | 'running' | 'error' | 'todo' {
    if (i > this.step() || !this.x()) return 'todo';
    if (i === this.step() && this.running()) return 'running';
    return this.x()!.problem && this.steps()[i].key === 'filters' ? 'error' : 'done';
  }

  /** Edge i → i+1: data has passed (flowing), is passing now (dot), or not yet. */
  protected edgeState(i: number): 'done' | 'passing' | 'todo' {
    if (i === this.step() - 1 && this.running()) return 'passing';
    return i < this.step() && this.x() ? 'done' : 'todo';
  }

  /** What node i hands to the next one, shown on the edge like n8n's item count. */
  protected output(i: number): string {
    const x = this.x();
    if (!x) return '';
    const n = (k: number, one: string, many = one + 's') => `${k} ${k === 1 ? one : many}`;
    switch (this.steps()[i].key) {
      case 'order': return n(x.items.length, 'line');
      case 'filters': return n(x.legs.length, 'location');
      case 'legs': return n(x.legs.length, 'route');
      case 'plans': return n(x.plansConsidered, 'plan');
      case 'hub': return n(x.plansConsidered, 'plan') + ' + hubs';
      case 'score': return 'lowest score';
      case 'winner': return n(this.best()?.plan.shipments.length ?? 0, 'trip');
      default: return '';
    }
  }

  private async explain() {
    this.error.set(null);
    try {
      const x = await firstValueFrom(this.http.post<Explanation>('/api/route/explain', { ...this.customer(), items: this.items() }));
      this.stop();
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
