import { Component, computed, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { HlmAlertImports } from '@spartan-ng/helm/alert';
import { HlmBadgeImports } from '@spartan-ng/helm/badge';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { HlmTableImports } from '@spartan-ng/helm/table';
import {
  CourierBalance, itemsText, mkd, Order, PAYMENT_LABELS, PAYMENT_STATUS_LABELS, PaymentReport, STATUS_LABELS, Store,
} from './demo';

/** For the company: money by payment method, and whether each courier has handed over the cash it collected. */
@Component({
  selector: 'app-payments-page',
  imports: [RouterLink, HlmAlertImports, HlmBadgeImports, HlmButtonImports, HlmCardImports, HlmTableImports],
  templateUrl: './payments-page.html',
  host: { class: 'block h-full overflow-y-auto' },
})
export class PaymentsPage {
  private readonly http = inject(HttpClient);
  protected readonly mkd = mkd;
  protected readonly itemsText = itemsText;
  protected readonly statusLabels = STATUS_LABELS;
  protected readonly paymentLabels = PAYMENT_LABELS;
  protected readonly paymentStatusLabels = PAYMENT_STATUS_LABELS;

  protected readonly report = signal<PaymentReport | null>(null);
  protected readonly orders = signal<Order[]>([]);
  protected readonly stores = signal<Store[]>([]);
  protected readonly error = signal<string | null>(null);
  /** Amount typed per courier; empty = everything it owes. */
  protected readonly amounts = signal<Record<string, string | undefined>>({});

  /** Share of order value (not refunded or void) by method, for the split bar. */
  protected readonly cashShare = computed(() => {
    const r = this.report();
    if (!r) return 0;
    const cash = r.codDue + r.codCollected;
    return cash + r.cardPaid ? cash / (cash + r.cardPaid) : 0;
  });

  constructor() {
    void this.load();
  }

  protected async load() {
    try {
      const [report, orders, stores] = await Promise.all([
        firstValueFrom(this.http.get<PaymentReport>('/api/payments')),
        firstValueFrom(this.http.get<Order[]>('/api/orders')),
        firstValueFrom(this.http.get<Store[]>('/api/stores')),
      ]);
      this.report.set(report);
      this.orders.set([...orders].reverse()); // newest first
      this.stores.set(stores);
      this.error.set(null);
    } catch (e) {
      this.error.set((e as HttpErrorResponse).error?.message ?? 'Backend not reachable. Start it: cd backend && ./mvnw spring-boot:run');
    }
  }

  protected setAmount(courierId: string, value: string) {
    this.amounts.update(a => ({ ...a, [courierId]: value }));
  }

  /** Records cash the courier handed over: the typed amount, or everything it owes. */
  protected async settle(c: CourierBalance) {
    const typed = this.amounts()[c.courierId]?.trim();
    try {
      this.report.set(await firstValueFrom(this.http.post<PaymentReport>(`/api/couriers/${c.courierId}/settle`,
        { amount: typed ? Number(typed) : null })));
      this.setAmount(c.courierId, '');
      this.error.set(null);
    } catch (e) {
      this.error.set((e as HttpErrorResponse).error?.message ?? 'Could not record the payment');
    }
  }

  protected storeName(id: string | null): string {
    return id ? this.stores().find(s => s.id === id)?.name ?? id : '';
  }
}
