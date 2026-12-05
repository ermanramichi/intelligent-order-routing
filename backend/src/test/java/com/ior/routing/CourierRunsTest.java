package com.ior.routing;

import com.ior.routing.Api.CourierRun;
import com.ior.routing.Api.Line;
import com.ior.routing.Api.Order;
import com.ior.routing.Api.RouteRequest;
import com.ior.routing.Api.Status;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.util.Random;

import static com.ior.routing.RoutingServiceTest.LAT;
import static com.ior.routing.RoutingServiceTest.LNG;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class CourierRunsTest {

    @Test
    void theLastStopIsTheOneNearestHome() {
        double[] x = {0, 3, 1, -1}; // depot at 0; customers at 3, 1 and -1 km on one road
        double[][] t = new double[4][4];
        for (int a = 0; a < 4; a++) for (int b = 0; b < 4; b++) t[a][b] = Math.abs(x[a] - x[b]);
        int[] order = CourierRuns.fastestOrder(t);
        assertEquals(8, CourierRuns.drive(t, order)); // out to 3, back past home to -1, home: 3 + 4 + 1
        assertTrue(order[2] == 3 || order[0] == 3, "the -1 km customer is first or last: " + java.util.Arrays.toString(order));
    }

    @Test
    void matchesBruteForceOnRandomOneWayTimes() {
        Random r = new Random(7);
        for (int round = 0; round < 30; round++) {
            int n = 1 + r.nextInt(7);
            double[][] t = new double[n + 1][n + 1];
            for (int a = 0; a <= n; a++) for (int b = 0; b <= n; b++) if (a != b) t[a][b] = 1 + r.nextInt(60);
            double best = brute(t, new int[n], new boolean[n + 1], 0);
            assertEquals(best, CourierRuns.drive(t, CourierRuns.fastestOrder(t)), 1e-9);
        }
    }

    private static double brute(double[][] t, int[] order, boolean[] used, int i) {
        if (i == order.length) return CourierRuns.drive(t, order);
        double best = Double.POSITIVE_INFINITY;
        for (int k = 1; k < used.length; k++) {
            if (used[k]) continue;
            used[k] = true;
            order[i] = k;
            best = Math.min(best, brute(t, order, used, i + 1));
            used[k] = false;
        }
        return best;
    }

    @Test
    void aRunDispatchesThePackedOrdersAndTellsEachCustomerTheirStop() {
        Inventory inv = RoutingServiceTest.fixture();
        OrderService orders = new OrderService(inv, new RoutingService(inv, TravelTimes.estimateOnly()), RoutingServiceTest::fixture);
        for (double d : new double[]{-0.03, -0.01, -0.02}) { // south of every store; the order placed first is the farthest
            Order o = orders.place(new RouteRequest(LAT + d, LNG, List.of(new Line("HDMI-2M", 1)), null, null));
            orders.setStatus(o.id(), Status.PREPARING);
        }
        orders.place(new RouteRequest(LAT, LNG, List.of(new Line("HDMI-2M", 1)), null, null)); // not packed yet: stays
        String hub = orders.all().getFirst().plan().hubId();
        assertTrue(orders.all().stream().limit(3).allMatch(o -> o.plan().hubId().equals(hub)));

        CourierRun plan = orders.planRun(hub);
        List<String> seq = plan.stops().stream().map(Api.Stop::orderId).toList();
        assertTrue(seq.equals(List.of("ORD-2", "ORD-3", "ORD-1")) || seq.equals(List.of("ORD-1", "ORD-3", "ORD-2")), seq.toString()); // along the road, either way round
        assertTrue(plan.minutes() < plan.naiveMinutes(), plan.minutes() + " vs " + plan.naiveMinutes());
        Api.Stop lastStop = plan.stops().getLast();
        assertEquals(lastStop.etaMinutes() + CourierRuns.STOP_MIN + plan.returnMinutes(), plan.backAtMinutes(), 0.01);
        assertTrue(plan.returnKm() > 0);

        orders.startRun(hub);
        Order last = orders.all().getFirst();
        assertEquals(Status.DISPATCHED, last.status());
        assertTrue(last.notifications().getLast().message().contains("stop 3 of 3"), last.notifications().getLast().message());
        assertEquals(Status.RESERVED, orders.all().getLast().status());
        assertThrows(ResponseStatusException.class, () -> orders.startRun(hub)); // nothing packed left
    }
}
