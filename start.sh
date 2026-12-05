#!/bin/sh
# Starts the built server on $PORT (default 8080). The first start builds the road graph from the map (a few seconds).
cd "$(dirname "$0")/backend"
exec java -jar target/routing-*.jar
