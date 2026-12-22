# Offline Chess on Android

On a phone, the turn and move number sit above the board so a player can check whose move it is before choosing a square. The two player strips share a frame with the board. In landscape, the move number, controls and score sheet sit alongside it. Blue-gray squares keep the silhouettes and carved pieces legible. The last move uses amber, legal destinations use cobalt and check uses vermilion.

The dark theme keeps the same identity at night: a near-black navy page (`#0b121c`), navy surfaces, a brighter cobalt for primary actions and the same warm orange accent. The board stays the brightest surface, with mid-toned blue squares so black pieces stand clear of them. Every colour that changes is a token in `src/style.css`; the light values are the ones 1.3.0 shipped.

While castling is legal, the king's square carries a small ring; with the king chosen, each castling square wears a ring around its dot.

A pawn that reaches the last rank chooses its new piece on the board. The queen, rook, bishop and knight stand in a strip on the file it arrives on, the queen on the promotion square and marked like a chosen square, while the rest of the board dims. Each is named and is never smaller than a 48 px fingertip, so on a small phone the strip is a little wider than its file and stops at the board's edge.

Check for updates sits under About, beside the version it compares. It is one button whose label follows the step, from Check for updates to Download and install to Install update, with a status line under it, so focus stays on the same control while the update moves on and a screen reader hears each step. The button turns into the primary colour only when the next tap installs something.

- The National Park Service’s account of the Unigrid brochure system shows how a shared grid can organize a dominant map, small captions and long passages of text. Offline Chess follows that hierarchy with the board, coordinates and a ruled three-column score sheet. Locally bundled Barlow Condensed Bold gives short headings weight within a narrow phone screen. DM Sans carries longer instructions. [A Brief History of the Unigrid](https://www.nps.gov/subjects/hfc/a-brief-history-of-the-unigrid.htm)
- The DGT3000 championship clock pairs the players’ displays above its compact control row. Offline Chess borrows that grouping for the player names, ratings and side indicators. The active turn and recorded move number supply the game information on screen. [DGT3000 championship clock](https://www.digitalgametechnology.com/products/chess-clocks/dgt3000-fide-approved)

The Barlow font is the Latin Bold WOFF2 from Fontsource’s Barlow Condensed 5.2.8 distribution. The font’s SIL Open Font License ships in `public/fonts/Barlow-Condensed-LICENSE.txt`.
