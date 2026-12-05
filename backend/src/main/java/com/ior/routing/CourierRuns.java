package com.ior.routing;

import com.ior.routing.Api.CourierRun;
import com.ior.routing.Api.Order;
import com.ior.routing.Api.Stop;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * Plans one courier's delivery run: it leaves its location with the packed orders, visits every customer and drives
 * back, in the order with the shortest total drive time (the drive back counts, so the last stop is one near home).
 */
final class CourierRuns {
    // shortcut: exact search is 2^n·n² steps, instant up to ~15 stops; a courier run is capped at 10 (one vehicle load).
    static final int MAX_STOPS = 10;
    static final double STOP_MIN = 3; // park, hand over, take the cash

    private CourierRuns() {
    }

    /** waiting: packed orders delivered from this location, oldest first; the first MAX_STOPS go on this run. */
    static CourierRun plan(TravelTimes travel, Store from, List<Order> waiting) {
        List<Order> load = waiting.subList(0, Math.min(MAX_STOPS, waiting.size()));
        int n = load.size();
        // point 0 is the courier's location, point i is the customer of load[i-1]
        double[][] pts = new double[n + 1][];
        pts[0] = new double[]{from.lat(), from.lng()};
        for (int i = 0; i < n; i++) pts[i + 1] = new double[]{load.get(i).request().lat(), load.get(i).request().lng()};
        TravelTimes.Leg[][] legs = new TravelTimes.Leg[n + 1][n + 1];
        double[][] minutes = new double[n + 1][n + 1];
        for (int a = 0; a <= n; a++) {
            for (int b = 0; b <= n; b++) {
                if (a == b) continue;
                legs[a][b] = travel.between(pts[a][0], pts[a][1], pts[b][0], pts[b][1]);
                minutes[a][b] = legs[a][b].minutes();
            }
        }

        int[] best = fastestOrder(minutes);
        int[] placed = new int[n];
        for (int i = 0; i < n; i++) placed[i] = i + 1;

        List<Stop> stops = new ArrayList<>();
        int prev = 0;
        double eta = 0, km = 0, cash = 0;
        for (int i = 0; i < n; i++) {
            int at = best[i];
            Order o = load.get(at - 1);
            TravelTimes.Leg leg = legs[prev][at];
            eta += (i > 0 ? STOP_MIN : 0) + leg.minutes();
            km += leg.km();
            double due = o.cash() ? o.total() : 0;
            cash += due;
            stops.add(new Stop(i + 1, o.id(), pts[at][0], pts[at][1], o.request().items(), o.paymentMethod(), due,
                    leg.km(), leg.minutes(), round(eta), leg.path()));
            prev = at;
        }
        TravelTimes.Leg back = n == 0 ? new TravelTimes.Leg(0, 0, List.of()) : legs[prev][0];
        double backAt = n == 0 ? 0 : eta + STOP_MIN + back.minutes();
        return new CourierRun(from.id(), from.name(), from.lat(), from.lng(), stops, back.km(), back.minutes(), back.path(),
                round(backAt), round(km + back.km()), round(drive(minutes, best)),
                round(drive(km(legs), placed)), round(drive(minutes, placed)), cash, waiting.size(), MAX_STOPS, STOP_MIN,
                travel.roads() ? "graphhopper" : "estimate");
    }

    /**
     * The visiting order (point indexes 1..n) with the least total time from point 0 and back, by Held-Karp dynamic programming:
     * exact, unlike nearest-neighbour, which is often 10–25% longer.
     */
    static int[] fastestOrder(double[][] t) {
        int n = t.length - 1;
        if (n <= 0) return new int[0];
        int full = 1 << n;
        double[][] cost = new double[full][n]; // cost[visited][last]: best time to visit that set, ending at last
        int[][] before = new int[full][n];
        for (double[] row : cost) Arrays.fill(row, Double.POSITIVE_INFINITY);
        for (int j = 0; j < n; j++) cost[1 << j][j] = t[0][j + 1];
        for (int mask = 1; mask < full; mask++) {
            for (int j = 0; j < n; j++) {
                if ((mask & 1 << j) == 0 || cost[mask][j] == Double.POSITIVE_INFINITY) continue;
                for (int k = 0; k < n; k++) {
                    if ((mask & 1 << k) != 0) continue;
                    double c = cost[mask][j] + t[j + 1][k + 1];
                    if (c < cost[mask | 1 << k][k]) {
                        cost[mask | 1 << k][k] = c;
                        before[mask | 1 << k][k] = j;
                    }
                }
            }
        }
        int last = 0;
        for (int j = 1; j < n; j++) if (cost[full - 1][j] + t[j + 1][0] < cost[full - 1][last] + t[last + 1][0]) last = j;
        int[] order = new int[n];
        for (int mask = full - 1, i = n - 1; i >= 0; i--) {
            order[i] = last + 1;
            int p = before[mask][last];
            mask &= ~(1 << last);
            last = p;
        }
        return order;
    }

    /** Total of t along the order, from point 0 and back to it. */
    static double drive(double[][] t, int[] order) {
        double sum = 0;
        int prev = 0;
        for (int at : order) {
            sum += t[prev][at];
            prev = at;
        }
        return sum + t[prev][0];
    }

    private static double[][] km(TravelTimes.Leg[][] legs) {
        double[][] out = new double[legs.length][legs.length];
        for (int a = 0; a < legs.length; a++) for (int b = 0; b < legs.length; b++) if (a != b) out[a][b] = legs[a][b].km();
        return out;
    }

    private static double round(double v) {
        return Math.round(v * 100) / 100.0;
    }
}
