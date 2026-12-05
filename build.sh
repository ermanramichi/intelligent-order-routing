#!/bin/sh
# Builds one deployable server: the Angular app goes inside the Spring Boot jar. Run from the project root.
set -e
cd "$(dirname "$0")"
(cd frontend && npm ci && npx ng build)
rm -rf backend/src/main/resources/static
cp -R frontend/dist/frontend/browser backend/src/main/resources/static
# The road map for GraphHopper (about 30 MB, not in git). Without it, routing falls back to straight-line estimates.
mkdir -p backend/data
[ -f backend/data/macedonia-latest.osm.pbf ] || curl -fL -o backend/data/macedonia-latest.osm.pbf \
  https://download.geofabrik.de/europe/macedonia-latest.osm.pbf
(cd backend && ./mvnw -q -DskipTests package)
