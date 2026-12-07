# m.b.a.p. website (static)

MBAP Systems Consulting – FZCO, Dubai. Contract jet-fuel supply for underserved African & Central Asian airfields.
Plain HTML/CSS/JS, no build step. Open `index.html`, or serve the folder (`python3 -m http.server`).

## Structure
- `index.html` – home (header, flyover plane, hero, About, How it works, Geographies, Team, posters, Contact, footer)
- `quote.html` – request-a-quote form (own page; linked from the header's "Request a quote" button)
- `assets/css/style.css` – all styles (shared by both pages)
- `assets/fonts/` – `mbap-pixel-italic.woff2` (headings, "MBAP Pixel"), `mbap-button.woff2` (buttons/labels, "MBAP Button"). Body text uses EB Garamond italic from Google Fonts; form inputs use Verdana.
- `assets/images/` – all photos, already given the vintage treatment (see below)

## Look & design tokens
- Windows-95 / 90s-web style: grey bevel frames (`.w95`), silver bevel buttons (`.b90`, `.nav90`)
- Navy `#13224A`, royal blue `#1B1BD0` (header/footer frame, pressed + hover button state), silver `#C9C3B6`, cream `#FFF8EC` / `#F3EBDB`, black `#0B0F1F`
- Headings use an SVG discrete-alpha filter (`#aliasPx`, defined inline in each page's body) to give hard, aliased pixel edges
- Background: seamless contrail tile (`contrail-background-tile.jpg`) repeated on `.paper`
- Icons are inline pixel SVGs (`shape-rendering="crispEdges"`, `currentColor`)
- Plane flyover (`.flybar` / `.flyer`): pixel SVG animated once across the screen with CSS `steps()`; disabled under `prefers-reduced-motion`

## Vintage photo treatment (used for portrait, marshal poster, map, cowboy)
Light blur, lifted/faded blacks, warm cast, slight desaturation, film grain, vignette. Apply the same to any new photo.

## Quote form
Client-side validation shows a styled "Please fill out this field" flag (`.ferr`, toggled by the script at the bottom of `quote.html`). On success it opens the visitor's mail app via
`mailto:mb@jeddahsicon.com` (no backend). To post to a server instead, change the `<form>` `action`/`method` and handle it there.

## Contact details in the site
Email mb@jeddahsicon.com · Phone +966 54 836 3683
