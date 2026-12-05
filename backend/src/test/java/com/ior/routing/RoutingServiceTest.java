package com.ior.routing;

import com.ior.routing.Api.Line;
import com.ior.routing.Api.RouteRequest;
import com.ior.routing.Api.RouteResult;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

class RoutingServiceTest {
    static final double LAT = 41.9961, LNG = 21.4316, KM_PER_DEG = 111.195; // Skopje centre

    /** A location the given straight-line km north of the customer. */
    static Store at(String id, double km, boolean open) {
        return new Store(id, id, "STORE", LAT + km / KM_PER_DEG, LNG, open, true, 0, 370, 30); // MKD
    }

    // The board's example: Warehouse A has both items (~22 min), the nearest TV is ~18 min, the nearest HDMI ~8 min.
    static Inventory fixture() {
        return new Inventory(
            List.of(at("A", 8.46, true), at("TV", 6.92, true), at("HDMI", 3.0, true), at("CLOSED", 0.5, false), at("FLOOR", 1.0, true)),
            Map.of("A", Map.of("TV-55", StockLevel.sellableOnly(5), "HDMI-2M", StockLevel.sellableOnly(5)),
                    "TV", Map.of("TV-55", StockLevel.sellableOnly(1)),
                    "HDMI", Map.of("HDMI-2M", StockLevel.sellableOnly(5)),
                    "CLOSED", Map.of("TV-55", StockLevel.sellableOnly(9), "HDMI-2M", StockLevel.sellableOnly(9)),
                    // Closest of all, but its 5 TVs are 2 damaged + 3 display: none can ship.
                    "FLOOR", Map.of("TV-55", new StockLevel(0, 2, 3))));
    }

    final Inventory inv = fixture();
    final RoutingService svc = new RoutingService(inv, TravelTimes.estimateOnly());
    final List<Line> tvAndCable = List.of(new Line("TV-55", 1), new Line("HDMI-2M", 1));

    @Test
    void wholePlanScoringPrefersOneShipmentOverNearestPerItem() {
        RouteResult r = svc.route(new RouteRequest(LAT, LNG, tvAndCable, null, null));
        assertEquals(1, r.best().picks().size());
        assertEquals("A", r.best().picks().getFirst().storeId());
        assertEquals(1, r.best().shipments().size()); // a direct delivery, no transfer
        assertEquals(22.0, r.best().minutes(), 0.1);
    }

    @Test
    void splitOrdersAreGatheredAtOneHubThenDeliveredTogether() {
        // Only the TV store has TVs and only the HDMI store has cables: the order must be picked in two places.
        Inventory split = new Inventory(List.of(at("TV", 6.92, true), at("HDMI", 3.0, true)),
                Map.of("TV", Map.of("TV-55", StockLevel.sellableOnly(1)), "HDMI", Map.of("HDMI-2M", StockLevel.sellableOnly(5))));
        Api.Plan p = new RoutingService(split, TravelTimes.estimateOnly()).route(new RouteRequest(LAT, LNG, tvAndCable, null, null)).best();

        assertEquals("HDMI", p.hubId()); // the pick location closer to the customer gathers the order
        assertEquals(List.of(Api.ShipmentKind.TRANSFER, Api.ShipmentKind.DELIVERY), p.shipments().stream().map(Api.Shipment::kind).toList());
        Api.Shipment transfer = p.shipments().getFirst(), delivery = p.shipments().getLast();
        assertEquals("TV", transfer.fromId());
        assertEquals("HDMI", transfer.toId());
        assertEquals("HDMI", delivery.fromId());
        assertEquals(2, delivery.items().size()); // one parcel with everything
        // TV→HDMI is 3.92 km straight (5.1 km road, 10.2 min), 30 min handling, HDMI→customer 3 km (3.9 km, 7.8 min).
        assertEquals(10.19 + RoutingService.HUB_HANDLING_MIN + 7.8, p.minutes(), 0.1);
        assertEquals(transfer.cost() + delivery.cost(), p.cost(), 0.01);
    }

    @Test
    void explainShowsEveryCheckWithItsReason() {
        Api.Explanation x = svc.explain(new RouteRequest(LAT, LNG, List.of(new Line("TV-55", 1)), null, null));
        var tv = x.filters().getFirst().stores();
        assertEquals("closed", tv.stream().filter(c -> c.storeId().equals("CLOSED")).findFirst().orElseThrow().reason());
        assertEquals("none available", tv.stream().filter(c -> c.storeId().equals("FLOOR")).findFirst().orElseThrow().reason());
        assertEquals(List.of("TV", "A"), x.legs().stream().map(Api.CustomerLeg::storeId).toList()); // candidates, fastest first
        assertEquals(2, x.plansConsidered());
        assertEquals("TV", x.plans().getFirst().plan().hubId());

        Api.Explanation none = svc.explain(new RouteRequest(LAT, LNG, List.of(new Line("TV-55", 99)), null, null));
        assertEquals("No open location has 99 available x TV-55", none.problem());
        assertEquals(List.of(), none.plans());
    }

    @Test
    void hardFiltersRejectClosedAndShortStock() {
        // Only CLOSED has 6+ TVs, so nothing open can ship them.
        assertThrows(ResponseStatusException.class,
                () -> svc.route(new RouteRequest(LAT, LNG, List.of(new Line("TV-55", 6)), null, null)));
        // Duplicate lines merge: 2 + 2 HDMI still fits in A or HDMI.
        RouteResult r = svc.route(new RouteRequest(LAT, LNG, List.of(new Line("HDMI-2M", 2), new Line("HDMI-2M", 2)), null, null));
        assertEquals(4, r.best().picks().getFirst().items().getFirst().qty());
    }

    @Test
    void damagedAndDisplayUnitsNeverShip() {
        RouteResult r = svc.route(new RouteRequest(LAT, LNG, List.of(new Line("TV-55", 1)), null, null));
        assertEquals("TV", r.best().picks().getFirst().storeId());
        assertEquals(5, inv.stock().get("FLOOR").get("TV-55").total());
        assertEquals(0, inv.available("FLOOR", "TV-55"));
    }
}
