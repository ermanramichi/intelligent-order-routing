import { Component } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

/** The shell: ERMOX bar with its pages. */
@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  template: `
    <div class="flex h-dvh flex-col">
      <header class="bg-background flex h-12 shrink-0 items-center gap-6 border-b px-4">
        <span class="flex items-baseline gap-3">
          <span class="text-lg font-black tracking-[0.2em]">ERMOX</span>
          <span class="text-muted-foreground hidden text-sm md:inline">Intelligent Order Routing</span>
        </span>
        <nav class="flex gap-1 text-sm">
          <a routerLink="/" routerLinkActive="bg-muted font-medium" [routerLinkActiveOptions]="{ exact: true }"
             class="hover:bg-muted rounded-md px-3 py-1.5">Live demo</a>
          <a routerLink="/explain" routerLinkActive="bg-muted font-medium"
             class="hover:bg-muted rounded-md px-3 py-1.5">Data &amp; routing steps</a>
          <a routerLink="/couriers" routerLinkActive="bg-muted font-medium"
             class="hover:bg-muted rounded-md px-3 py-1.5">Couriers</a>
          <a routerLink="/payments" routerLinkActive="bg-muted font-medium"
             class="hover:bg-muted rounded-md px-3 py-1.5">Payments</a>
        </nav>
      </header>
      <main class="min-h-0 flex-1"><router-outlet /></main>
    </div>
  `,
})
export class App {}
