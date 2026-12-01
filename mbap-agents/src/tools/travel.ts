import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { ctx } from "../core/context.js";
import * as dx from "../travel/duffel.js";
import * as bk from "../travel/booking.js";
import { allTravelers, getTraveler, passportStatus, saveTraveler, setPrefs } from "../travel/vault.js";

/** Travel tools are for the signed-in owner only (never customers, prospects or scheduled jobs). */
const OWNER_ONLY = "REFUSED: travel tools are only available to the owner.";
const owner = () => ctx()?.session.actor.kind === "internal";
const guard = <T>(fn: (i: T) => Promise<unknown> | unknown) => async (i: T) => {
  if (!owner()) return OWNER_ONLY;
  try { const r = await fn(i); return typeof r === "string" ? r : JSON.stringify(r); } catch (e) { return `Error: ${String((e as Error).message ?? e).slice(0, 300)}`; }
};
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const sess = () => ctx()!.session.id;

export const searchFlightsTool = betaZodTool({
  name: "search_flights",
  description: "Search bookable flight offers (real prices). One slice per leg: round trip = 2 slices, multi-city = more. Use IATA airport or city codes (lookup_airport confirms them). Returns up to 8 options (cheapest and fastest) with offerId, price, times, stops, refundability. Offers go stale in minutes: prepare_flight_booking re-checks.",
  inputSchema: z.object({ slices: z.array(z.object({ from: z.string().length(3), to: z.string().length(3), date })).min(1).max(4), adults: z.number().int().min(1).max(9).default(1), childAges: z.array(z.number().int().min(0).max(17)).optional(), cabin: z.enum(["economy", "premium_economy", "business", "first"]).default("economy") }),
  run: guard((i: any) => dx.searchFlights({ slices: i.slices, adults: i.adults, childAges: i.childAges, cabin: i.cabin })),
});
export const searchHotelsTool = betaZodTool({
  name: "search_hotels",
  description: "Search available hotels around a point (you must supply latitude/longitude of the city or neighbourhood, from your own knowledge: state your assumption). Returns up to 10 with searchResultId and the cheapest price for the stay. Then call hotel_rates for the room options.",
  inputSchema: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), radiusKm: z.number().min(1).max(30).default(5), checkIn: date, checkOut: date, adults: z.number().int().min(1).max(9).default(1), rooms: z.number().int().min(1).max(5).default(1) }),
  run: guard((i: any) => dx.searchStays(i)),
});
export const hotelRatesTool = betaZodTool({
  name: "hotel_rates",
  description: "Room and rate options for one hotel from search_hotels (price, board, cancellation timeline, whether it can be paid from the balance). Prefer rates that are payableWithBalance and say what the cancellation terms are.",
  inputSchema: z.object({ searchResultId: z.string() }),
  run: guard((i: any) => dx.fetchRates(i.searchResultId)),
});
export const getProfileTool = betaZodTool({
  name: "get_traveler_profile",
  description: "Read saved traveler profiles and travel preferences (home airport, cabin, seat, airlines, hotel needs, loyalty numbers, dietary, budget notes). Passport numbers are never shown: only whether one is on file. Read this before planning anything.",
  inputSchema: z.object({ name: z.string().optional().describe("Omit to list everyone") }),
  run: guard((i: any) => { const list = i.name ? [getTraveler(i.name)].filter(Boolean) : allTravelers(); return list.map((t: any) => ({ ...t, passport: passportStatus(t.key) })); }),
});
export const saveProfileTool = betaZodTool({
  name: "save_traveler_profile",
  description: "Create or update a traveler profile from what the owner tells you: name EXACTLY as on the passport, date of birth, title, gender (m/f as on the passport), email and phone (the traveler's own). Never ask for, accept or store passport numbers or card numbers in chat: if a fare needs a passport the owner adds it on the server (npm run travel:passport).",
  inputSchema: z.object({ title: z.enum(["mr", "ms", "mrs", "miss", "dr"]), gender: z.enum(["m", "f"]), givenName: z.string(), familyName: z.string(), bornOn: date, email: z.string().email(), phone: z.string().regex(/^\+\d{7,15}$/, "international format, e.g. +971501234567"), nationality: z.string().optional() }),
  run: guard((i: any) => { const t = saveTraveler(i); return `Saved profile for ${t.givenName} ${t.familyName}.`; }),
});
export const prefsTool = betaZodTool({
  name: "update_travel_preferences",
  description: "Remember travel preferences the owner mentions (they apply to future trips): home airport, usual cabin, seat, preferred or avoided airlines, hotel minimum stars and needs, loyalty programme numbers, dietary needs, budget guidance, other notes.",
  inputSchema: z.object({ name: z.string(), prefs: z.object({ homeAirport: z.string().optional(), cabin: z.string().optional(), seat: z.string().optional(), preferredAirlines: z.array(z.string()).optional(), avoidAirlines: z.array(z.string()).optional(), hotelMinStars: z.number().optional(), hotelNotes: z.string().optional(), loyalty: z.array(z.object({ programme: z.string(), number: z.string() })).optional(), dietary: z.string().optional(), budgetNote: z.string().optional(), notes: z.string().optional() }) }),
  run: guard((i: any) => (setPrefs(i.name, i.prefs) ? "Preferences saved." : "No profile with that name: save the profile first.")),
});
export const prepareFlightTool = betaZodTool({
  name: "prepare_flight_booking",
  description: "Step 1 of booking a flight: re-checks the offer and price, validates traveler profiles and spending limits, and returns a summary plus a confirm text (CONFIRM 1234). It books NOTHING. Show the owner the summary and the confirm text, then wait. Only the owner's own reply containing the confirm text can complete it.",
  inputSchema: z.object({ offerId: z.string(), travelers: z.array(z.string()).min(1).describe("Names of saved profiles, one per passenger, in order") }),
  run: guard((i: any) => bk.prepareFlight({ offerId: i.offerId, travelers: i.travelers, session: sess() })),
});
export const prepareHotelTool = betaZodTool({
  name: "prepare_hotel_booking",
  description: "Step 1 of booking a hotel: gets a final quote for a rate (confirms availability and price), validates guests and limits, returns a summary with cancellation terms and a confirm text. It books NOTHING.",
  inputSchema: z.object({ rateId: z.string(), guests: z.array(z.string()).min(1), specialRequests: z.string().max(300).optional() }),
  run: guard((i: any) => bk.prepareHotel({ rateId: i.rateId, guests: i.guests, specialRequests: i.specialRequests, session: sess() })),
});
export const prepareCancelTool = betaZodTool({
  name: "prepare_cancel_hotel",
  description: "Step 1 of cancelling a hotel booking made through you (use list_trips for the trip id). Returns a confirm text. Flights cannot be cancelled by you.",
  inputSchema: z.object({ tripId: z.string() }),
  run: guard((i: any) => bk.prepareCancelHotel({ tripId: i.tripId, session: sess() })),
});
export const confirmBookingTool = betaZodTool({
  name: "confirm_booking",
  description: "Step 2: execute a prepared booking or cancellation. Call it ONLY after the owner's latest message contains the confirm text (e.g. CONFIRM 1234). The system verifies that the owner typed it; passing the code yourself does nothing.",
  inputSchema: z.object({ code: z.string().regex(/^\d{4}$/) }),
  run: guard((i: any) => bk.confirm({ code: i.code, session: sess(), userMessage: ctx()?.userMessage ?? "" })),
});
export const listTripsTool = betaZodTool({
  name: "list_trips",
  description: "Trips and bookings made through this assistant (flights and hotels, with references).",
  inputSchema: z.object({ upcomingOnly: z.boolean().default(true) }),
  run: guard((i: any) => bk.listTrips(i.upcomingOnly)),
});
export const travelTools = [searchFlightsTool, searchHotelsTool, hotelRatesTool, getProfileTool, saveProfileTool, prefsTool, prepareFlightTool, prepareHotelTool, prepareCancelTool, confirmBookingTool, listTripsTool];
