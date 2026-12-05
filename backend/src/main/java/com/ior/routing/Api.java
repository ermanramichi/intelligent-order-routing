package com.ior.routing;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotEmpty;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Positive;

import java.time.Instant;

import java.util.List;

/** Request and response shapes of the HTTP API. */
public final class Api {
    private Api() {
    }

    public record Line(@NotBlank String sku, @Min(1) int qty) {
    }

    /**
     * Score weights: lower total score wins. Null fields fall back to the defaults.
     * costPerMkd 0.016 ≈ 1 point per euro (61.5 MKD), so one minute weighs about as much as 61 MKD.
     */
    // perExtraShipment: points for each extra pick location (each one means a transfer to the hub).
    public record Weights(Double timePerMin, Double costPerMkd, Double perExtraShipment, Double storeLoad) {
        static final Weights DEFAULT = new Weights(1.0, 0.016, 15.0, 10.0);

        Weights orDefault() {
            return new Weights(
                    timePerMin != null ? timePerMin : DEFAULT.timePerMin,
                    costPerMkd != null ? costPerMkd : DEFAULT.costPerMkd,
                    perExtraShipment != null ? perExtraShipment : DEFAULT.perExtraShipment,
                    storeLoad != null ? storeLoad : DEFAULT.storeLoad);
        }
    }

    /** maxShipments: the most locations one order may be picked from (default 2). payment: CARD when left out. */
    public record RouteRequest(@NotNull Double lat, @NotNull Double lng,
                               @NotEmpty List<@Valid Line> items,
                               Weights weights, Integer maxShipments, PaymentMethod payment) {
        public RouteRequest(Double lat, Double lng, List<Line> items, Weights weights, Integer maxShipments) {
            this(lat, lng, items, weights, maxShipments, null);
        }
    }

    /** Where one location's units come from: they are reserved there. */
    public record Pick(String storeId, String storeName, List<Line> items) {
    }

    public enum ShipmentKind { TRANSFER, DELIVERY }

    /**
     * One courier trip. TRANSFER: from a pick location to the hub. DELIVERY: from the hub to the customer (toId null),
     * carrying the whole order. path: the driving route as [lat, lng] points, start first (straight when estimated).
     */
    public record Shipment(ShipmentKind kind, String fromId, String fromName, String toId, String toName, List<Line> items,
                           double distanceKm, double minutes, double cost, List<double[]> path) {
    }

    /**
     * A whole fulfillment plan. Items from several locations are first gathered at the hub (one of the pick locations),
     * then delivered together. minutes = slowest transfer + hub handling + final delivery; cost in MKD.
     */
    public record Plan(List<Pick> picks, List<Shipment> shipments, String hubId, double minutes, double cost,
                       double storeLoad, double score) {
    }

    /** travelSource: "graphhopper" (road routes on OpenStreetMap) or "estimate" (straight line × road factor). */
    public record RouteResult(Plan best, List<Plan> alternatives, int plansConsidered, String travelSource) {
    }

    // ---- /route/explain: every intermediate result of one routing decision ----

    /** One location checked against one order line. level is null when it doesn't stock the sku. */
    public record StoreCheck(String storeId, String storeName, StockLevel level, boolean open, boolean courierAvailable,
                             boolean ok, String reason) {
    }

    public record LineCheck(String sku, int qty, List<StoreCheck> stores) {
    }

    /** A candidate location's drive to the customer. */
    public record CustomerLeg(String storeId, String storeName, double distanceKm, double minutes, List<double[]> path) {
    }

    /** One way to gather a multi-location plan: everything goes to hubId first. */
    public record HubOption(String hubId, String hubName, double transferMinutes, double handlingMinutes,
                            double deliveryMinutes, double minutes, double cost, double score) {
    }

    /** hubOptions: best first; a single-location plan has one option (itself, no transfer). */
    public record ScoredPlan(Plan plan, List<HubOption> hubOptions) {
    }

    /**
     * problem: why the order can't be routed (then plans is empty). plans: best first, at most 20 of plansConsidered.
     */
    public record Explanation(List<Line> items, double lat, double lng, Weights weights, int maxLocations,
                              double hubHandlingMinutes, List<LineCheck> filters, List<CustomerLeg> legs,
                              int plansConsidered, List<ScoredPlan> plans, String travelSource, String problem) {
    }

    /** RESERVED (confirmed) → PREPARING (picked, transfers to the hub) → DISPATCHED (out for delivery) → DELIVERED. */
    public enum Status { RESERVED, PREPARING, DISPATCHED, DELIVERED, CANCELLED, UNFULFILLABLE }

    public enum PaymentMethod { CARD, CASH_ON_DELIVERY }

    /** CARD: PAID when ordered, REFUNDED if it never ships. CASH_ON_DELIVERY: DUE until delivered, then COLLECTED by the courier, VOID if it never ships. */
    public enum PaymentStatus { PAID, REFUNDED, DUE, COLLECTED, VOID }

    /** One message the customer was sent. */
    public record Notification(Instant at, Status status, String message) {
    }

    /**
     * An order with its stock reserved. reroutes counts how often an event moved it; problem says why it is UNFULFILLABLE.
     * total is what the customer pays (MKD); collectedBy is the location whose courier took the cash.
     */
    public record Order(String id, RouteRequest request, Plan plan, Status status, int reroutes, String travelSource, String problem,
                        PaymentMethod paymentMethod, double total, PaymentStatus payment, String collectedBy,
                        List<Notification> notifications) {
        Order withStatus(Status next) {
            return new Order(id, request, plan, next, reroutes, travelSource, problem, paymentMethod, total, payment, collectedBy, notifications);
        }

        Order rerouted(Plan next, String source) {
            return new Order(id, request, next, Status.RESERVED, reroutes + 1, source, null, paymentMethod, total, payment, collectedBy, notifications);
        }

        Order unfulfillable(String why) {
            return new Order(id, request, plan, Status.UNFULFILLABLE, reroutes, travelSource, why, paymentMethod, total, payment, collectedBy, notifications);
        }

        Order withPayment(PaymentStatus next, String courier) {
            return new Order(id, request, plan, status, reroutes, travelSource, problem, paymentMethod, total, next, courier, notifications);
        }

        /** Sends the customer a message about the current status. */
        Order tell(String message) {
            List<Notification> all = new java.util.ArrayList<>(notifications);
            all.add(new Notification(Instant.now(), status, message));
            return new Order(id, request, plan, status, reroutes, travelSource, problem, paymentMethod, total, payment, collectedBy, List.copyOf(all));
        }

        boolean cash() {
            return paymentMethod == PaymentMethod.CASH_ON_DELIVERY;
        }
    }

    public record StatusRequest(@NotNull Status status) {
    }

    public enum EventType { STORE_CLOSED, COURIER_UNAVAILABLE, STOCK_OUT }

    /** Something changed at a location. sku is required for STOCK_OUT. */
    public record Event(@NotNull EventType type, @NotBlank String storeId, String sku) {
    }

    /** after is null when no plan could be found any more. */
    public record Change(String orderId, Plan before, Plan after, Status status, String problem) {
    }

    public record RerouteResult(Event event, List<Change> changes) {
    }

    /** Cash a courier handed to the company. */
    public record Settlement(String courierId, String courierName, double amount, Instant at) {
    }

    /** owed = cash collected on delivery − cash handed over. */
    public record CourierBalance(String courierId, String courierName, int deliveries, double collected, double settled, double owed) {
    }

    /**
     * Money by payment method, in MKD. codDue: cash orders not delivered yet; codCollected: cash the couriers took;
     * codOwed: what they still have to hand over.
     */
    public record PaymentReport(double cardPaid, int cardOrders, double cardRefunded, double codDue, double codCollected,
                                int codOrders, double codSettled, double codOwed, List<CourierBalance> couriers,
                                List<Settlement> settlements) {
    }

    /** amount: left out = everything the courier owes. */
    public record SettleRequest(@Positive Double amount) {
    }

    /**
     * One delivery on a courier's run. km/minutes: the drive from the previous stop; etaMinutes: from the start of the
     * run, with a handover stop at every earlier customer. path: the road from the previous stop.
     */
    public record Stop(int seq, String orderId, double lat, double lng, List<Line> items, PaymentMethod paymentMethod,
                       double cashToCollect, double km, double minutes, double etaMinutes, List<double[]> path) {
    }

    /**
     * A courier's round trip from its location: packed orders in the fastest order, then back. return*: the drive from
     * the last stop home; backAtMinutes: when the courier is back. km/minutes: all driving, the return included.
     * naiveKm/naiveMinutes: the same round trip with the stops in the order they were placed, for comparison.
     * waiting: packed orders in total (a run takes at most maxStops). travelSource: graphhopper or estimate.
     */
    public record CourierRun(String courierId, String courierName, double lat, double lng, List<Stop> stops,
                             double returnKm, double returnMinutes, List<double[]> returnPath, double backAtMinutes,
                             double km, double minutes, double naiveKm, double naiveMinutes, double cashToCollect,
                             int waiting, int maxStops, double stopMinutes, String travelSource) {
    }
}
