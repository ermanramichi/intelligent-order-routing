package com.ior.routing;

import com.fasterxml.jackson.annotation.JsonProperty;

/**
 * Units of one SKU at one location, by status. Only sellable units can be routed to customers.
 * reserved: sellable units already promised to orders that haven't left the building yet.
 */
public record StockLevel(int sellable, int damaged, int display, int reserved) {
    public StockLevel(int sellable, int damaged, int display) {
        this(sellable, damaged, display, 0);
    }

    public static StockLevel sellableOnly(int sellable) {
        return new StockLevel(sellable, 0, 0, 0);
    }

    /** Sellable units no order has claimed yet: the only units routing may use. */
    @JsonProperty
    public int available() {
        return sellable - reserved;
    }

    @JsonProperty
    public int total() {
        return sellable + damaged + display;
    }
}
