import { Routes } from '@angular/router';
import { DemoPage } from './demo-page';

export const routes: Routes = [
  { path: '', component: DemoPage, title: 'IOR · Live demo' },
  // Loaded on first visit, so the live demo starts with a smaller bundle.
  { path: 'explain', loadComponent: () => import('./explain-page').then(m => m.ExplainPage), title: 'IOR · Data & routing steps' },
  { path: 'couriers', loadComponent: () => import('./couriers-page').then(m => m.CouriersPage), title: 'IOR · Courier runs' },
  { path: 'payments', loadComponent: () => import('./payments-page').then(m => m.PaymentsPage), title: 'IOR · Payments' },
  { path: '**', redirectTo: '' },
];
