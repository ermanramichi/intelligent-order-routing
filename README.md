# ERMOX · Intelligent Order Routing

Decides where each order ships from: builds whole fulfillment plans, scores them, and picks the lowest score.

A plan picks each line at one location (at most 2 by default). When it picks at more than one, everything is first
gathered at a **hub**, one of the pick locations: the others send a TRANSFER there, the hub repacks (30 min) and one
DELIVERY goes to the customer. Every pick location is tried as the hub and the cheapest one is kept.
Delivery time = slowest transfer + 30 min repacking + final drive; cost = every courier trip.

## Backend (Spring Boot, Java 21)

```sh
cd backend
./mvnw test             # routing tests
./mvnw spring-boot:run  # http://localhost:8080
```

- `GET /api/stores`: locations (warehouses + stores) with coordinates, load and costs
- `GET /api/stock`: storeId → sku → `{sellable, damaged, display, total}`. Only `sellable` units are ever routed.
- `POST /api/route`: preview the best plan for an order (reserves nothing)
- `POST /api/route/explain`: the same decision with every intermediate step (filter result per location and line,
  drive to the customer, top 20 plans with each hub option); used by the step-by-step page
- `POST /api/orders`: route and reserve the order's units in one step (no double-selling). `GET /api/orders` lists them
- `POST /api/orders/{id}/status` `{"status": ...}`: `RESERVED` (confirmed) → `PREPARING` (stock leaves the shelf, transfers
  drive to the hub) → `DISPATCHED` (out for delivery) → `DELIVERED`; `RESERVED` → `CANCELLED` releases the stock.
  Every step adds a customer message to the order's `notifications`
- Payment: `"payment": "CARD" | "CASH_ON_DELIVERY"` on `POST /api/orders` (default CARD). `total` is the shelf price (`GET /api/prices`, MKD).
  Card is `PAID` at once and `REFUNDED` if the order never ships; cash is `DUE` until delivered, then `COLLECTED` by the
  courier of the delivering location (the hub), who owes it to the company until it is handed over
- `GET /api/couriers/{storeId}/run`: that location courier's next run: its packed (`PREPARING`) orders, at most 10, in
  the order with the shortest round trip on real roads (out, every stop, back to the location; exact search over every
  order, Held-Karp), the ETA of each stop (3 min per handover), when the courier is back and, for comparison, the same
  round trip with the stops in the order they were placed. Changes nothing.
  `POST /api/couriers/{storeId}/run` sends the courier out: every order on it becomes `DISPATCHED` and each customer is told
  their stop number and ETA; deliver them with `/orders/{id}/status`
- `GET /api/payments`: card vs cash totals and, per courier, cash collected, handed over and still owed.
  `POST /api/couriers/{storeId}/settle` `{"amount": 20000}` records cash handed over (no amount = everything owed)
- `POST /api/reroute` `{"type": "STORE_CLOSED" | "COURIER_UNAVAILABLE" | "STOCK_OUT", "storeId": "ST-CENTAR", "sku": "TV-55"}`:
  applies the event and reroutes every reserved order it hits (orders already preparing or out are left alone; `sku` only for STOCK_OUT)
- `POST /api/reset`: back to the seed data, no orders

```sh
curl -X POST localhost:8080/api/route -H 'Content-Type: application/json' \
  -d '{"lat":41.9981,"lng":21.4254,"items":[{"sku":"TV-55","qty":1},{"sku":"HDMI-2M","qty":1}]}'
```

Optional fields: `weights` (`timePerMin`, `costPerMkd`, `perExtraShipment`, `storeLoad`; defaults 1, 0.016, 15, 10)
and `maxShipments` (most pick locations, default 2). Returns `best`, up to 5 `alternatives` and `plansConsidered`.
A plan has `picks` (location → items), `shipments` (TRANSFERs to the hub, then the DELIVERY), `hubId`, `minutes`, `cost`, `score`.
422 with a `message` when no open location can fill the order.
Stock per location: `sellable`, `damaged`, `display`, `reserved`; routing uses `available` = sellable − reserved.

### Road routing (GraphHopper)

Driving distance, time and the road path from each candidate location to the customer come from
[GraphHopper](https://github.com/graphhopper/graphhopper) (car profile), embedded in the backend and running on an
OpenStreetMap extract of North Macedonia. Download the map once (about 30 MB, not in git):

```sh
cd backend
mkdir -p data && curl -L -o data/macedonia-latest.osm.pbf https://download.geofabrik.de/europe/macedonia-latest.osm.pbf
```

The first start builds the road graph into `data/graph-cache-mk` (a few seconds); later starts load it in under a second.
Delete `data/graph-cache-mk` after downloading a newer map. To route another country, point `routing.osm-file` and
`routing.graph-cache` (in `application.properties`) at its Geofabrik extract and a new cache folder. Without the map, or for a point off the map, it falls back to a
straight-line estimate (×1.3 road factor at 30 km/h). Responses say which one in `travelSource`
(`graphhopper` or `estimate`), and each shipment carries its route as `path` (`[lat, lng]` points).

Seed data (10 locations in North Macedonia: warehouses in Skopje and Bitola, stores in Skopje, Tetovo, Kumanovo,
Štip, Ohrid, Prilep and Strumica; 9 SKUs, `CONSOLE` only at Skopje Aerodrom so it always needs a transfer; every courier costs the same, 200 MKD pickup fee + 15 MKD per km, so cost follows the kilometres driven) is in `backend/src/main/java/com/ior/routing/SeedData.java`.

## Deploy (one server)

```sh
./build.sh   # builds Angular into the Spring Boot jar and downloads the road map
./start.sh   # serves the app and the API (under /api) on $PORT, default 8080
```

Needs Java 21, Node 20.19+ and curl. Everything (orders, payments) lives in memory: run one instance that stays on,
not one that scales to zero, or the demo state resets.

## Frontend (Angular 21 + spartan/ui + Leaflet)

```sh
cd frontend
npm install
npx ng serve   # http://localhost:4200, proxies /api to the backend on :8080
npx ng test    # helper tests
```

Click the map to place the customer, set item quantities, press **Route order** (or **Random order**).
The order walks the pipeline on the map and in the side panel: preview (`/api/route`), then a real reservation
(`/api/orders`). It stops before Track: use **Disrupt** (close a store, drop a courier, stock-out) to watch reserved
orders reroute live, then **Prepare and dispatch**. Choose **Card** or **Cash on delivery** before routing; **Customer messages** shows what the customer was told at each step. Delivery doc and notify are simulated until the n8n flows exist.
**Reset demo** restores the seed data. Split orders drive their transfers first (amber), pause at the hub, then deliver (blue).

**Data & routing steps** (`/explain`) shows all seeded locations and stock, and walks one routing decision step by
step (order, filters, drives, candidate plans, hub, scores, winner, next) with **Continue** / **Previous** or the arrow
keys. Pick a scenario or click the map to move the customer. It reserves nothing.

**Couriers** (`/couriers`) plans a courier's run: pick a location, **Add 6 demo orders** around it (placed and packed;
routing may send a few to a nearer location), see the fastest stop order against the order-placed one, then **Start run**
to drive and deliver every stop on the map.

**Payments** (`/payments`) shows what was paid by card and by cash on delivery, how much cash each courier collected and
still owes, with a button to record what a courier hands over, and every order's status and last customer message.

UI components are spartan/ui helm components generated into `frontend/libs/ui`
(add more with `npx ng g @spartan-ng/cli:ui <name>`). Map tiles come from OpenStreetMap; routes on the map are the real road paths from GraphHopper.
