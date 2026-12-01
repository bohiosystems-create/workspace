/**
 * Duffel client (flights + stays). Endpoints and field names verified against Duffel's API reference (duffel.com/docs, read 2026-12-01):
 *   flights: POST /air/offer_requests?return_offers=true, GET /air/offers/{id}, POST /air/orders (payments: [{type:"balance"}])
 *   stays:   POST /stays/search, POST /stays/search_results/{id}/actions/fetch_all_rates, POST /stays/quotes, POST /stays/bookings (payment omitted = Duffel balance),
 *            POST /stays/bookings/{id}/actions/cancel
 * Payment is always the Duffel BALANCE (prefunded by you): no card numbers ever touch this app. DUFFEL_TOKEN: `duffel_test_...` = sandbox, `duffel_live_...` = real money.
 */
const BASE = () => process.env.DUFFEL_BASE ?? "https://api.duffel.com";
export const duffelConfigured = () => !!process.env.DUFFEL_TOKEN;
export const duffelIsLive = () => !!process.env.DUFFEL_TOKEN?.startsWith("duffel_live");

async function dx(method: "GET" | "POST", path: string, body?: unknown): Promise<any> {
  if (!process.env.DUFFEL_TOKEN) throw new Error("DUFFEL_TOKEN is not set");
  const res = await fetch(BASE() + path, {
    method,
    headers: { authorization: `Bearer ${process.env.DUFFEL_TOKEN}`, "duffel-version": "v2", accept: "application/json", "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify({ data: body }),
  });
  const raw = await res.text(); let j: any; try { j = JSON.parse(raw); } catch { j = null; }
  if (!res.ok || !j) {
    const e = j?.errors?.[0]; throw new Error(`Duffel ${res.status}${e ? `: ${e.title ?? e.type}: ${e.message ?? ""}` : ""}`.slice(0, 300));
  }
  return j.data;
}

const mins = (iso?: string) => { const m = /^P(?:\d+D)?T?(?:(\d+)H)?(?:(\d+)M)?/.exec(iso ?? ""); return m ? (Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) : 9e9; };
export interface FlightOption { offerId: string; price: number; currency: string; airline?: string; expiresAt?: string; refundable?: boolean; slices: { from: string; to: string; duration?: string; stops: number; segments: { flight: string; carrier?: string; from: string; to: string; departs: string; arrives: string }[] }[] }
export const slimOffer = (o: any): FlightOption => ({
  offerId: o.id, price: Number(o.total_amount), currency: o.total_currency, airline: o.owner?.name, expiresAt: o.expires_at, refundable: o.conditions?.refund_before_departure?.allowed,
  slices: (o.slices ?? []).map((s: any) => ({ from: s.origin?.iata_code, to: s.destination?.iata_code, duration: s.duration, stops: Math.max(0, (s.segments?.length ?? 1) - 1),
    segments: (s.segments ?? []).map((g: any) => ({ flight: `${g.marketing_carrier?.iata_code ?? ""}${g.marketing_carrier_flight_number ?? ""}`, carrier: g.marketing_carrier?.name, from: g.origin?.iata_code, to: g.destination?.iata_code, departs: g.departing_at, arrives: g.arriving_at })) })),
});

export async function searchFlights(a: { slices: { from: string; to: string; date: string }[]; adults: number; childAges?: number[]; cabin?: string }): Promise<FlightOption[]> {
  const d = await dx("POST", "/air/offer_requests?return_offers=true&supplier_timeout=15000", {
    slices: a.slices.map((s) => ({ origin: s.from, destination: s.to, departure_date: s.date })),
    passengers: [...Array(a.adults).fill({ type: "adult" }), ...(a.childAges ?? []).map((age) => ({ age }))], cabin_class: a.cabin ?? "economy",
  });
  const offers: FlightOption[] = (d.offers ?? []).map(slimOffer);
  const total = (o: FlightOption) => o.slices.reduce((t, s) => t + mins(s.duration), 0);
  const cheap = [...offers].sort((x, y) => x.price - y.price).slice(0, 5), fast = [...offers].sort((x, y) => total(x) - total(y)).slice(0, 3);
  return [...cheap, ...fast.filter((f) => !cheap.some((c) => c.offerId === f.offerId))];
}
export const getOffer = (id: string) => dx("GET", `/air/offers/${encodeURIComponent(id)}`);
export const createOrder = (offer: any, passengers: unknown[]) => dx("POST", "/air/orders", { type: "instant", selected_offers: [offer.id], payments: [{ type: "balance", currency: offer.total_currency, amount: offer.total_amount }], passengers });

export async function searchStays(a: { latitude: number; longitude: number; radiusKm: number; checkIn: string; checkOut: string; adults: number; rooms: number }) {
  const d = await dx("POST", "/stays/search", { rooms: a.rooms, location: { radius: a.radiusKm, geographic_coordinates: { latitude: a.latitude, longitude: a.longitude } }, check_in_date: a.checkIn, check_out_date: a.checkOut, guests: Array(a.adults).fill({ type: "adult" }) });
  return (d.results ?? []).map((r: any) => ({ searchResultId: r.id, name: r.accommodation?.name, rating: r.accommodation?.rating, reviewScore: r.accommodation?.review_score, address: [r.accommodation?.location?.address?.line_one, r.accommodation?.location?.address?.city_name].filter(Boolean).join(", "), from: Number(r.cheapest_rate_total_amount), currency: r.cheapest_rate_currency }))
    .sort((x: any, y: any) => x.from - y.from).slice(0, 10);
}
export async function fetchRates(searchResultId: string) {
  const d = await dx("POST", `/stays/search_results/${encodeURIComponent(searchResultId)}/actions/fetch_all_rates`);
  const out: any[] = [];
  for (const room of d.accommodation?.rooms ?? []) for (const r of room.rates ?? []) out.push({ rateId: r.id, room: room.name, beds: (room.beds ?? []).map((b: any) => `${b.count} ${b.type}`).join(", "), board: r.board_type, price: Number(r.total_amount), currency: r.total_currency, paymentType: r.payment_type, payableWithBalance: (r.available_payment_methods ?? []).includes("balance"), cancellation: r.cancellation_timeline, dueAtAccommodation: r.due_at_accommodation_amount });
  return { hotel: d.accommodation?.name, rates: out.sort((x, y) => x.price - y.price).slice(0, 12) };
}
export const createQuote = (rateId: string) => dx("POST", "/stays/quotes", { rate_id: rateId });
export const bookStay = (b: { quoteId: string; phone: string; email: string; guests: { given_name: string; family_name: string; born_on?: string }[]; requests?: string }) =>
  dx("POST", "/stays/bookings", { quote_id: b.quoteId, phone_number: b.phone, email: b.email, guests: b.guests, ...(b.requests ? { accommodation_special_requests: b.requests } : {}) });
export const cancelStay = (bookingId: string) => dx("POST", `/stays/bookings/${encodeURIComponent(bookingId)}/actions/cancel`);
