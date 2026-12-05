import { cell, DEFAULT_WEIGHTS, mkd, Plan, planText, pointAlong, scoreParts, Stock, StockLevel, Store, suppliers } from './demo';

const lvl = (sellable: number, damaged: number, display: number, reserved: number): StockLevel =>
  ({ sellable, damaged, display, reserved, available: sellable - reserved, total: sellable + damaged + display });

const store = (id: string, open = true): Store => ({
  id, name: id, type: 'STORE', lat: 0, lng: 0, open, courierAvailable: true, load: 0, baseCost: 0, costPerKm: 0,
});

describe('demo helpers', () => {
  it('counts only available units: sellable minus reserved', () => {
    expect(cell(lvl(0, 2, 3, 0), 1)).toEqual({ ok: false, text: '0 (+5 not sellable)' });
    expect(cell(lvl(2, 0, 0, 0), 2)).toEqual({ ok: true, text: '2' });
    expect(cell(lvl(3, 1, 0, 2), 2)).toEqual({ ok: false, text: '1 (+2 reserved, +1 not sellable)' });
    expect(cell(undefined, 1)).toEqual({ ok: false, text: '0' });
  });

  it('suppliers are open locations that can fill a line in full', () => {
    const stock: Stock = {
      A: { TV: lvl(1, 0, 0, 0) },
      B: { TV: lvl(0, 0, 4, 0) },
      C: { TV: lvl(9, 0, 0, 0) },
      D: { TV: lvl(1, 0, 0, 1) },
    };
    const got = suppliers([store('A'), store('B'), store('C', false), store('D')], stock, [{ sku: 'TV', qty: 1 }]);
    expect([...got]).toEqual(['A']);
  });

  it('interpolates and names plans', () => {
    expect(pointAlong([[0, 0], [10, 20]], 0.5)).toEqual([5, 10]);
    // An L-shaped road: halfway by length is the corner, not the middle of the straight line.
    expect(pointAlong([[0, 0], [0, 10], [10, 10]], 0.5)).toEqual([0, 10]);
    expect(pointAlong([[0, 0], [0, 10], [10, 10]], 1)).toEqual([10, 10]);
    expect(pointAlong([[0, 0], [0, 10], [10, 10]], 0)).toEqual([0, 0]);
    expect(mkd(1234.6)).toBe('1,235 MKD');
    const pick = (id: string) => ({ storeId: id, storeName: 'Store ' + id, items: [] });
    expect(planText({ picks: [pick('x')], hubId: 'x' } as unknown as Plan)).toBe('Store x');
    expect(planText({ picks: [pick('x'), pick('y')], hubId: 'y' } as unknown as Plan)).toBe('Store x + Store y, gathered at Store y');
  });

  it('breaks a score into its weighted parts', () => {
    const plan = { picks: [{}, {}], minutes: 100, cost: 1000, storeLoad: 0.5, score: 0 } as unknown as Plan;
    const parts = scoreParts(plan, DEFAULT_WEIGHTS);
    expect(parts).toEqual({ time: 100, cost: 16, transfers: 15, load: 5, total: 136 });
  });
});
