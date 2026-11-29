# Wer2Go transportation navigation prototype

The home page is a map-first commuter experience for Pampanga. Trip details include a **Walkthrough** button that opens the active route step on a full-screen map; online dashed access connectors follow roads when routing is available, while offline connectors are approximate. The `/admin` page contains the LTFRB fare document and rule workflow. The Node.js server uses `better-sqlite3` to search the optional local places database; the transportation network and route planner must supply verified route IDs, ordered stops, and traveled route distance.

## Run

Requires Node.js 20 or newer.

```powershell
$env:ADMIN_USERNAME = "your-admin-username" # Optional; defaults to wer2go
$env:ADMIN_PASSWORD = "replace-with-a-private-password"
# Optional token for non-browser admin API clients:
$env:ADMIN_TOKEN = "replace-with-a-private-token"
node server.js
```

Open `http://localhost:3000` for the commuter map. Tap either the starting point or destination field to open the full-screen map picker. The starting-point picker opens at the device's current location; use its locate button to recenter and pin your current position. Search for a place or pan the map beneath its fixed center pin, then confirm the location and search routes. Route search opens a results screen with the route map above the available journeys; choose a journey to display it on the map or go back to edit the trip. Route search uses verified network data when available and does not invent fares or jeepney paths. Use the `Admin` link or open `http://localhost:3000/admin` for fare administration; the browser will request the admin credentials (username `wer2go` by default). Set `ADMIN_USERNAME` and `ADMIN_PASSWORD` before starting the server for stable credentials. If `ADMIN_PASSWORD` is unset, a random password is generated and printed in the server console for that run. `ADMIN_TOKEN` is optional and enables bearer authentication for non-browser admin API clients. Set private credentials before exposing the server beyond a local machine. Fare records, map-provider settings, and the optional Philippines POI database are stored in `data/`; original PDFs are retained under `uploads/`. Back up both directories together.

## Offline commuter use

The commuter page is an installable PWA. Open it online once and let the page finish loading so its app shell, route planner, verified network, current published fare rules, and any map tiles already viewed can be saved on that device. The Android APK includes a Pampanga-only OpenStreetMap vector basemap with styled streets, labels, water, and land features, rendered locally when online tiles are unavailable. Offline trip search uses saved verified route geometry and nearby walking distances. It cannot request fresh road paths for TODA connectors or drop-off access, search/reverse-geocode places, or show map details outside the bundled Pampanga region. Those functions resume when connected. Route and fare records refresh when the page is opened online.

An Android Capacitor project is included. Run `npm.cmd run android:build` in PowerShell to refresh offline packages, sync web assets into Android, build a debug APK, and copy it to `dist/Wer2Go-debug.apk`. The build script expects portable JDK 21 and the Android SDK under `.tooling/`. The regional basemap is `public/offline/pampanga.pmtiles`; it is derived from OpenStreetMap and distributed under ODbL Produced Work terms. Keep the OpenStreetMap attribution in the app. The APK uses `https://wer2go.onrender.com` for live network, fare, and journey requests while online, then caches network and fare data locally for offline fallback. Publish changes through the hosted Admin at `https://wer2go.onrender.com/admin`; local-server Admin changes do not update Render. Route data is stored on the Render service's persistent disk. Rebuild and share the APK when changing app code or the bundled map/search configuration, not for each route update. Online place search and live Mapbox map tiles still require connectivity. The APK includes the configured public Mapbox token so place search works without a running Wer2Go server; rebuild after changing the token.

The commuter maps use Mapbox Streets tiles and combine Mapbox Search Box suggestions with a local, searchable Philippines POI database from [Vela's `poi-packs` release](https://github.com/PimpinPumpkin/Vela/releases/tag/poi-packs). The Vela pack is based on OpenStreetMap and includes places, addresses, and street names; Wer2Go searches its POI records locally within an approximately 28 km north-south area around the picker map center. The compressed download is about 49 MB and the installed database about 107 MB. To install or refresh it, stop Wer2Go and run `powershell -ExecutionPolicy Bypass -File .\scripts\download-vela-philippines-poi.ps1`, then restart the server. The downloaded database is stored at `data/philippines-poi.db` and is not committed with the application. Search results identify whether they came from Mapbox or OpenStreetMap. OpenStreetMap-derived place data is © OpenStreetMap contributors and available under the [ODbL](https://www.openstreetmap.org/copyright); retain this attribution when using or redistributing the database. The Vela pack is a snapshot, not a live service, and a place absent from its source data will not appear: the current Philippines pack does not contain Poca Cafe.

Mapbox searches are bounded around the picker map center, with proximity and (when relevant) the starting city supplied as context. The app does not retry an empty nearby search without geographic limits, which avoids presenting unrelated places from far away. Specific business searches must also match a distinctive query term, so a generic category result is not shown as a false match. To search another area, pan the picker map there before searching; same-city suggestions are promoted while preserving Mapbox's order within each group. Reverse lookup identifies the starting city for a device location. Configure the Mapbox public token in the **Mapbox configuration** section of `/admin`; the server stores it in `data/mapbox.json` and reports only whether one is set. Use a public token beginning with `pk.` that has the Search Box and map styles scopes. Never enter a secret (`sk.`) token. The public token is sent to browsers for map tiles and can be seen by map users. Place queries and device coordinates used for reverse lookup are sent to Mapbox. If the token is removed, commuter maps fall back to OpenStreetMap tiles and local place suggestions continue to work if the Vela data pack is installed. Admin maps continue to use OpenStreetMap. Mapbox's terms state vehicle-usage applications may require separate development and commercial licenses; this integration is for local evaluation until its licensing requirements are confirmed. See the [Mapbox Search Box API](https://docs.mapbox.com/api/search/search-box/), [Mapbox access-token guidance](https://docs.mapbox.com/accounts/guides/tokens/), [Mapbox terms](https://www.mapbox.com/legal/tos), and [OpenStreetMap tile policy](https://operations.osmfoundation.org/policies/tiles/).

## Terminal network and trip planning

Trip search reads `/api/network` and `/api/journeys/search`. It only recommends published routes made from verified terminals and direction-specific ordered terminal sequences. If no verified journey connects the selected locations, it reports that no route is available without listing irrelevant terminal candidates. Administrators add terminal locations manually using the map picker in `/admin`; selecting a transport type, clicking the map, and entering a local verification source creates a draft terminal for review.

Published one-way vehicle routes only serve their saved stops and end point; the planner does not extend a route to an arbitrary searched destination. A destination can match any saved route end point within 5 km, or a separately verified terminal within the normal access radius. Tricycle terminals are different: they need only a verified starting terminal, and the planner generates a road path to the commuter's selected destination. A tricycle terminal near a jeepney drop-off can also be used as a second ride; the commuter can transfer there instead of receiving only a walk-or-tricycle last-mile note. Tricycle fares use the configured local fare matrix with decimal distance bands and the applicable 20% student, senior, PWD, or solo-parent discount.

The published March 19, 2026 fare matrix uses a ₱14 base fare and ₱2.00 per succeeding kilometer for traditional jeepneys, ₱17 and ₱2.40 for modern jeepneys, and ₱15 and ₱2.49 for ordinary city buses. Air-conditioned city buses, provincial buses, UV Express, taxis, TNVS, and P2P fares require their own applicable route or fare source and are not inferred from these rates.

In the Admin route form, selecting **Tricycle** hides the saved endpoint and end-point map control. Saving that form creates a tricycle boarding terminal only; the destination is chosen by the commuter during trip search.

Each saved route is one-way from its configured start to its end point. The admin no longer has a destination-policy setting; the planner considers route ends within 5 km of the destination and recommends the closest one, using total route distance as the tie-breaker. A route end point beyond the 500 m walk range can still match; the journey card then suggests walking or taking a tricycle for that final leg (tricycle fare is not included). Admins can optionally enter the last scheduled departure time for a boarding terminal; journey cards display it as a notice when that boarding terminal has a time configured. This is schedule information only, not a live service or arrival-time guarantee.

Create a complete route draft in one form: enter route details and the start/end stop names; select both points on the map, request a road-following driving path, choose whether passengers can drop off along that path, review it against the actual transit service, and save. The app creates both linked terminal drafts and the route draft together, then stores the returned road geometry and distance. Verify the boarding terminal before publishing. Route publication checks verified terminals, path endpoints, and positive distance. Shared stop IDs allow the planner to show transfers. Tricycle ride cards offer opt-in phone GPS distance tracking; fare calculation requires an applicable locally verified LGU schedule or matrix. The tracker sends measured distance for calculation and does not upload the GPS path.

Route and terminal records are persisted separately in `data/network.json`. Route sequences, service direction, boarding/alighting eligibility, local applicability, and real traveled path geometry need local verification before publication. Tricycle terminals use the applicable published LGU fare schedule for the terminal's service area and actual generated road distance; they do not use a jeepney or bus formula. If no current locally verified LGU schedule applies, the fare is shown as unavailable rather than estimated.

Administrators can delete draft or published routes from the saved route list. Terminals can be deleted when no route references them; delete linked routes first.

The terminal path editor supports up to 10 ordered map-picked path points between the boarding terminal and trip end point. The suggested road geometry is rebuilt through those points and saved with the terminal service path.

A saved terminal can have multiple one-way destination paths. In the Admin terminal list, use **Add another route** to add a destination, or use each destination's **Edit path** button to change that path without affecting the others. Existing single-path terminal data is migrated into the multi-route format.

Each saved terminal path can allow passenger drop-off along or near its road geometry, or be marked as a continuous trip where passengers can only alight at the configured end point. When drop-off is allowed, journey search uses road routing to choose the nearest practical point on that path for destinations up to 5 km away, then shows walking or a tricycle as the last leg. The fare uses the shortened route distance; tricycle fare is not included.

## Workflow

1. Upload a PDF and enter its category, area, publication date, and effective date.
2. Review the extracted text and candidate fare amounts. The parser reads many uncompressed and Flate-compressed PDF text streams; scanned PDFs and complex layouts may produce no usable text. No OCR dependency is bundled.
3. Correct or transcribe values into a fare-rule draft, cite the document/page, add discount rates and rounding method, and record route matrix stop pairs when applicable.
4. Approve and publish the draft after checking the source. Publication rejects missing linked document dates and overlapping effective periods. Uploaded documents and fare rules remain separate records; publishing a rule does not change its source PDF.

The application keeps effective dates, source references, original calculated fare, discount, rounding method, verification state, and an audit trail. Candidate extracted values are never automatically published. Expired published records are flagged in the admin list and excluded from active fare queries.

## HTTP API

- `POST /api/admin/imports` — multipart PDF upload plus metadata.
- `GET /api/admin/records` — documents, rules, and recent audit entries.
- `PATCH /api/admin/documents/:id` — correct source metadata and notes.
- `POST /api/admin/rules` — create a draft generic rule or route matrix.
- `PATCH /api/admin/rules/:id` — correct a draft rule.
- `POST /api/admin/rules/:id/approve` — validate and publish a rule.
- `POST /api/admin/routes/:id/publish` — validate and publish a route.
- `DELETE /api/admin/routes/:id` — delete a draft or published route.
- `DELETE /api/admin/terminals/:id` — delete a terminal that is not referenced by a route.
- `GET /api/fares` — current published rules.
- `POST /api/fares/calculate` — calculate a fare from applicable published rules.

Admin endpoints accept the browser's Basic authentication or, when configured, `Authorization: Bearer <ADMIN_TOKEN>`. The fare calculation request accepts `vehicleCategory`, `geographicArea`, `routeDistanceKm` from the actual verified vehicle path, and optionally `routeId`, `fromStopId`, `toStopId`, `passengerCategory`, and `travelDate`. A matching verified route-specific stop-pair fare takes precedence. Tricycles are not run through jeepney formulas and return an instruction to use LGU schedule data.

Example calculation request:

```json
{
  "vehicleCategory": "traditional-jeepney",
  "geographicArea": "Pampanga",
  "routeId": "verified-route-id",
  "fromStopId": "verified-stop-a",
  "toStopId": "verified-stop-b",
  "routeDistanceKm": 7.4,
  "passengerCategory": "student"
}
```

## Current boundaries

This service uses a single-server JSON store and shared administrator credentials. Production deployment should connect it to the platform's authenticated role system and durable database, apply upload malware scanning and retention controls, and maintain backups. The UI supports source review, rule editing, and publication. CSV/Excel fare-matrix import, OCR, multi-reviewer approval, and document download links are not included. Fare values and discounts must be entered from applicable current official sources; the service does not fetch LTFRB issuances automatically.
