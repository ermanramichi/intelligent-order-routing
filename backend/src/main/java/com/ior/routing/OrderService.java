package com.ior.routing;

import com.ior.routing.Api.Change;
import com.ior.routing.Api.CourierBalance;
import com.ior.routing.Api.CourierRun;
import com.ior.routing.Api.Event;
import com.ior.routing.Api.EventType;
import com.ior.routing.Api.Line;
import com.ior.routing.Api.Order;
import com.ior.routing.Api.PaymentMethod;
import com.ior.routing.Api.PaymentReport;
import com.ior.routing.Api.PaymentStatus;
import com.ior.routing.Api.Plan;
import com.ior.routing.Api.RerouteResult;
import com.ior.routing.Api.RouteRequest;
import com.ior.routing.Api.RouteResult;
import com.ior.routing.Api.Settlement;
import com.ior.routing.Api.ShipmentKind;
import com.ior.routing.Api.Status;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeSet;
import java.util.function.Supplier;
import java.util.stream.Collectors;

/**
 * Orders, every stock change they cause, what the customer is told and where the money is. Each method holds one lock,
 * so routing and reserving happen as one step: two orders can never be promised the same unit.
 */
@Service
public class OrderService {
    private final Inventory inventory;
    private final RoutingService routing;
    private final Supplier<Inventory> seed;
    private final Map<String, Order> orders = new LinkedHashMap<>();
    private final List<Settlement> settlements = new ArrayList<>();
    private int seq = 0;

    @Autowired
    public OrderService(Inventory inventory, RoutingService routing) {
        this(inventory, routing, SeedData::inventory);
    }

    OrderService(Inventory inventory, RoutingService routing, Supplier<Inventory> seed) {
        this.inventory = inventory;
        this.routing = routing;
        this.seed = seed;
    }

    public synchronized List<Order> all() {
        return List.copyOf(orders.values());
    }

    /** Routes the order, reserves the winning plan's units and confirms it to the customer. */
    public synchronized Order place(RouteRequest req) {
        double total = 0;
        for (Line l : req.items()) total += price(l.sku()) * l.qty();
        RouteResult r = routing.route(req);
        forEachLine(r.best(), inventory::reserve);
        PaymentMethod method = req.payment() == null ? PaymentMethod.CARD : req.payment();
        Order o = new Order("ORD-" + (++seq), req, r.best(), Status.RESERVED, 0, r.travelSource(), null,
                method, total, method == PaymentMethod.CARD ? PaymentStatus.PAID : PaymentStatus.DUE, null, List.of());
        return save(o.tell("Order " + o.id() + " confirmed: " + items(req.items()) + ", " + mkd(total)
                + (o.cash() ? " to pay in cash on delivery." : " paid by card.")));
    }

    /**
     * RESERVED → PREPARING (units leave the shelf) or CANCELLED (units go back); PREPARING → DISPATCHED → DELIVERED.
     * Every step sends the customer a message.
     */
    public synchronized Order setStatus(String id, Status next) {
        Order o = get(id);
        boolean allowed = switch (next) {
            case PREPARING, CANCELLED -> o.status() == Status.RESERVED;
            case DISPATCHED -> o.status() == Status.PREPARING;
            case DELIVERED -> o.status() == Status.DISPATCHED;
            default -> false;
        };
        if (!allowed) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Order " + id + " is " + o.status() + " and cannot become " + next);
        }
        Plan p = o.plan();
        Order n = o.withStatus(next);
        n = switch (next) {
            case PREPARING -> {
                forEachLine(p, inventory::consume);
                yield n.tell(p.picks().size() == 1
                        ? "We're preparing your order at " + hub(p) + "."
                        : "We're preparing your order: items from " + others(p) + " are on their way to " + hub(p)
                                + ", where everything is packed into one parcel.");
            }
            case DISPATCHED -> n.tell("Your order is out for delivery from " + hub(p) + ", arriving in about "
                    + Math.round(delivery(p)) + " min." + (o.cash() ? " Please have " + mkd(o.total()) + " ready in cash." : ""));
            case DELIVERED -> o.cash()
                    ? n.withPayment(PaymentStatus.COLLECTED, p.hubId()).tell("Delivered. Paid " + mkd(o.total()) + " in cash. Thank you!")
                    : n.tell("Delivered. Thank you!");
            case CANCELLED -> {
                forEachLine(p, inventory::release);
                yield neverShips(n, "Your order was cancelled.");
            }
            default -> n;
        };
        return save(n);
    }

    /**
     * Applies an event at a location and moves every reserved order it hits to a new plan.
     * Orders already being prepared or on the road are left alone.
     */
    public synchronized RerouteResult reroute(Event e) {
        Store at = inventory.store(e.storeId());
        if (at == null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Unknown location " + e.storeId());
        }
        if (e.type() == EventType.STOCK_OUT && (e.sku() == null || e.sku().isBlank())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "STOCK_OUT needs a sku");
        }
        List<Order> hit = orders.values().stream()
                .filter(o -> o.status() == Status.RESERVED && affects(e, o.plan()))
                .toList();
        hit.forEach(o -> forEachLine(o.plan(), inventory::release));
        switch (e.type()) {
            case STORE_CLOSED -> inventory.updateStore(e.storeId(), s -> s.withOpen(false));
            case COURIER_UNAVAILABLE -> inventory.updateStore(e.storeId(), s -> s.withCourier(false));
            case STOCK_OUT -> inventory.stockOut(e.storeId(), e.sku());
        }
        String why = switch (e.type()) {
            case STORE_CLOSED -> at.name() + " closed";
            case COURIER_UNAVAILABLE -> "no courier at " + at.name();
            case STOCK_OUT -> at.name() + " ran out of " + e.sku();
        };

        List<Change> changes = new ArrayList<>();
        for (Order o : hit) { // oldest first, so earlier orders keep priority on scarce stock
            try {
                RouteResult r = routing.route(o.request());
                forEachLine(r.best(), inventory::reserve);
                save(o.rerouted(r.best(), r.travelSource()).tell("Change of plan (" + why + "): your order now ships from "
                        + hub(r.best()) + ". It is still confirmed, about " + Math.round(r.best().minutes()) + " min after dispatch."));
                changes.add(new Change(o.id(), o.plan(), r.best(), Status.RESERVED, null));
            } catch (ResponseStatusException ex) {
                save(neverShips(o.unfulfillable(ex.getReason()), "Sorry, we can't deliver your order (" + why + ")."));
                changes.add(new Change(o.id(), o.plan(), null, Status.UNFULFILLABLE, ex.getReason()));
            }
        }
        return new RerouteResult(e, changes);
    }

    /** The courier's next run from this location: its packed orders in the fastest order. Changes nothing. */
    public synchronized CourierRun planRun(String storeId) {
        Store from = inventory.store(storeId);
        if (from == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Unknown courier location " + storeId);
        List<Order> packed = orders.values().stream()
                .filter(o -> o.status() == Status.PREPARING && storeId.equals(o.plan().hubId())).toList();
        return CourierRuns.plan(routing.travel(), from, packed);
    }

    /**
     * The courier leaves with the run: every order on it is out for delivery, and each customer is told their stop
     * number and arrival time. Deliver them one by one with setStatus(DELIVERED).
     */
    public synchronized CourierRun startRun(String storeId) {
        CourierRun run = planRun(storeId);
        Store from = inventory.store(storeId);
        if (!from.courierAvailable()) throw new ResponseStatusException(HttpStatus.CONFLICT, "No courier at " + from.name());
        if (run.stops().isEmpty()) throw new ResponseStatusException(HttpStatus.CONFLICT, "No packed orders waiting at " + from.name());
        int n = run.stops().size();
        for (Api.Stop stop : run.stops()) {
            Order o = get(stop.orderId());
            save(o.withStatus(Status.DISPATCHED).tell("Your order is out for delivery from " + from.name() + ": you are stop "
                    + stop.seq() + " of " + n + ", arriving in about " + Math.round(stop.etaMinutes()) + " min."
                    + (o.cash() ? " Please have " + mkd(o.total()) + " ready in cash." : "")));
        }
        return run;
    }

    /** Card and cash-on-delivery totals, and what each courier still owes from the cash it collected. */
    public synchronized PaymentReport payments() {
        double cardPaid = 0, cardRefunded = 0, codDue = 0, codCollected = 0;
        int cardOrders = 0, codOrders = 0;
        for (Order o : orders.values()) {
            if (o.cash()) codOrders++;
            else cardOrders++;
            switch (o.payment()) {
                case PAID -> cardPaid += o.total();
                case REFUNDED -> cardRefunded += o.total();
                case DUE -> codDue += o.total();
                case COLLECTED -> codCollected += o.total();
                case VOID -> { }
            }
        }
        Map<String, Long> deliveries = orders.values().stream().filter(o -> o.status() == Status.DELIVERED)
                .collect(Collectors.groupingBy(o -> o.plan().hubId(), Collectors.counting()));
        TreeSet<String> couriers = new TreeSet<>(deliveries.keySet());
        settlements.forEach(s -> couriers.add(s.courierId()));
        List<CourierBalance> balances = couriers.stream().map(c -> new CourierBalance(c, courierName(c),
                deliveries.getOrDefault(c, 0L).intValue(), collected(c), settled(c), owed(c))).toList();
        double settled = settlements.stream().mapToDouble(Settlement::amount).sum();
        return new PaymentReport(cardPaid, cardOrders, cardRefunded, codDue, codCollected, codOrders, settled,
                round(codCollected - settled), balances, List.copyOf(settlements));
    }

    /** The courier of a location hands over cash: all it owes when amount is null. */
    public synchronized PaymentReport settle(String courierId, Double amount) {
        if (inventory.store(courierId) == null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Unknown courier location " + courierId);
        }
        double owed = owed(courierId);
        if (owed <= 0) throw new ResponseStatusException(HttpStatus.CONFLICT, "The courier of " + courierName(courierId) + " owes nothing");
        double paid = amount == null ? owed : amount;
        if (paid > owed + 0.005) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "The courier owes only " + mkd(owed) + ", not " + mkd(paid));
        }
        settlements.add(new Settlement(courierId, courierName(courierId), round(paid), Instant.now()));
        return payments();
    }

    /** Back to the seed data with no orders and no payments, for a demo rerun. */
    public synchronized void reset() {
        orders.clear();
        settlements.clear();
        seq = 0;
        inventory.resetTo(seed.get());
    }

    // ---- money ----

    private static double price(String sku) {
        Double p = SeedData.PRICES.get(sku);
        if (p == null) throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_CONTENT, "No price for " + sku);
        return p;
    }

    /** Card orders get their money back, cash orders owe nothing. */
    private static Order neverShips(Order o, String message) {
        return o.cash()
                ? o.withPayment(PaymentStatus.VOID, null).tell(message + " Nothing to pay.")
                : o.withPayment(PaymentStatus.REFUNDED, null).tell(message + " " + mkd(o.total()) + " is refunded to your card.");
    }

    private double collected(String courierId) {
        return orders.values().stream().filter(o -> courierId.equals(o.collectedBy())).mapToDouble(Order::total).sum();
    }

    private double settled(String courierId) {
        return settlements.stream().filter(s -> s.courierId().equals(courierId)).mapToDouble(Settlement::amount).sum();
    }

    private double owed(String courierId) {
        return round(collected(courierId) - settled(courierId));
    }

    private String courierName(String storeId) {
        Store s = inventory.store(storeId);
        return s == null ? storeId : s.name();
    }

    static String mkd(double v) {
        return String.format(Locale.US, "%,.0f MKD", v);
    }

    private static double round(double v) {
        return Math.round(v * 100) / 100.0;
    }

    // ---- plan text ----

    private static String items(List<Line> lines) {
        return lines.stream().map(l -> l.qty() + "× " + l.sku()).collect(Collectors.joining(", "));
    }

    private static String hub(Plan p) {
        return p.picks().stream().filter(k -> k.storeId().equals(p.hubId())).findFirst().orElseThrow().storeName();
    }

    private static String others(Plan p) {
        return p.picks().stream().filter(k -> !k.storeId().equals(p.hubId())).map(Api.Pick::storeName).collect(Collectors.joining(" and "));
    }

    private static double delivery(Plan p) {
        return p.shipments().stream().filter(s -> s.kind() == ShipmentKind.DELIVERY).findFirst().orElseThrow().minutes();
    }

    // ---- stock ----

    /** The event hits a plan that picks at that location (the hub is always one of them); a stock-out only for that sku. */
    private static boolean affects(Event e, Plan plan) {
        return plan.picks().stream().anyMatch(p -> p.storeId().equals(e.storeId())
                && (e.type() != EventType.STOCK_OUT || p.items().stream().anyMatch(l -> l.sku().equals(e.sku()))));
    }

    private interface LineAction {
        void apply(String storeId, String sku, int qty);
    }

    /** Each picked line at the location its units come from (not the hub: transfers move them later). */
    private static void forEachLine(Plan plan, LineAction action) {
        plan.picks().forEach(p -> {
            for (Line l : p.items()) action.apply(p.storeId(), l.sku(), l.qty());
        });
    }

    private Order get(String id) {
        Order o = orders.get(id);
        if (o == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Unknown order " + id);
        return o;
    }

    private Order save(Order o) {
        orders.put(o.id(), o);
        return o;
    }
}
