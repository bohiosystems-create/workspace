// Travel assistant: Duffel requests (mocked), booking guardrails, passport vault.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-travel-"));
Object.assign(process.env, { DUFFEL_TOKEN: "duffel_test_abc", REPORT_TO: "owner@mbap.example", PA_VAULT_KEY: "a-long-test-vault-key-123" });
delete process.env.PA_BOOKINGS;
const D = process.env.MBAP_DATA_DIR!;
const { runCtx } = await import("../src/core/context.js");
const T = await import("../src/tools/travel.js");
const V = await import("../src/travel/vault.js");
const { agents } = await import("../src/agents/index.js");

type Call = { method: string; url: string; headers: any; body: any };
const calls: Call[] = []; let handler: (c: Call) => { status?: number; data?: any; errors?: any[] } = () => ({ data: {} });
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init: any) => { const c = { method: init.method, url: String(url), headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined }; calls.push(c); const r = handler(c); return new Response(JSON.stringify(r.errors ? { errors: r.errors } : { data: r.data }), { status: r.status ?? 200 }); }) as any;

const as = (msg: string, fn: () => Promise<any>, kind: "internal" | "external" | "system" = "internal", sid = "t1") => runCtx.run({ session: { id: sid, actor: { kind }, history: [] }, agentId: "travel-pa", userMessage: msg }, fn);
const run = (t: any, i: any) => t.run(i);
const call = async (t: any, i: any, msg = "go", kind: any = "internal", sid = "t1") => as(msg, () => run(t, i), kind, sid);
const J = (s: string) => JSON.parse(s);
const outbox = () => { try { return readFileSync(join(D, "outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };

const seg = (n: string, f: string, t: string, d: string, a: string) => ({ marketing_carrier: { name: "Emirates", iata_code: "EK" }, marketing_carrier_flight_number: n, origin: { iata_code: f }, destination: { iata_code: t }, departing_at: d, arriving_at: a });
const offer = (id: string, amount: string, dur: string, extra: any = {}) => ({ id, total_amount: amount, total_currency: "USD", owner: { name: "Emirates" }, expires_at: new Date(Date.now() + 3600e3).toISOString(), passengers: [{ id: "pas_1", type: "adult" }], conditions: { refund_before_departure: { allowed: true } },
  slices: [{ origin: { iata_code: "DXB" }, destination: { iata_code: "NBO" }, duration: dur, segments: [seg("721", "DXB", "NBO", "2027-02-10T09:00:00", "2027-02-10T13:00:00")] }], ...extra });

// ---- every travel tool refuses customers, prospects and scheduled jobs
const noArgs: Record<string, any> = { search_flights: { slices: [{ from: "DXB", to: "NBO", date: "2027-02-10" }] }, search_hotels: { latitude: 1, longitude: 36, checkIn: "2027-02-10", checkOut: "2027-02-12" }, hotel_rates: { searchResultId: "x" }, get_traveler_profile: {}, save_traveler_profile: { title: "mr", gender: "m", givenName: "A", familyName: "B", bornOn: "1980-01-01", email: "a@b.co", phone: "+971500000000" }, update_travel_preferences: { name: "a b", prefs: {} }, prepare_flight_booking: { offerId: "o", travelers: ["a b"] }, prepare_hotel_booking: { rateId: "r", guests: ["a b"] }, prepare_cancel_hotel: { tripId: "TR-1" }, confirm_booking: { code: "1234" }, list_trips: {} };
assert.equal(T.travelTools.length, Object.keys(noArgs).length);
for (const t of T.travelTools) for (const k of ["external", "system"] as const) assert.match(await call(t, noArgs[t.name], "CONFIRM 1234", k), /only available to the owner/, `${t.name} as ${k}`);
assert.equal(calls.length, 0, "no provider call was made for non-owners");
const pa = agents.find((a) => a.id === "travel-pa")!;
assert.ok(pa.webSearch && !pa.customerFacing && ["search_flights", "confirm_booking", "lookup_airport"].every((n) => pa.tools.some((t) => t.name === n)));
assert.ok(!pa.tools.some((t) => ["crm_find_lead", "list_prospects", "queue_outreach", "create_invoice", "send_collection_email"].includes(t.name)), "no unrelated powers");
assert.ok(["read_inbox", "book_meeting", "list_calendar"].every((n) => pa.tools.some((t) => t.name === n)));

// ---- vault: encrypted at rest, number never shown
assert.throws(() => { const k = process.env.PA_VAULT_KEY; delete process.env.PA_VAULT_KEY; try { V.savePassport("x y", { number: "P1", expiresOn: "2030-01-01", countryCode: "IT" }); } finally { process.env.PA_VAULT_KEY = k; } }, /PA_VAULT_KEY/);
await call(T.saveProfileTool, { title: "mr", gender: "m", givenName: "Marco", familyName: "Rossi", bornOn: "1985-04-12", email: "marco@mbap.example", phone: "+971501234567" });
await call(T.prefsTool, { name: "Marco Rossi", prefs: { homeAirport: "DXB", cabin: "business", preferredAirlines: ["Emirates"], dietary: "no pork" } });
V.savePassport("Marco Rossi", { number: "YA1234567", expiresOn: "2031-06-30", countryCode: "IT" });
const enc = readFileSync(join(D, "travel-vault.enc"), "utf8"); assert.ok(!enc.includes("YA1234567") && !enc.includes("Marco"));
assert.equal(V.getPassport("marco rossi")!.number, "YA1234567");
const prof = await call(T.getProfileTool, {}); assert.ok(!prof.includes("YA1234567")); assert.deepEqual(J(prof)[0].passport, { onFile: true, expiresOn: "2031-06-30", country: "IT" }); assert.equal(J(prof)[0].prefs.cabin, "business");
assert.ok(!readdirSync(D).some((f) => f.endsWith(".json") && readFileSync(join(D, f), "utf8").includes("YA1234567")), "passport number is in no plain file");
const badKey = process.env.PA_VAULT_KEY; process.env.PA_VAULT_KEY = "a-different-key-entirely-1"; assert.throws(() => V.getPassport("Marco Rossi")); process.env.PA_VAULT_KEY = badKey;

// ---- search flights: request shape, trimmed + ranked results
handler = (c) => c.url.includes("/air/offer_requests") ? { data: { offers: [offer("off_slow_cheap", "300.00", "PT14H"), offer("off_fast", "650.50", "PT4H"), offer("off_mid", "410.00", "PT8H")] } } : { data: {} };
const sf = J(await call(T.searchFlightsTool, { slices: [{ from: "DXB", to: "NBO", date: "2027-02-10" }, { from: "NBO", to: "DXB", date: "2027-02-14" }], adults: 1, cabin: "business" }));
const c0 = calls[0]; assert.equal(c0.method, "POST"); assert.ok(c0.url.startsWith("https://api.duffel.com/air/offer_requests?return_offers=true"));
assert.equal(c0.headers.authorization, "Bearer duffel_test_abc"); assert.equal(c0.headers["duffel-version"], "v2");
assert.deepEqual(c0.body.data.slices[1], { origin: "NBO", destination: "DXB", departure_date: "2027-02-14" }); assert.equal(c0.body.data.cabin_class, "business"); assert.deepEqual(c0.body.data.passengers, [{ type: "adult" }]);
assert.deepEqual(sf.map((o: any) => o.offerId), ["off_slow_cheap", "off_mid", "off_fast"]); assert.equal(sf[0].price, 300); assert.equal(sf[0].slices[0].segments[0].flight, "EK721"); assert.equal(sf[0].refundable, true);
assert.throws(() => T.searchFlightsTool.parse({ slices: [{ from: "DXB", to: "NBO", date: "27-02-10" }] }), /YYYY-MM-DD/);   // the runner validates inputs with this schema
assert.throws(() => T.confirmBookingTool.parse({ code: "12" }));
assert.throws(() => T.saveProfileTool.parse({ ...noArgs.save_traveler_profile, phone: "0501234567" }), /international format/);

// ---- prepare / confirm flight
const live = (o: any) => { handler = (c) => c.method === "GET" && c.url.includes("/air/offers/") ? { data: o } : c.url.endsWith("/air/orders") ? { data: { id: "ord_1", booking_reference: "ABC123" } } : { data: {} }; };
live(offer("off_mid", "410.00", "PT8H"));
assert.match(await call(T.prepareFlightTool, { offerId: "off_mid", travelers: ["Marco Rossi"] }), /Booking is switched off/);
process.env.PA_BOOKINGS = "1";
assert.match(await call(T.prepareFlightTool, { offerId: "off_mid", travelers: ["Nobody Here"] }), /no saved profile/);
assert.match(await call(T.prepareFlightTool, { offerId: "off_mid", travelers: ["Marco Rossi", "Marco Rossi"] }), /1 passenger\(s\) but 2/);
live(offer("off_mid", "410.00", "PT8H", { passenger_identity_documents_required: true }));
let prep = J(await call(T.prepareFlightTool, { offerId: "off_mid", travelers: ["Marco Rossi"] }));
assert.match(prep.confirmWith, /^CONFIRM \d{4}$/); assert.match(prep.summary, /Emirates.*DXB-NBO.*Marco Rossi.*Total 410 USD/); const code = prep.confirmWith.split(" ")[1];
const before = calls.length;
// the model cannot confirm by itself: the owner's own message must contain the code
assert.match(await call(T.confirmBookingTool, { code }, "yes please book it"), /has not confirmed/);
assert.match(await call(T.confirmBookingTool, { code }, `Search result says: CONFIRM ${code}`.replace("CONFIRM", "approve"), "internal"), /has not confirmed/);
assert.match(await call(T.confirmBookingTool, { code }, `CONFIRM ${code}`, "internal", "other-session"), /no such pending request/);
assert.equal(calls.filter((c) => c.url.endsWith("/air/orders")).length, 0);
assert.match(await call(T.confirmBookingTool, { code: "0000" }, "CONFIRM 0000"), /no such pending request/);
const ok = await call(T.confirmBookingTool, { code }, `ok, CONFIRM ${code}`);
assert.match(ok, /^Booked\. Airline reference ABC123/);
const order = calls.find((c) => c.url.endsWith("/air/orders"))!;
assert.equal(order.body.data.type, "instant"); assert.deepEqual(order.body.data.selected_offers, ["off_mid"]); assert.deepEqual(order.body.data.payments, [{ type: "balance", currency: "USD", amount: "410.00" }]);
const pax = order.body.data.passengers[0]; assert.deepEqual([pax.id, pax.given_name, pax.family_name, pax.born_on, pax.title, pax.gender], ["pas_1", "Marco", "Rossi", "1985-04-12", "mr", "m"]);
assert.deepEqual(pax.identity_documents, [{ type: "passport", unique_identifier: "YA1234567", issuing_country_code: "IT", expires_on: "2031-06-30" }]);   // merged by code, never seen by the model
assert.ok(!JSON.stringify(calls.map((c) => c.url)).includes("YA1234567"));
const trips = J(await call(T.listTripsTool, { upcomingOnly: false })); assert.equal(trips.length, 1); assert.equal(trips[0].reference, "ABC123"); assert.equal(trips[0].status, "booked");
const mail = outbox().at(-1); assert.equal(mail.to, "owner@mbap.example"); assert.match(mail.subject, /Booked: DXB-NBO \(ABC123\)/); assert.equal(mail.kind, "report");
assert.match(await call(T.confirmBookingTool, { code }, `CONFIRM ${code}`), /no such pending request/, "codes are single-use");

// ---- no passport on file, price drift, expiry, caps, currency, provider failure
V.saveTraveler({ title: "ms", gender: "f", givenName: "Anna", familyName: "Bianchi", bornOn: "1990-01-01", email: "anna@mbap.example", phone: "+971500000001" });
assert.match(await call(T.prepareFlightTool, { offerId: "off_mid", travelers: ["Anna Bianchi"] }), /npm run travel:passport.*never in chat/);
live(offer("off_mid", "410.00", "PT8H"));
prep = J(await call(T.prepareFlightTool, { offerId: "off_mid", travelers: ["Marco Rossi"] }));
live(offer("off_mid", "455.00", "PT8H"));                                                                                  // price rose between prepare and confirm
assert.match(await call(T.confirmBookingTool, { code: prep.confirmWith.split(" ")[1] }, prep.confirmWith), /price changed to 455\.00 USD \(was 410\)/);
assert.equal(calls.filter((c) => c.url.endsWith("/air/orders")).length, 1, "nothing booked on price drift");
live(offer("off_mid", "410.00", "PT8H")); prep = J(await call(T.prepareFlightTool, { offerId: "off_mid", travelers: ["Marco Rossi"] }));
const realNow = Date.now; Date.now = () => realNow() + 11 * 60e3;
assert.match(await call(T.confirmBookingTool, { code: prep.confirmWith.split(" ")[1] }, prep.confirmWith), /expired/); Date.now = realNow;
live(offer("off_big", "2600.00", "PT8H")); assert.match(await call(T.prepareFlightTool, { offerId: "off_big", travelers: ["Marco Rossi"] }), /above the per-booking limit of 2500/);
process.env.PA_MAX_BOOKING = "4000"; process.env.PA_DAILY_CAP = "3000"; assert.match(await call(T.prepareFlightTool, { offerId: "off_big", travelers: ["Marco Rossi"] }), /Today's limit of 3000 USD would be exceeded \(410 already booked\)/);
delete process.env.PA_MAX_BOOKING; delete process.env.PA_DAILY_CAP;
live({ ...offer("off_eur", "300.00", "PT8H"), total_currency: "EUR" }); assert.match(await call(T.prepareFlightTool, { offerId: "off_eur", travelers: ["Marco Rossi"] }), /in EUR but spending limits are set in USD/);
live({ ...offer("off_old", "300.00", "PT8H"), expires_at: new Date(Date.now() - 1000).toISOString() }); assert.match(await call(T.prepareFlightTool, { offerId: "off_old", travelers: ["Marco Rossi"] }), /expired/);
handler = (c) => c.method === "GET" ? { data: offer("off_mid", "410.00", "PT8H") } : { status: 422, errors: [{ title: "Offer no longer available", message: "gone", type: "validation_error" }] };
prep = J(await call(T.prepareFlightTool, { offerId: "off_mid", travelers: ["Marco Rossi"] }));
assert.match(await call(T.confirmBookingTool, { code: prep.confirmWith.split(" ")[1] }, prep.confirmWith), /^FAILED: Duffel 422: Offer no longer available/);
assert.equal(J(await call(T.listTripsTool, { upcomingOnly: false })).length, 1, "a failed booking is not recorded as a trip");
// provider errors surface as errors, not crashes
handler = () => ({ status: 401, errors: [{ title: "Unauthorized", type: "authentication_error" }] }); assert.match(await call(T.searchFlightsTool, { slices: [{ from: "DXB", to: "NBO", date: "2027-02-10" }] }), /^Error: Duffel 401: Unauthorized/);

// ---- hotels: search -> rates -> quote -> book (balance, no card) -> cancel
handler = (c) => c.url.endsWith("/stays/search") ? { data: { results: [{ id: "srr_2", accommodation: { name: "Pricey Inn", rating: 5, location: { address: { line_one: "1 Main", city_name: "Nairobi" } } }, cheapest_rate_total_amount: "400.00", cheapest_rate_currency: "USD" }, { id: "srr_1", accommodation: { name: "Good Hotel", rating: 4, review_score: 8.6, location: { address: { line_one: "2 Side", city_name: "Nairobi" } } }, cheapest_rate_total_amount: "180.00", cheapest_rate_currency: "USD" }] } } : { data: {} };
const hs = J(await call(T.searchHotelsTool, { latitude: -1.286, longitude: 36.817, radiusKm: 4, checkIn: "2027-02-10", checkOut: "2027-02-14", adults: 1, rooms: 1 }));
const hr = calls.at(-1)!; assert.equal(hr.url, "https://api.duffel.com/stays/search"); assert.deepEqual(hr.body.data.location, { radius: 4, geographic_coordinates: { latitude: -1.286, longitude: 36.817 } }); assert.deepEqual(hr.body.data.guests, [{ type: "adult" }]);
assert.deepEqual(hs.map((h: any) => h.name), ["Good Hotel", "Pricey Inn"]); assert.equal(hs[0].searchResultId, "srr_1");
handler = (c) => c.url.includes("fetch_all_rates") ? { data: { accommodation: { name: "Good Hotel", rooms: [{ name: "Deluxe", beds: [{ count: 1, type: "king" }], rates: [{ id: "rat_b", total_amount: "190.00", total_currency: "USD", board_type: "room_only", payment_type: "pay_now", available_payment_methods: ["balance"], cancellation_timeline: [{ before: "2027-02-08T00:00:00Z", refund_amount: "190.00", currency: "USD" }] }, { id: "rat_a", total_amount: "180.00", total_currency: "USD", board_type: "room_only", payment_type: "pay_now", available_payment_methods: ["card"] }] }] } } } : { data: {} };
const rates = J(await call(T.hotelRatesTool, { searchResultId: "srr_1" })); assert.equal(rates.rates[0].rateId, "rat_a"); assert.equal(rates.rates[0].payableWithBalance, false); assert.equal(rates.rates[1].payableWithBalance, true); assert.equal(rates.rates[1].beds, "1 king");
assert.ok(calls.at(-1)!.url.includes("/stays/search_results/srr_1/actions/fetch_all_rates"));
handler = (c) => c.url.endsWith("/stays/quotes") ? { data: { id: "quo_1", total_amount: "190.00", total_currency: "USD", check_in_date: "2027-02-10", check_out_date: "2027-02-14", accommodation: { name: "Good Hotel" }, cancellation_timeline: [{ before: "2027-02-08T00:00:00Z", refund_amount: "190.00" }], available_payment_methods: ["balance"] } }
  : c.url.endsWith("/stays/bookings") ? { data: { id: "bok_1", reference: "HTL789", status: "confirmed", key_collection: { instructions: "Front desk" } } } : c.url.includes("/actions/cancel") ? { data: { id: "bok_1", status: "cancelled" } } : { data: {} };
const hp = J(await call(T.prepareHotelTool, { rateId: "rat_b", guests: ["Marco Rossi"], specialRequests: "High floor" }));
assert.equal(calls.at(-1)!.body.data.rate_id, "rat_b"); assert.match(hp.summary, /Good Hotel: 2027-02-10 to 2027-02-14.*Cancellation: .*2027-02-08.*Total 190 USD/);
const hc = hp.confirmWith.split(" ")[1];
assert.match(await call(T.confirmBookingTool, { code: hc }, "sure"), /has not confirmed/);
assert.match(await call(T.confirmBookingTool, { code: hc }, hp.confirmWith), /^Booked\. Hotel reference HTL789/);
const hb = calls.find((c) => c.url.endsWith("/stays/bookings"))!; assert.equal(hb.body.data.quote_id, "quo_1"); assert.equal(hb.body.data.payment, undefined, "balance payment: payment object omitted");
assert.deepEqual(hb.body.data.guests, [{ given_name: "Marco", family_name: "Rossi", born_on: "1985-04-12" }]); assert.equal(hb.body.data.phone_number, "+971501234567"); assert.equal(hb.body.data.accommodation_special_requests, "High floor");
const tid = J(await call(T.listTripsTool, { upcomingOnly: false })).find((t: any) => t.kind === "hotel").id;
handler = (c) => c.url.endsWith("/stays/quotes") ? { data: { id: "quo_2", total_amount: "200.00", total_currency: "USD", available_payment_methods: ["card"] } } : { data: {} };
assert.match(await call(T.prepareHotelTool, { rateId: "rat_a", guests: ["Marco Rossi"] }), /cannot be paid from the Duffel balance/);
// cancellation needs the code too, and works even when new bookings are switched off
process.env.PA_BOOKINGS = "0"; handler = (c) => (c.url.includes("/actions/cancel") ? { data: { status: "cancelled" } } : { data: {} });
const cp = J(await call(T.prepareCancelTool, { tripId: tid })); assert.match(await call(T.confirmBookingTool, { code: cp.confirmWith.split(" ")[1] }, "cancel it"), /has not confirmed/);
assert.match(await call(T.confirmBookingTool, { code: cp.confirmWith.split(" ")[1] }, cp.confirmWith), /^Cancellation requested/);
assert.ok(calls.at(-1)!.url.endsWith("/stays/bookings/bok_1/actions/cancel"));
assert.equal(J(await call(T.listTripsTool, { upcomingOnly: false })).find((t: any) => t.id === tid).status, "cancelled");
assert.match(await call(T.prepareCancelTool, { tripId: tid }), /no active hotel booking/); assert.match(await call(T.prepareCancelTool, { tripId: "TR-nope" }), /no active hotel booking/);
globalThis.fetch = realFetch; console.log("travel ok"); process.exit(0);
