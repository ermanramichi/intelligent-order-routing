package com.ior.routing;

import org.springframework.context.annotation.Configuration;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.method.HandlerTypePredicate;
import org.springframework.web.servlet.config.annotation.PathMatchConfigurer;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * One server for everything: the API under /api, the built Angular app (copied into static/ by build.sh) everywhere else.
 */
@Configuration
public class WebConfig implements WebMvcConfigurer {

    @Override
    public void configurePathMatch(PathMatchConfigurer c) {
        c.addPathPrefix("/api", HandlerTypePredicate.forAnnotation(RestController.class));
    }

    /** Angular's own pages (/explain, /couriers, …) load index.html; the app's router shows the page. */
    @Controller
    static class Spa {
        @GetMapping("/{page:[a-z-]+}")
        String page() {
            return "forward:/index.html";
        }
    }
}
