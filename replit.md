# ERMOX on Replit

## Stack
- Angular 21 frontend in `frontend/`, using npm.
- Spring Boot backend in `backend/`, using Java 21 and the Maven wrapper.
- Node.js 22 is configured to satisfy all frontend dependency engine requirements.
- Keep the imported project structure and stack.

## Run
Click **Run** to launch the **Start application** workflow:

```sh
sh build.sh && PORT=5000 sh start.sh
```

The build installs frontend dependencies, compiles Angular into Spring Boot's static resources, downloads the North Macedonia road map if absent, and packages the backend. The single server serves the frontend and relative `/api` endpoints on port 5000, forwarded to the preview. Angular analytics is disabled so builds do not ask interactive questions.

The first build needs network access for npm, Maven, and the Geofabrik map download. Later starts reuse the road graph in `backend/data/`. Map data, generated graph files, compiled assets, and build outputs are excluded from Git by the imported ignore rules.

No API keys or external database are required. OpenStreetMap tiles need an internet connection.

## Checks
```sh
cd backend && ./mvnw test
cd frontend && npm test -- --watch=false
```

Run each command from the project root (or return there between commands). Setup verification passed all 20 backend tests and 4 frontend tests. The home, explanation, courier, and payment routes responded successfully, and `/api/route` returned `travelSource: "graphhopper"` with real road routing.

## Limitations
- Orders, reservations, and payment records are in memory. Restarting the server or clicking **Reset demo** clears demo state.
- The imported deployment configuration is unchanged; publishing was not part of setup. Do not rely on this demo for durable business records.
- The initial npm install reported 21 dependency vulnerabilities (3 high, 12 moderate, 6 low). Dependency remediation is separate from environment setup.
