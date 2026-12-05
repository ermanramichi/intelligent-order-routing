package com.ior.routing;

/** A warehouse or store that can ship orders. load is 0..1 (how busy it is right now); costs are in MKD. */
public record Store(String id, String name, String type, double lat, double lng,
                    boolean open, boolean courierAvailable, double load,
                    double baseCost, double costPerKm) {

    Store withOpen(boolean open) {
        return new Store(id, name, type, lat, lng, open, courierAvailable, load, baseCost, costPerKm);
    }

    Store withCourier(boolean courierAvailable) {
        return new Store(id, name, type, lat, lng, open, courierAvailable, load, baseCost, costPerKm);
    }
}
