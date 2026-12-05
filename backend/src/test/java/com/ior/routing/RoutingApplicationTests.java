package com.ior.routing;

import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;

// No map here, so the context starts fast; TravelTimesTest covers real routing.
@SpringBootTest(properties = "routing.osm-file=")
class RoutingApplicationTests {

	@Test
	void contextLoads() {
	}

}
