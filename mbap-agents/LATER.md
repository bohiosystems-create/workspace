# Agreed work after the 9 Dec 2026 cost test

All 18 items done on 9 Dec 2026 (see the git log on this branch).

1. Server creates quotes straight from the request email (no Instinct hop). Server also handles client replies and acceptance: it recognises an acceptance by the quote number in the email thread, reads registration, aircraft, arrival/departure times and litres with its own readers, and opens the logistics job itself. The owner's "Confirm acceptance" email (and WhatsApp) goes out the moment the client's acceptance email arrives, with no wait on Instinct. Instinct moves outside the money flow: sourcing, reports, owner assistant only.
2. Acknowledgment limit (3 per address per day): count only acknowledgments that actually go out; exempt PRELAUNCH_TESTERS addresses.
3. Analytics menu opens two pages: "Business dashboard" (today's Analytics) and "Token spend" (today's AI costs).
4. AI costs: remove the "Quote costs include ... spread evenly ..." note line.
5. Quotes: approve/decline as a green tick and red X on one line, no drop-down.
6. Prices: show prices as plain text with a small Edit button on the right (no open input boxes).
7. Prices: search by IATA, ICAO, city/name; supplier search filters to the airports that supplier serves.
8. Quote template: presets / drop-downs instead of free text.
9. Chases to the owner on WhatsApp only; turn the email chases off.
10. Quote PDF: remove "CONTRACT JET FUEL FOR UNDERSERVED AIRFIELDS" from the header.
11. Read aircraft type and registration from the request email onto the quote and PDF.
12. Owner confirmation of an acceptance in one tap (WhatsApp "YES" or a tick in tellus). Held acceptances must show in tellus Logistics under "Waiting for you" (today they only arrive by email).
13. Optional, off until after launch: auto-confirm safe acceptances (same address the quote went to, quote still valid, litres within the quote, details complete); owner told at once and can cancel.
14. AI costs, cost per request: rename "Quote only" to "Quote" and "Quote + fulfil" to "Fulfil". Quote = only the cost of producing and sending that specific quote. Fulfil = the cost of every task after the quote is done. Add a "Total" column = Quote + Fulfil.
15. Logistics job: fill the confirmed slot and the litres delivered automatically, from the refueller's confirmation and the fuel delivery ticket (email/WhatsApp). The owner only checks them; manual entry stays as a fallback.
16. Every served airport needs a refueller on file (People at the airfields) before launch, or jobs there cannot be arranged.
17. Cost per request: owner-desk work about one quote (e.g. "payment received for Q-0006") is counted on that quote (fulfil stage), not spread as shared cost.
18. tellus Chat: smaller message bubbles with rounded corners.
