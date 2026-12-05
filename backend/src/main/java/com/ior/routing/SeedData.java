package com.ior.routing;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Demo network in North Macedonia: 2 warehouses (Skopje, Bitola) and 8 stores. Coordinates are city/district
 * centres, names and stock are made up. Every courier charges the same (MKD): a pickup fee + a rate per km, so a plan's
 * cost depends only on the kilometres driven: pickup locations, the hub and the customer. Edit freely.
 */
final class SeedData {
    static final double PICKUP_FEE = 200; // MKD per courier trip
    static final double PER_KM = 15;      // MKD per km driven

    private SeedData() {
    }

    static Inventory inventory() {
        List<Store> stores = List.of(
                new Store("WH-SKOPJE", "Warehouse Skopje (Gazi Baba)", "WAREHOUSE", 42.0105, 21.4950, true, true, 0.3, PICKUP_FEE, PER_KM),
                new Store("WH-BITOLA", "Warehouse Bitola", "WAREHOUSE", 41.0480, 21.3320, true, true, 0.2, PICKUP_FEE, PER_KM),
                new Store("ST-CENTAR", "Store Skopje Centar", "STORE", 41.9961, 21.4316, true, true, 0.6, PICKUP_FEE, PER_KM),
                new Store("ST-AERODROM", "Store Skopje Aerodrom", "STORE", 41.9830, 21.4690, true, true, 0.5, PICKUP_FEE, PER_KM),
                new Store("ST-TETOVO", "Store Tetovo", "STORE", 42.0097, 20.9716, true, true, 0.4, PICKUP_FEE, PER_KM),
                new Store("ST-KUMANOVO", "Store Kumanovo", "STORE", 42.1322, 21.7144, true, true, 0.3, PICKUP_FEE, PER_KM),
                new Store("ST-STIP", "Store Štip", "STORE", 41.7464, 22.1997, true, true, 0.3, PICKUP_FEE, PER_KM),
                new Store("ST-OHRID", "Store Ohrid", "STORE", 41.1231, 20.8016, true, true, 0.5, PICKUP_FEE, PER_KM),
                new Store("ST-PRILEP", "Store Prilep", "STORE", 41.3451, 21.5550, true, true, 0.2, PICKUP_FEE, PER_KM),
                new Store("ST-STRUMICA", "Store Strumica", "STORE", 41.4378, 22.6427, true, true, 0.4, PICKUP_FEE, PER_KM));

        Map<String, Map<String, StockLevel>> stock = new HashMap<>();
        // Warehouses carry the full range (except the CONSOLE exclusive), stores carry a partial range.
        stock.put("WH-SKOPJE", sellable(Map.of("TV-55", 40, "HDMI-2M", 200, "SOUNDBAR", 25, "LAPTOP-14", 30, "MOUSE", 150, "HEADPHONES", 60, "PHONE-X", 50, "CHARGER-65W", 120)));
        stock.put("WH-BITOLA", sellable(Map.of("TV-55", 25, "HDMI-2M", 120, "SOUNDBAR", 15, "LAPTOP-14", 20, "MOUSE", 80, "HEADPHONES", 30, "PHONE-X", 35, "CHARGER-65W", 70)));
        stock.put("ST-CENTAR", sellable(Map.of("TV-55", 3, "PHONE-X", 8, "CHARGER-65W", 15, "HEADPHONES", 6)));
        // CONSOLE is a store exclusive: only Skopje Aerodrom has it, so orders with it are picked in two places and gathered at a hub.
        stock.put("ST-AERODROM", sellable(Map.of("HDMI-2M", 20, "MOUSE", 15, "HEADPHONES", 4, "CHARGER-65W", 10, "CONSOLE", 6)));
        stock.put("ST-TETOVO", sellable(Map.of("TV-55", 2, "SOUNDBAR", 3, "HDMI-2M", 10, "PHONE-X", 4)));
        stock.put("ST-KUMANOVO", sellable(Map.of("LAPTOP-14", 4, "MOUSE", 12, "PHONE-X", 5)));
        stock.put("ST-STIP", sellable(Map.of("PHONE-X", 6, "CHARGER-65W", 12, "HDMI-2M", 8)));
        stock.put("ST-OHRID", sellable(Map.of("TV-55", 2, "HDMI-2M", 6, "HEADPHONES", 5, "SOUNDBAR", 2)));
        stock.put("ST-PRILEP", sellable(Map.of("LAPTOP-14", 3, "HEADPHONES", 5, "MOUSE", 10, "SOUNDBAR", 2)));
        stock.put("ST-STRUMICA", sellable(Map.of("TV-55", 2, "PHONE-X", 4, "CHARGER-65W", 8, "MOUSE", 6)));
        // Units that exist but must not ship: floor models and damaged returns.
        stock.get("ST-CENTAR").put("TV-55", new StockLevel(3, 1, 1));
        stock.get("ST-TETOVO").put("TV-55", new StockLevel(2, 0, 1));
        stock.get("ST-TETOVO").put("SOUNDBAR", new StockLevel(0, 1, 2)); // nothing sellable left
        stock.get("ST-KUMANOVO").put("LAPTOP-14", new StockLevel(4, 0, 2));
        stock.get("ST-PRILEP").put("HEADPHONES", new StockLevel(5, 2, 1));
        stock.get("WH-SKOPJE").put("TV-55", new StockLevel(40, 3, 0));
        stock.get("WH-BITOLA").put("PHONE-X", new StockLevel(35, 4, 0));
        return new Inventory(stores, stock);
    }

    /** Shelf price per unit in MKD, what the customer pays. Every stocked SKU needs one. */
    static final Map<String, Double> PRICES = Map.of(
            "TV-55", 32_990.0, "CONSOLE", 29_990.0, "LAPTOP-14", 44_990.0, "PHONE-X", 39_990.0, "SOUNDBAR", 12_990.0,
            "HEADPHONES", 4_990.0, "CHARGER-65W", 1_990.0, "MOUSE", 1_290.0, "HDMI-2M", 590.0);

    private static Map<String, StockLevel> sellable(Map<String, Integer> qty) {
        Map<String, StockLevel> out = new HashMap<>();
        qty.forEach((sku, n) -> out.put(sku, StockLevel.sellableOnly(n)));
        return out;
    }
}
