package com.ior.routing;

import com.ior.routing.Api.Event;
import com.ior.routing.Api.EventType;
import com.ior.routing.Api.Line;
import com.ior.routing.Api.Notification;
import com.ior.routing.Api.Order;
import com.ior.routing.Api.PaymentMethod;
import com.ior.routing.Api.PaymentReport;
import com.ior.routing.Api.PaymentStatus;
import com.ior.routing.Api.RerouteResult;
import com.ior.routing.Api.RouteRequest;
import com.ior.routing.Api.Pick;
import com.ior.routing.Api.Status;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;

import static com.ior.routing.RoutingServiceTest.LAT;
import static com.ior.routing.RoutingServiceTest.LNG;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class OrderServiceTest {
    final Inventory inv = RoutingServiceTest.fixture();
    final OrderService orders = new OrderService(inv, new RoutingService(inv, TravelTimes.estimateOnly()), RoutingServiceTest::fixture);

    static RouteRequest order(Line... items) {
        return new RouteRequest(LAT, LNG, List.of(items), null, null);
    }

    static List<String> stores(Order o) {
        return o.plan().picks().stream().map(Pick::storeId).toList();
    }

    @Test
    void placingReservesSoUnitsAreNotSoldTwice() {
        Order first = orders.place(order(new Line("TV-55", 1), new Line("HDMI-2M", 1)));
        assertEquals(List.of("A"), stores(first));
        assertEquals(Status.RESERVED, first.status());
        assertEquals(4, inv.available("A", "TV-55"));
        assertEquals(5, inv.stock().get("A").get("TV-55").sellable()); // still on the shelf until dispatch
        // A had 5 TVs before; with one reserved, 5 more can't come from anywhere open.
        assertThrows(ResponseStatusException.class, () -> orders.place(order(new Line("TV-55", 5))));
    }

    @Test
    void closingAStoreReroutesItsReservedOrdersAndReleasesTheUnits() {
        Order o = orders.place(order(new Line("TV-55", 1), new Line("HDMI-2M", 1)));
        RerouteResult r = orders.reroute(new Event(EventType.STORE_CLOSED, "A", null));
        assertEquals(1, r.changes().size());
        Order moved = orders.all().getFirst();
        assertEquals(List.of("TV", "HDMI"), stores(moved));
        assertEquals(1, moved.reroutes());
        assertEquals(5, inv.available("A", "TV-55"));
        assertEquals(0, inv.available("TV", "TV-55"));
        assertEquals(o.id(), moved.id());
    }

    @Test
    void stockOutAtTheLastSupplierMakesTheOrderUnfulfillable() {
        orders.place(order(new Line("TV-55", 1))); // nearest TV: the TV store
        orders.reroute(new Event(EventType.STOCK_OUT, "TV", "TV-55"));
        assertEquals(List.of("A"), stores(orders.all().getFirst()));
        RerouteResult r = orders.reroute(new Event(EventType.STOCK_OUT, "A", "TV-55"));
        assertEquals(Status.UNFULFILLABLE, r.changes().getFirst().status());
        assertNull(r.changes().getFirst().after());
        assertEquals(Status.UNFULFILLABLE, orders.all().getFirst().status());
    }

    @Test
    void preparedOrdersStayPutAndConsumeStock() {
        Order o = orders.place(order(new Line("TV-55", 1), new Line("HDMI-2M", 1)));
        assertThrows(ResponseStatusException.class, () -> orders.setStatus(o.id(), Status.DISPATCHED)); // prepare first
        orders.setStatus(o.id(), Status.PREPARING);
        assertEquals(4, inv.stock().get("A").get("TV-55").sellable());
        assertEquals(0, inv.stock().get("A").get("TV-55").reserved());
        assertEquals(0, orders.reroute(new Event(EventType.STORE_CLOSED, "A", null)).changes().size());
        assertThrows(ResponseStatusException.class, () -> orders.setStatus(o.id(), Status.CANCELLED));
        orders.setStatus(o.id(), Status.DISPATCHED);
        assertEquals(Status.DELIVERED, orders.setStatus(o.id(), Status.DELIVERED).status());
    }

    @Test
    void theCustomerHearsAboutEveryStep() {
        Order o = orders.place(order(new Line("TV-55", 1), new Line("HDMI-2M", 2)));
        assertEquals(PaymentMethod.CARD, o.paymentMethod());
        assertEquals(32_990 + 2 * 590, o.total());
        for (Status s : List.of(Status.PREPARING, Status.DISPATCHED, Status.DELIVERED)) orders.setStatus(o.id(), s);
        List<Notification> sent = orders.all().getFirst().notifications();
        assertEquals(List.of(Status.RESERVED, Status.PREPARING, Status.DISPATCHED, Status.DELIVERED), sent.stream().map(Notification::status).toList());
        assertTrue(sent.getFirst().message().contains("confirmed"), sent.getFirst().message());
        assertTrue(sent.getFirst().message().contains("34,170 MKD paid by card"), sent.getFirst().message());
        assertTrue(sent.get(2).message().contains("out for delivery"), sent.get(2).message());
    }

    @Test
    void cashIsCollectedOnDeliveryAndTheCourierOwesItUntilSettled() {
        Order cash = orders.place(new RouteRequest(LAT, LNG, List.of(new Line("TV-55", 1)), null, null, PaymentMethod.CASH_ON_DELIVERY));
        Order card = orders.place(order(new Line("HDMI-2M", 1)));
        assertEquals(PaymentStatus.DUE, cash.payment());
        assertEquals(PaymentStatus.PAID, card.payment());
        assertEquals(32_990, orders.payments().codDue());
        for (Status s : List.of(Status.PREPARING, Status.DISPATCHED, Status.DELIVERED)) orders.setStatus(cash.id(), s);

        PaymentReport r = orders.payments();
        String courier = orders.all().getFirst().collectedBy();
        assertEquals(cash.plan().hubId(), courier);
        assertEquals(0, r.codDue());
        assertEquals(32_990, r.codCollected());
        assertEquals(32_990, r.codOwed());
        assertEquals(590, r.cardPaid());

        assertThrows(ResponseStatusException.class, () -> orders.settle(courier, 40_000.0)); // more than it owes
        assertEquals(12_990, orders.settle(courier, 20_000.0).codOwed());
        r = orders.settle(courier, null);
        assertEquals(0, r.codOwed());
        assertEquals(0, r.couriers().getFirst().owed());
        assertThrows(ResponseStatusException.class, () -> orders.settle(courier, null)); // nothing left
    }

    @Test
    void cancelledCardOrdersAreRefundedAndCashOrdersOweNothing() {
        Order card = orders.place(order(new Line("HDMI-2M", 1)));
        Order cash = orders.place(new RouteRequest(LAT, LNG, List.of(new Line("HDMI-2M", 1)), null, null, PaymentMethod.CASH_ON_DELIVERY));
        assertEquals(PaymentStatus.REFUNDED, orders.setStatus(card.id(), Status.CANCELLED).payment());
        assertEquals(PaymentStatus.VOID, orders.setStatus(cash.id(), Status.CANCELLED).payment());
        PaymentReport r = orders.payments();
        assertEquals(0, r.cardPaid());
        assertEquals(590, r.cardRefunded());
        assertEquals(0, r.codDue());
    }

    @Test
    void everySeededProductHasAPrice() {
        SeedData.inventory().stock().values().forEach(bySku -> bySku.keySet().forEach(sku ->
                assertTrue(SeedData.PRICES.containsKey(sku), "no price for " + sku)));
    }

    @Test
    void resetRestoresSeedAndClearsOrders() {
        orders.place(order(new Line("TV-55", 1)));
        orders.reroute(new Event(EventType.STORE_CLOSED, "A", null));
        orders.reset();
        assertEquals(List.of(), orders.all());
        assertEquals(true, inv.store("A").open());
        assertEquals(1, inv.available("TV", "TV-55"));
    }
}
