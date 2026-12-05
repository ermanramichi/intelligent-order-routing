package com.ior.routing;

import com.ior.routing.Api.CourierRun;
import com.ior.routing.Api.Event;
import com.ior.routing.Api.Explanation;
import com.ior.routing.Api.Order;
import com.ior.routing.Api.PaymentReport;
import com.ior.routing.Api.SettleRequest;
import com.ior.routing.Api.RerouteResult;
import com.ior.routing.Api.RouteRequest;
import com.ior.routing.Api.RouteResult;
import com.ior.routing.Api.StatusRequest;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

@RestController
public class RouteController {
    private final Inventory inventory;
    private final RoutingService routing;
    private final OrderService orders;

    public RouteController(Inventory inventory, RoutingService routing, OrderService orders) {
        this.inventory = inventory;
        this.routing = routing;
        this.orders = orders;
    }

    @GetMapping("/stores")
    public List<Store> stores() {
        return inventory.stores();
    }

    @GetMapping("/stock")
    public Map<String, Map<String, StockLevel>> stock() {
        return inventory.stock();
    }

    /** Preview only: picks a plan, reserves nothing. */
    @PostMapping("/route")
    public RouteResult route(@Valid @RequestBody RouteRequest req) {
        return routing.route(req);
    }

    /** Every intermediate step of the routing decision, for the step-by-step page. Reserves nothing. */
    @PostMapping("/route/explain")
    public Explanation explain(@Valid @RequestBody RouteRequest req) {
        return routing.explain(req);
    }

    /** Routes the order and reserves its stock. */
    @PostMapping("/orders")
    public Order place(@Valid @RequestBody RouteRequest req) {
        return orders.place(req);
    }

    @GetMapping("/orders")
    public List<Order> orders() {
        return orders.all();
    }

    @PostMapping("/orders/{id}/status")
    public Order setStatus(@PathVariable String id, @Valid @RequestBody StatusRequest req) {
        return orders.setStatus(id, req.status());
    }

    /** An event at a location (closed, no courier, stock-out): reroutes every reserved order it hits. */
    @PostMapping("/reroute")
    public RerouteResult reroute(@Valid @RequestBody Event event) {
        return orders.reroute(event);
    }

    /** Shelf price per SKU in MKD. */
    @GetMapping("/prices")
    public Map<String, Double> prices() {
        return SeedData.PRICES;
    }

    /** Card vs cash on delivery, and what each courier still owes from the cash it collected. */
    @GetMapping("/payments")
    public PaymentReport payments() {
        return orders.payments();
    }

    /** A courier hands over cash; no body or no amount = everything it owes. */
    @PostMapping("/couriers/{storeId}/settle")
    public PaymentReport settle(@PathVariable String storeId, @Valid @RequestBody(required = false) SettleRequest req) {
        return orders.settle(storeId, req == null ? null : req.amount());
    }

    /** The courier's next run: packed orders delivered from this location, in the fastest order. Reserves nothing. */
    @GetMapping("/couriers/{storeId}/run")
    public CourierRun planRun(@PathVariable String storeId) {
        return orders.planRun(storeId);
    }

    /** Sends the courier out on that run: its orders become DISPATCHED; deliver each with /orders/{id}/status. */
    @PostMapping("/couriers/{storeId}/run")
    public CourierRun startRun(@PathVariable String storeId) {
        return orders.startRun(storeId);
    }

    @PostMapping("/reset")
    public void reset() {
        orders.reset();
    }
}
