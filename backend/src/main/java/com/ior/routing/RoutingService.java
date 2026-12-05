package com.ior.routing;

import com.ior.routing.Api.CustomerLeg;
import com.ior.routing.Api.Explanation;
import com.ior.routing.Api.HubOption;
import com.ior.routing.Api.Line;
import com.ior.routing.Api.LineCheck;
import com.ior.routing.Api.Pick;
import com.ior.routing.Api.Plan;
import com.ior.routing.Api.RouteRequest;
import com.ior.routing.Api.RouteResult;
import com.ior.routing.Api.ScoredPlan;
import com.ior.routing.Api.Shipment;
import com.ior.routing.Api.ShipmentKind;
import com.ior.routing.Api.StoreCheck;
import com.ior.routing.Api.Weights;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Builds whole fulfillment plans for an order and picks the one with the lowest score.
 * A plan picks each line at one location; when that is more than one location, everything is first gathered at a
 * hub (one of those locations) and then delivered to the customer as one parcel.
 */
@Service
public class RoutingService {
    static final int DEFAULT_MAX_LOCATIONS = 2;
    static final double HUB_HANDLING_MIN = 30; // unpack the transfers and repack one parcel at the hub
    static final int EXPLAIN_MAX_PLANS = 20;

    private final Inventory inventory;
    private final TravelTimes travel;

    public RoutingService(Inventory inventory, TravelTimes travel) {
        this.inventory = inventory;
        this.travel = travel;
    }

    TravelTimes travel() {
        return travel;
    }

    public RouteResult route(RouteRequest req) {
        Explanation x = explain(req);
        if (x.problem() != null) throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_CONTENT, x.problem());
        List<Plan> plans = x.plans().stream().map(ScoredPlan::plan).toList();
        return new RouteResult(plans.getFirst(), plans.subList(1, Math.min(6, plans.size())), x.plansConsidered(), x.travelSource());
    }

    /** The whole decision with every intermediate result. Changes nothing. */
    public Explanation explain(RouteRequest req) {
        Weights w = req.weights() == null ? Weights.DEFAULT : req.weights().orDefault();
        int maxLocations = req.maxShipments() == null ? DEFAULT_MAX_LOCATIONS : Math.max(1, req.maxShipments());
        List<Line> lines = mergeBySku(req.items());

        // 1. Hard filters: location open, courier free, enough available stock for the whole line
        //    (sellable and not reserved; damaged and display units never ship).
        List<LineCheck> filters = new ArrayList<>();
        List<List<Store>> options = new ArrayList<>();
        String problem = null;
        for (Line line : lines) {
            List<StoreCheck> checks = inventory.stores().stream().map(s -> check(s, line)).toList();
            filters.add(new LineCheck(line.sku(), line.qty(), checks));
            Set<String> ok = checks.stream().filter(StoreCheck::ok).map(StoreCheck::storeId).collect(Collectors.toSet());
            options.add(inventory.stores().stream().filter(s -> ok.contains(s.id())).toList());
            if (ok.isEmpty() && problem == null) problem = "No open location has " + line.qty() + " available x " + line.sku();
        }
        if (problem != null) {
            return new Explanation(lines, req.lat(), req.lng(), w, maxLocations, HUB_HANDLING_MIN, filters, List.of(), 0, List.of(), "estimate", problem);
        }

        // 2. One drive-time lookup from every candidate location to the customer; every plan reuses it.
        List<Store> candidates = options.stream().flatMap(List::stream).distinct().toList();
        TravelTimes.Legs legs = travel.legs(candidates, req.lat(), req.lng());
        List<CustomerLeg> customerLegs = candidates.stream().map(s -> {
            TravelTimes.Leg l = legs.byStore().get(s.id());
            return new CustomerLeg(s.id(), s.name(), l.km(), l.minutes(), l.path());
        }).sorted(Comparator.comparingDouble(CustomerLeg::minutes)).toList();

        // 3–5. Every way to pick the lines, each gathered at its best hub, scored.
        List<ScoredPlan> plans = new ArrayList<>();
        // shortcut: brute force over line->store assignments, fine for a handful of lines and ~10 locations; upgrade to a heuristic for big baskets.
        enumerate(0, lines, options, new LinkedHashMap<>(), maxLocations, legs.byStore(), w, plans);
        if (plans.isEmpty()) problem = "Order needs more than " + maxLocations + " locations";
        plans.sort(Comparator.comparingDouble((ScoredPlan p) -> p.plan().score()).thenComparingInt(p -> p.plan().picks().size()));
        return new Explanation(lines, req.lat(), req.lng(), w, maxLocations, HUB_HANDLING_MIN, filters, customerLegs,
                plans.size(), List.copyOf(plans.subList(0, Math.min(EXPLAIN_MAX_PLANS, plans.size()))), legs.source(), problem);
    }

    private StoreCheck check(Store s, Line line) {
        StockLevel level = inventory.stock().getOrDefault(s.id(), Map.of()).get(line.sku());
        int available = level == null ? 0 : level.available();
        String reason;
        if (!s.open()) reason = "closed";
        else if (!s.courierAvailable()) reason = "no courier";
        else if (available < line.qty()) reason = available == 0 ? "none available" : "only " + available + " available";
        else reason = null;
        return new StoreCheck(s.id(), s.name(), level, s.open(), s.courierAvailable(), reason == null,
                reason == null ? available + " available" : reason);
    }

    private void enumerate(int i, List<Line> lines, List<List<Store>> options, LinkedHashMap<Store, List<Line>> chosen,
                           int maxLocations, Map<String, TravelTimes.Leg> legs, Weights w, List<ScoredPlan> out) {
        if (i == lines.size()) {
            out.add(score(chosen, legs, w));
            return;
        }
        for (Store s : options.get(i)) {
            boolean isNew = !chosen.containsKey(s);
            if (isNew && chosen.size() == maxLocations) continue;
            chosen.computeIfAbsent(s, k -> new ArrayList<>()).add(lines.get(i));
            enumerate(i + 1, lines, options, chosen, maxLocations, legs, w, out);
            if (isNew) chosen.remove(s);
            else chosen.get(s).removeLast();
        }
    }

    /** Tries every pick location as the hub and keeps the cheapest; the others become hub options. */
    private ScoredPlan score(Map<Store, List<Line>> chosen, Map<String, TravelTimes.Leg> toCustomer, Weights w) {
        List<Pick> picks = chosen.entrySet().stream()
                .map(e -> new Pick(e.getKey().id(), e.getKey().name(), List.copyOf(e.getValue()))).toList();
        List<Line> all = chosen.values().stream().flatMap(List::stream).toList();
        double load = chosen.keySet().stream().mapToDouble(Store::load).sum();
        int transfers = chosen.size() - 1;
        double handling = transfers > 0 ? HUB_HANDLING_MIN : 0;

        Plan best = null;
        List<HubOption> hubOptions = new ArrayList<>();
        for (Store hub : chosen.keySet()) {
            List<Shipment> shipments = new ArrayList<>();
            double transferMin = 0, cost = 0;
            for (var e : chosen.entrySet()) {
                Store from = e.getKey();
                if (from.equals(hub)) continue;
                TravelTimes.Leg t = travel.between(from, hub);
                double mkd = from.baseCost() + from.costPerKm() * t.km();
                shipments.add(new Shipment(ShipmentKind.TRANSFER, from.id(), from.name(), hub.id(), hub.name(),
                        List.copyOf(e.getValue()), t.km(), t.minutes(), round(mkd), t.path()));
                transferMin = Math.max(transferMin, t.minutes()); // transfers drive at the same time
                cost += mkd;
            }
            TravelTimes.Leg d = toCustomer.get(hub.id());
            double deliveryMkd = hub.baseCost() + hub.costPerKm() * d.km();
            shipments.add(new Shipment(ShipmentKind.DELIVERY, hub.id(), hub.name(), null, "Customer", all,
                    d.km(), d.minutes(), round(deliveryMkd), d.path()));
            cost += deliveryMkd;
            double minutes = transferMin + handling + d.minutes();
            double score = w.timePerMin() * minutes + w.costPerMkd() * cost + w.perExtraShipment() * transfers + w.storeLoad() * load;
            Plan plan = new Plan(picks, shipments, hub.id(), round(minutes), round(cost), round(load), round(score));
            hubOptions.add(new HubOption(hub.id(), hub.name(), round(transferMin), handling, d.minutes(), plan.minutes(), plan.cost(), plan.score()));
            if (best == null || plan.score() < best.score()) best = plan;
        }
        hubOptions.sort(Comparator.comparingDouble(HubOption::score));
        return new ScoredPlan(best, hubOptions);
    }

    static List<Line> mergeBySku(List<Line> items) {
        Map<String, Integer> qty = new LinkedHashMap<>();
        items.forEach(l -> qty.merge(l.sku(), l.qty(), Integer::sum));
        return qty.entrySet().stream().map(e -> new Line(e.getKey(), e.getValue())).toList();
    }

    private static double round(double v) {
        return Math.round(v * 100) / 100.0;
    }
}
