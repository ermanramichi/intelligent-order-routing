package com.ior.routing;

import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

class TravelTimesTest {
    static final String MAP = "data/macedonia-latest.osm.pbf";

    @Test
    void withoutAMapItEstimates() {
        Store s = RoutingServiceTest.at("A", 10, true);
        TravelTimes.Legs legs = TravelTimes.estimateOnly().legs(List.of(s), RoutingServiceTest.LAT, RoutingServiceTest.LNG);
        assertEquals("estimate", legs.source());
        assertEquals(26.0, legs.byStore().get("A").minutes(), 0.1); // 10 km × 1.3 road factor at 30 km/h
        assertEquals(2, legs.byStore().get("A").path().size()); // straight line
    }

    @Test
    void withTheNorthMacedoniaMapItDrivesOnRoads() {
        assumeTrue(Files.exists(Path.of(MAP)), "North Macedonia map not downloaded");
        TravelTimes travel = new TravelTimes(MAP, "data/graph-cache-mk");
        try {
            // Skopje centre to Tetovo centre: about 40 km by road.
            Store skopje = new Store("WH-A", "A", "WAREHOUSE", 41.9961, 21.4316, true, true, 0, 0, 0);
            TravelTimes.Leg leg = travel.legs(List.of(skopje), 42.0097, 20.9716).byStore().get("WH-A");
            double straightKm = TravelTimes.haversineKm(41.9961, 21.4316, 42.0097, 20.9716);
            assertTrue(leg.km() > straightKm && leg.km() < straightKm * 2, "road km " + leg.km() + " vs straight " + straightKm);
            assertTrue(leg.minutes() > 20 && leg.minutes() < 90, "minutes " + leg.minutes());
            assertTrue(leg.path().size() > 10, "a road path, not a straight line");
            assertEquals("graphhopper", travel.legs(List.of(skopje), 42.0097, 20.9716).source());
            // Outside the map (Munich): falls back instead of failing.
            assertEquals("estimate", travel.legs(List.of(skopje), 48.1351, 11.5820).source());
        } finally {
            travel.destroy();
        }
    }
}
