package com.ior.routing;

import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.UnaryOperator;

/**
 * Locations and their stock. Reads are safe from any thread; writes come only from OrderService, under its lock.
 */
// shortcut: in-memory, lost on restart; move to a DB if state must survive restarts.
public class Inventory {
    private final List<Store> stores = new CopyOnWriteArrayList<>();
    private final Map<String, Map<String, StockLevel>> stock = new ConcurrentHashMap<>(); // storeId -> sku -> units

    public Inventory(List<Store> stores, Map<String, Map<String, StockLevel>> stock) {
        load(stores, stock);
    }

    /** Replaces everything with a fresh copy, e.g. the seed data for a demo rerun. */
    public void resetTo(Inventory fresh) {
        load(fresh.stores, fresh.stock);
    }

    private void load(List<Store> stores, Map<String, Map<String, StockLevel>> stock) {
        List<Store> storesCopy = List.copyOf(stores);
        Map<String, Map<String, StockLevel>> stockCopy = new ConcurrentHashMap<>();
        stock.forEach((id, levels) -> stockCopy.put(id, new ConcurrentHashMap<>(levels)));
        this.stores.clear();
        this.stores.addAll(storesCopy);
        this.stock.clear();
        this.stock.putAll(stockCopy);
    }

    public List<Store> stores() {
        return stores;
    }

    public Map<String, Map<String, StockLevel>> stock() {
        return stock;
    }

    public Store store(String id) {
        return stores.stream().filter(s -> s.id().equals(id)).findFirst().orElse(null);
    }

    public void updateStore(String id, UnaryOperator<Store> change) {
        stores.replaceAll(s -> s.id().equals(id) ? change.apply(s) : s);
    }

    /** Units routing may use: sellable and not yet reserved. Damaged and display units never count. */
    public int available(String storeId, String sku) {
        StockLevel level = stock.getOrDefault(storeId, Map.of()).get(sku);
        return level == null ? 0 : level.available();
    }

    public void reserve(String storeId, String sku, int qty) {
        change(storeId, sku, l -> {
            if (l.available() < qty) {
                throw new IllegalStateException("Only " + l.available() + " x " + sku + " available at " + storeId);
            }
            return new StockLevel(l.sellable(), l.damaged(), l.display(), l.reserved() + qty);
        });
    }

    public void release(String storeId, String sku, int qty) {
        change(storeId, sku, l -> new StockLevel(l.sellable(), l.damaged(), l.display(), Math.max(0, l.reserved() - qty)));
    }

    /** Reserved units leave the building with the courier. */
    public void consume(String storeId, String sku, int qty) {
        change(storeId, sku, l -> new StockLevel(l.sellable() - qty, l.damaged(), l.display(), Math.max(0, l.reserved() - qty)));
    }

    /** A count found the shelf empty: no sellable units left (callers release affected orders first). */
    public void stockOut(String storeId, String sku) {
        change(storeId, sku, l -> new StockLevel(0, l.damaged(), l.display(), 0));
    }

    private void change(String storeId, String sku, UnaryOperator<StockLevel> f) {
        stock.computeIfAbsent(storeId, k -> new ConcurrentHashMap<>())
                .compute(sku, (k, l) -> f.apply(l == null ? StockLevel.sellableOnly(0) : l));
    }
}
