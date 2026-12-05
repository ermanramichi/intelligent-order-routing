package com.ior.routing;

import com.graphhopper.GHRequest;
import com.graphhopper.GHResponse;
import com.graphhopper.GraphHopper;
import com.graphhopper.ResponsePath;
import com.graphhopper.config.CHProfile;
import com.graphhopper.config.Profile;
import com.graphhopper.util.GHUtility;
import com.graphhopper.util.Parameters;
import com.graphhopper.util.PointList;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Driving distance, time and road geometry from each location to the customer.
 * Uses GraphHopper (car profile) in-process on an OpenStreetMap extract. Without the map file, or when a point
 * can't be snapped to a road, it falls back to a straight-line estimate so the demo never stops.
 */
@Component
public class TravelTimes implements DisposableBean {
    static final double ROAD_FACTOR = 1.3;   // roads are longer than a straight line
    static final double SPEED_KMH = 30.0;    // average city driving speed
    private static final Logger log = LoggerFactory.getLogger(TravelTimes.class);

    /** path: [lat, lng] points along the road, store first. */
    public record Leg(double km, double minutes, List<double[]> path) {
    }

    /** source: "graphhopper" when every leg is a real road route, else "estimate". */
    public record Legs(Map<String, Leg> byStore, String source) {
    }

    private final GraphHopper hopper; // null: estimates only
    // Store-to-store routes never change while the app runs: at most locations² entries.
    private final Map<String, Leg> betweenStores = new ConcurrentHashMap<>();

    public TravelTimes(@Value("${routing.osm-file:}") String osmFile,
                       @Value("${routing.graph-cache:data/graph-cache-mk}") String graphCache) {
        this.hopper = load(osmFile, graphCache);
    }

    public static TravelTimes estimateOnly() {
        return new TravelTimes("", "");
    }

    private static GraphHopper load(String osmFile, String graphCache) {
        if (osmFile == null || osmFile.isBlank() || !Files.exists(Path.of(osmFile))) {
            log.warn("No OSM file at '{}': using straight-line estimates. See README to download the map.", osmFile);
            return null;
        }
        GraphHopper gh = new GraphHopper();
        gh.setOSMFile(osmFile);
        gh.setGraphHopperLocation(graphCache);
        gh.setEncodedValuesString("car_access, car_average_speed, road_access");
        gh.setProfiles(new Profile("car").setCustomModel(GHUtility.loadCustomModelFromJar("car.json")));
        gh.getCHPreparationHandler().setCHProfiles(new CHProfile("car")); // fast "speed mode" queries
        long start = System.currentTimeMillis();
        gh.importOrLoad(); // the first start builds the road graph (can take a minute), later starts load it
        log.info("GraphHopper road graph ready from {} in {} ms", osmFile, System.currentTimeMillis() - start);
        return gh;
    }

    public Legs legs(Collection<Store> stores, double lat, double lng) {
        Map<String, Leg> out = new HashMap<>();
        boolean allRoad = hopper != null;
        for (Store s : stores) {
            Leg leg = hopper == null ? null : drive(s.lat(), s.lng(), lat, lng);
            if (leg == null) {
                allRoad = false;
                leg = estimate(s.lat(), s.lng(), lat, lng);
            }
            out.put(s.id(), leg);
        }
        return new Legs(out, allRoad ? "graphhopper" : "estimate");
    }

    /** The drive from one location to another, e.g. a transfer to the hub. */
    public Leg between(Store from, Store to) {
        return betweenStores.computeIfAbsent(from.id() + ">" + to.id(), k -> {
            Leg leg = hopper == null ? null : drive(from.lat(), from.lng(), to.lat(), to.lng());
            return leg != null ? leg : estimate(from.lat(), from.lng(), to.lat(), to.lng());
        });
    }

    /** The drive between any two points, e.g. one customer to the next on a courier's run. Not cached. */
    public Leg between(double fromLat, double fromLng, double toLat, double toLng) {
        Leg leg = hopper == null ? null : drive(fromLat, fromLng, toLat, toLng);
        return leg != null ? leg : estimate(fromLat, fromLng, toLat, toLng);
    }

    /** Whether real road routes are available (else every leg is an estimate). */
    public boolean roads() {
        return hopper != null;
    }

    /** null when GraphHopper finds no route, e.g. a point outside the map. */
    private Leg drive(double fromLat, double fromLng, double lat, double lng) {
        GHRequest req = new GHRequest(fromLat, fromLng, lat, lng).setProfile("car");
        req.getHints().putObject(Parameters.Routing.INSTRUCTIONS, false);
        GHResponse rsp = hopper.route(req);
        if (rsp.hasErrors()) {
            log.debug("No road route from {},{}: {}", fromLat, fromLng, rsp.getErrors());
            return null;
        }
        ResponsePath best = rsp.getBest();
        PointList points = best.getPoints();
        List<double[]> path = new ArrayList<>(points.size());
        for (int i = 0; i < points.size(); i++) path.add(new double[]{round5(points.getLat(i)), round5(points.getLon(i))});
        return new Leg(round(best.getDistance() / 1000), round(best.getTime() / 60000.0), path);
    }

    static Leg estimate(double fromLat, double fromLng, double lat, double lng) {
        double km = haversineKm(fromLat, fromLng, lat, lng) * ROAD_FACTOR;
        return new Leg(round(km), round(km / SPEED_KMH * 60), List.of(new double[]{fromLat, fromLng}, new double[]{lat, lng}));
    }

    static double haversineKm(double lat1, double lng1, double lat2, double lng2) {
        double dLat = Math.toRadians(lat2 - lat1), dLng = Math.toRadians(lng2 - lng1);
        double a = Math.pow(Math.sin(dLat / 2), 2)
                + Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2)) * Math.pow(Math.sin(dLng / 2), 2);
        return 6371 * 2 * Math.asin(Math.sqrt(a));
    }

    private static double round(double v) {
        return Math.round(v * 100) / 100.0;
    }

    private static double round5(double v) {
        return Math.round(v * 1e5) / 1e5;
    }

    @Override
    public void destroy() {
        if (hopper != null) hopper.close();
    }
}
