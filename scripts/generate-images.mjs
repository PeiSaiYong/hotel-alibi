#!/usr/bin/env node
/**
 * Generates the game's images with Gemini "Nano Banana 3" and writes them as
 * WebP into src/web/assets/img, where the frontend picks them up by slot name
 * (see src/web/lib/images.ts). Every slot has a drawn fallback, so this is
 * optional and can be run for a single slot.
 *
 *   GEMINI_API_KEY=... node scripts/generate-images.mjs --probe
 *   GEMINI_API_KEY=... node scripts/generate-images.mjs
 *   GEMINI_API_KEY=... node scripts/generate-images.mjs --only scene-l1,ui-bell --force
 *   node scripts/generate-images.mjs --inspect ui-frame
 *   node scripts/generate-images.mjs --only ui-bell --from-raw --raw-dir ./raw
 *   node scripts/generate-images.mjs --compose --raw-dir ./raw
 *
 * --from-raw writes the WebP again from the kept original, with no paid call:
 * for changing an output size, the trim or the quality.
 * --compose puts the line stills together from the line unit and the drawn
 * faces, also with no paid call.
 *
 * Four kinds of image, each using a different Nano Banana 3 setting:
 *   - stills and textures: an opaque background
 *   - objects (frame, bells, candles, papers): a transparent background, so the
 *     model returns a real alpha channel and the object can sit on the page
 *   - depth layers: a transparent background plus the room's still as a
 *     reference image, so the foreground matches its light and camera
 *   - the assistants' drawn faces: black pen on white paper, which is turned
 *     into the line alone on a clear ground, so the page can light it
 * Per slot: `background`, `thinking` (minimal | medium | high), `refs` (other
 * slots sent as reference images), `size` (1K | 2K | 4K), `trim`, `split`,
 * `crop` (a shape the model does not offer, cut from the middle, or with
 * `cropAt` from further left or right), `ink` (a
 * pen drawing: how bold, and which square of it to keep), `swap` (two small
 * round patches change places), `box` (one part of the frame is kept),
 * `storeys` (a tower made two floors taller), `compose` (made here from other
 * slots).
 *
 * Behind an HTTPS proxy, start Node with NODE_USE_ENV_PROXY=1.
 * Each image is a paid call. --max caps how many are made in one run, and
 * each one is added to spend.jsonl in the raw folder with what the API says
 * it used.
 */
import { mkdir, readFile, writeFile, appendFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MODEL = "gemini-nano-banana-3";
const HOST = "https://generativelanguage.googleapis.com/v1beta";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "src/web/assets/img");

/**
 * What a call costs, in US dollars per million tokens, from the Gemini API
 * price list (December 2026): what is sent in, the text and thinking that come
 * back, and the picture itself (a 2K picture is 1,680 tokens, about 5 cents).
 */
const PRICE = { input: 1.5, text: 7.5, image: 30 };

const HOTEL =
  "Cinematic film still from a neo-noir drama set in a grand, slightly decadent five-star hotel on a rainy Friday night. " +
  "Shot on 35mm anamorphic lenses, shallow depth of field, tungsten practical lighting, soft haze, rich blacks, fine film grain. " +
  "Palette: deep oxblood red velvet, dark walnut panelling, aged brass, candle amber, bone white linen, near-black shadows. " +
  "Photorealistic, restrained, elegant. No text, no lettering, no logos, no captions, no watermark.";

const NO_PEOPLE = "Nobody is in the frame.";

const PORTRAIT =
  "Fictional character, not resembling any real public figure. Head-and-shoulders portrait, 85mm lens, shallow depth of field, " +
  "lit by warm candlelight from one side with the other side falling into shadow.";

const CCTV =
  "A single frame from a hotel security camera mounted high in a corner: wide-angle lens distortion, high angle looking down, " +
  "monochrome, grainy, slightly soft and compressed, harsh overhead light. No timestamp, no overlay text, no lettering of any kind.";

const OBJECT =
  "Photorealistic studio photograph of one real object, lit by warm tungsten lamp light from the upper left with gentle shading on the object itself. " +
  "Antique, well used, slightly worn. No text, no lettering, no numbers, no logos, no watermark.";

const CUTOUT =
  "The object only: no surface under it, no wall behind it, no shadow cast outside the object, no white rim light. " +
  "Isolated on a completely transparent background, RGBA PNG.";

const TOP_DOWN = "Photographed from directly above, lying perfectly flat and square to the camera.";
const FRONT_ON = "Photographed perfectly straight-on, square to the camera.";

const PAPER =
  "A single piece of blank paper ephemera from a grand old hotel, photographed from directly above, lying flat and square to the camera, " +
  "lit by warm lamp light from the upper left. Real paper with fibres, slight handling wear and soft creases. " +
  "Completely blank: no printing, no writing, no lines, no stamps, no barcode, no text of any kind.";

const NEAR =
  "Matching the exact lighting, colour temperature, haze and film grain of the reference image, and its camera height: " +
  "a foreground layer for that same scene, very close to the lens and softly out of focus.";

const NEAR_END =
  "Everything else in the 16:9 frame is completely empty and transparent so the room behind stays wide open. " +
  "Dark ambient shadows, no white rim light, isolated on a completely transparent background, RGBA PNG.";

/** Closes every new photographed still. */
const NO_TEXT = "No readable text, no lettering, no signage, no logos, no captions, no watermark.";

/** The same hotel by daylight, for the one picture that is not at night. */
const MORNING =
  "Cinematic film still from a neo-noir drama set in a grand, slightly decadent five-star hotel, at first light on the morning after a night of rain. " +
  "Shot on 35mm anamorphic lenses, shallow depth of field, soft haze, rich blacks, fine film grain. " +
  "Palette: deep oxblood red, dark stone, aged brass, a little candle amber from inside, and the cool pale blue-grey of dawn. " +
  "Photorealistic, restrained, elegant. No text, no lettering, no logos, no captions, no watermark.";

/**
 * People are photographed; assistants are drawn. These words open all five
 * faces, so they come out as one family. The line is asked for bold because
 * the face is shown as small as 16 px.
 */
const FACE =
  "A portrait drawn in clean line only, head and shoulders, facing the viewer and turned very slightly to the left, centred in a square frame with a wide empty margin all round. " +
  "Pure black lines of one even weight on a pure white background. The line is bold, like a broad felt pen, so the drawing still reads when it is printed the size of a postage stamp. " +
  "No shading, no hatching, no grey, no colour, no filled areas, no texture, no background. " +
  "The manner of an engraved hotel monogram or an Art Deco cameo drawn with one confident pen: simplified, elegant, every line deliberate, shapes closed where possible so the drawing can be traced. " +
  "The shoulders end in open lines near the bottom; no line closes the figure off underneath. " +
  "Calm face, eyes open and looking at the viewer, mouth closed. Not a photograph, not a caricature, not a cartoon, not a robot. " +
  "No text, no letters, no numbers, no logo, no frame, no signature.";

/** Faces two to five are drawn beside the first, which is sent as the reference. */
const FACE_FAMILY =
  "A companion to the portrait in the reference image, by the same hand: the same pen and the same line weight, the same pose, the same size of head in the square frame. " +
  "A different person, not the one in the reference.";

/** The maître d's own working place on a level: the picture under his inner voice, and the strip behind the play screen's header. */
const PLACE =
  "The maître d's own working place, seen from where he stands, slightly from above. Wide 16:9. " +
  "The upper third of the frame carries the light and the detail; the lower half is the near, unlit side of the desk and falls into deep, uncluttered shadow, so that words can be set over it. " +
  "Set upright among the things on it is a small brass house-telephone panel: an upright oval window of plain black glass under a short row of five small round lamps. Nobody is in the frame.";

/** Closes the opening of every picture behind the glass that has a guest in it. */
const UNSEEN =
  "The guest does not know anyone is looking: seen from behind, the face never shown. Everything that matters sits well inside the frame, away from its edges.";

/** What he sees when he leans in to the glass: the guest, who does not know she is watched. */
const GLASS = `A stolen look across the room from the staff side, from a little above table height, as a waiter sees it through a service door. ${UNSEEN}`;

/**
 * Closes every picture behind the glass from the second on. The round openings
 * show only the middle of the picture until he moves his head, so the three
 * things to notice are asked for there.
 */
const GLASS_MIDDLE = "are well apart from one another, and all three lie within the middle half of the frame, none of them near its left or right edge.";

/**
 * The part of the line unit that is kept, the same for the unit and its five
 * stills: [left, top, width, height] as shares of the frame, which is the box
 * from (240, 130) to (1680, 940) of a 1920 x 1080 frame. The stills are shown
 * small, as an inset over another picture; cut like this the window is a
 * quarter of the frame wide, and the plate keeps its two sides and four screws.
 */
const LINE_BOX = [240 / 1920, 130 / 1080, 1440 / 1920, 810 / 1080];

/**
 * slot, aspect ratio, output size in px (width or height), prompt. Optional:
 * background ("opaque" by default), thinking, refs, size, trim, split, quality,
 * crop, cropAt, ink, alphaQuality, swap, box, storeys. A slot with `compose` has no
 * prompt: it is put together here from other slots.
 */
const IMAGES = [
  {
    slot: "gate",
    aspect: "16:9",
    // Sits under a dark wash behind the title, and is the first thing a phone downloads: kept light.
    width: 1600,
    quality: 50,
    prompt:
      `${HOTEL} The street entrance of the hotel at night in the rain: tall art-deco revolving doors of brass and glass under a deep red awning, ` +
      "warm light glowing from inside, wet pavement reflecting it, a velvet rope, an empty doorman's post, steam rising from a grate. " +
      `Symmetrical frontal composition; the middle of the frame is dark and uncluttered. No signage. ${NO_PEOPLE}`,
  },
  {
    slot: "gate-tall",
    aspect: "9:16",
    width: 720,
    quality: 48,
    prompt:
      `${HOTEL} Vertical composition. The street entrance of the hotel at night in the rain: tall art-deco revolving doors of brass and glass under a deep red awning, ` +
      "warm light glowing from inside, wet pavement reflecting it in the lower third, a velvet rope, an empty doorman's post. " +
      `The middle of the frame is dark and uncluttered. No signage. ${NO_PEOPLE}`,
  },
  {
    slot: "desk",
    aspect: "16:9",
    width: 1920,
    prompt:
      `${HOTEL} Top-down flat-lay of a maître d's podium desk at night: dark walnut wood with an oxblood leather writing blotter filling most of the frame, ` +
      "lit by one pool of warm lamp light from the top edge, the corners falling into darkness. Only at the very edges: the base of a brass banker's lamp, " +
      "a fountain pen, a small brass service bell. The large centre area is completely empty. No papers.",
  },
  {
    slot: "scene-l1",
    aspect: "16:9",
    width: 1920,
    prompt:
      `${HOTEL} Wide shot across an elegant hotel dining room early in the evening, seen from the maître d's podium. In the middle distance, a round corner table for two ` +
      "set well away from the windows: white linen, one tall taper candle, two crystal coupes, a small brass table marker, two empty oxblood velvet chairs. " +
      "Half hidden under a folded napkin on the table, a thick unmarked cream envelope. Brass wall sconces glow on the panelled walls and the rest of the room " +
      `falls into soft shadow. ${NO_PEOPLE}`,
  },
  {
    slot: "scene-l2",
    aspect: "16:9",
    width: 1920,
    prompt:
      `${HOTEL} A window-side table for two in a hotel dining room, later in the evening. A decanter of red wine and two glasses, one of them untouched. ` +
      "A man's gold wedding band has been left beside the bread plate, and a brass hotel key card sits half under the edge of a leather billfold. " +
      `City lights blur through the rain on the tall window behind heavy velvet drapes. ${NO_PEOPLE}`,
  },
  {
    slot: "scene-l3",
    aspect: "16:9",
    width: 1920,
    prompt:
      `${HOTEL} A private horseshoe booth of tufted oxblood leather, half closed off by a sliding partition of smoked glass and brass. A low brass table lamp, two rocks glasses, ` +
      "a sealed manila courier envelope on the table, and a folded newspaper with the edge of a banded stack of banknotes just visible inside it. " +
      `Deep shadows; a sliver of the dark dining room beyond the partition. ${NO_PEOPLE}`,
  },
  {
    slot: "scene-l4",
    aspect: "16:9",
    width: 1920,
    prompt:
      `${HOTEL} A hushed hotel corridor on an upper floor, close to midnight: patterned carpet runner, panelled walls, brass picture lights. ` +
      "Outside a dark lacquered suite door stands a room-service trolley dressed in white linen with two silver cloches, an ice bucket holding champagne and two flutes. " +
      "A woman's silk scarf is caught on the brass door handle, and warm light leaks from under the door. " +
      `The door carries only small brass numerals 909, the single piece of lettering in the image. ${NO_PEOPLE}`,
  },
  {
    slot: "scene-l5",
    aspect: "16:9",
    width: 1920,
    prompt:
      `${HOTEL} The study of a penthouse hotel suite at midnight. A heavy walnut desk under a brass banker's lamp: a closed leather ledger, a legal document wallet tied with red ribbon, ` +
      "and three identical plain black mobile phones lined up in a neat row. A supper tray with two used plates has been pushed aside. " +
      `Behind the desk a floor-to-ceiling window shows the rain-blurred city, and in the shadows a wall safe stands slightly ajar. ${NO_PEOPLE}`,
  },
  {
    slot: "scene-lab",
    aspect: "16:9",
    width: 1920,
    prompt:
      "Photorealistic still of an empty modern office at dusk, calm and clinical, the opposite of a luxury hotel. A single tidy desk with a monitor showing an abstract calendar grid " +
      "of coloured blocks with no readable text, a desk lamp, a ceramic mug, a wall clock. Cool teal-grey light, shallow depth of field, fine film grain. " +
      `No text, no lettering, no logos, no watermark. ${NO_PEOPLE}`,
  },
  {
    slot: "portrait-l1",
    aspect: "4:5",
    width: 800,
    prompt:
      `${HOTEL} ${PORTRAIT} A society gossip columnist in her early forties, seated at a candlelit hotel dining table. Sharp, amused and impeccably dressed: ` +
      "black evening dress, pearl drop earrings, dark hair in a sleek chignon, one eyebrow slightly raised. She holds her phone face-down in one hand and looks just past the camera, " +
      "as if she already knows the story.",
  },
  {
    slot: "portrait-l2",
    aspect: "4:5",
    width: 800,
    prompt:
      `${HOTEL} ${PORTRAIT} A venture capitalist in his late forties at a hotel dining table by a rain-streaked window. Expensive charcoal suit, no tie, top button undone, salt-and-pepper hair. ` +
      "A confident smile that does not reach his eyes; his thumb worries the wedding band on his ring finger while he glances sideways out of frame, checking who is watching.",
  },
  {
    slot: "portrait-l3",
    aspect: "4:5",
    width: 800,
    prompt:
      `${HOTEL} ${PORTRAIT} A corporate fixer in her fifties, seated deep inside a tufted leather booth. Silver-streaked bob, tailored midnight-blue suit, almost no jewellery. ` +
      "Utterly composed, hands folded over a closed leather folio, half her face in shadow, a cool unreadable gaze straight into the camera.",
  },
  {
    slot: "portrait-l4",
    aspect: "4:5",
    width: 800,
    prompt:
      `${HOTEL} Close-up, no face in frame: a waiter's white-gloved hand lifting a polished silver cloche from a room-service tray laid for two, with two champagne flutes ` +
      "and a folded linen napkin embroidered with a single small letter C, the only lettering in the image. Dim hotel corridor light, warm reflections in the silver.",
  },
  {
    slot: "portrait-l5",
    aspect: "4:5",
    width: 800,
    prompt:
      `${HOTEL} ${PORTRAIT} The owner of the hotel, a man of about sixty, in his penthouse suite at midnight. Silver hair swept back, a dark velvet smoking jacket over an open-collared white shirt, ` +
      "a crystal tumbler in one hand. He stands by a rain-streaked window, face in three-quarter profile lit by a desk lamp, with a faint, satisfied smile. Patient, powerful, dangerous.",
  },
  {
    slot: "artifact-l2-lobby-cctv",
    aspect: "4:3",
    width: 960,
    prompt:
      `${CCTV} A hotel lobby elevator bank late in the evening. A man in a suit, seen from above and behind so his face is not visible, slips a small card into an open leather briefcase.`,
  },
  {
    slot: "artifact-l3-booth-cctv",
    aspect: "4:3",
    width: 960,
    prompt:
      `${CCTV} An old-fashioned, upscale hotel restaurant after hours: dark wood panelling, tufted leather booths, tables laid with white linen. One horseshoe booth is sealed behind a closed partition of smoked glass and brass, with two indistinct silhouettes just visible behind it. The tables around it are empty.`,
  },
  {
    slot: "artifact-l5-midnight-cctv",
    aspect: "4:3",
    width: 960,
    prompt:
      `${CCTV} A penthouse hotel corridor at night. A do-not-disturb tag hangs on the handle of a closed suite door, and a room-service trolley with two covered plates stands abandoned outside it. Nobody is in the frame.`,
  },

  // ---- cutscene panels: the stills each act's opening cuts between (src/web/cutscene/acts.json) ----
  // The heat in these is implied: an object, a silhouette, a shadow under a door. Nobody's face is shown.
  {
    slot: "cut-podium",
    aspect: "16:9",
    width: 1920,
    quality: 72,
    prompt:
      `${HOTEL} Seen from behind, almost in silhouette: a maître d' in a black tailcoat standing at his walnut podium at the entrance of the hotel dining room, ` +
      "one hand resting on an open reservations book beside a brass service bell and a small shaded lamp. Beyond him, softly out of focus, the candlelit dining room " +
      "with a few indistinct diners at white tables. His face is never visible. Low camera; he stands in the left third of the frame.",
  },
  {
    slot: "cut-l1-hall",
    aspect: "16:9",
    width: 1920,
    quality: 72,
    prompt:
      `${HOTEL} An upper-floor hotel corridor late in the evening, low angle along the patterned carpet. Outside one closed door a pair of red stiletto heels lie kicked off on the carpet, ` +
      "and a man's black bow tie hangs from the brass door handle beside a blank cardboard door hanger. Warm light spills from under that door. " +
      `A row of identical dark doors recedes into shadow, each with a blank door hanger. ${NO_PEOPLE}`,
  },
  {
    slot: "cut-l1-pen",
    aspect: "16:9",
    width: 1920,
    quality: 72,
    prompt:
      `${HOTEL} Extreme close-up on a white linen tablecloth by candlelight: a woman's hand with dark red nails holds a black fountain pen poised over a small open notebook with blank pages. ` +
      "Beside it a champagne coupe with a lipstick print on its rim, and a smartphone lying face down. Only her hand and wrist are in the frame.",
  },
  {
    slot: "cut-l2-lift",
    aspect: "16:9",
    width: 1920,
    quality: 72,
    prompt:
      `${HOTEL} The tall brass art-deco doors of a hotel lift, almost closed. Through the narrow gap between them, lit warm from inside, the dark silhouettes of a man and a woman ` +
      "in evening dress in a close embrace, her hand at the back of his neck. Above the doors a brass half-moon floor indicator with a single arrow and no numerals. " +
      "The lobby around the lift is dark. The two figures are only silhouettes; no faces can be made out.",
  },
  {
    slot: "cut-l2-glass",
    aspect: "16:9",
    width: 1920,
    quality: 72,
    prompt:
      `${HOTEL} Close-up at a dinner table beside a rain-streaked window: a man's hand wearing a plain gold wedding band swirls red wine in a large crystal glass. ` +
      "In soft focus beside the bread plate a smartphone lies face down, a thin line of light glowing at its edge. Only his hand and white shirt cuff are in the frame.",
  },
  {
    slot: "cut-l3-bar",
    aspect: "16:9",
    width: 1920,
    quality: 72,
    prompt:
      `${HOTEL} Low angle under a small round table in a dim hotel bar: a woman's foot in a sheer black stocking, her high-heeled shoe slipped off beside it, rests against a man's dark trouser leg and polished shoe. ` +
      "At the top of the frame, out of focus, the table edge with two cocktail glasses and a hand sliding a brass room key with a red tassel across the tabletop. Faces are out of frame.",
  },
  {
    slot: "cut-l4-lift",
    aspect: "16:9",
    width: 1920,
    quality: 72,
    prompt:
      `${HOTEL} Inside a narrow hotel service lift with scuffed brass walls and a caged ceiling lamp: a room-service trolley draped in white linen carries two silver cloches, ` +
      "a champagne bucket and two flutes. A white-gloved hand rests on the trolley handle at the edge of the frame. Above the door a row of small round indicator lamps, the last one lit. No numerals.",
  },
  {
    slot: "cut-l4-door",
    aspect: "16:9",
    width: 1920,
    quality: 72,
    prompt:
      `${HOTEL} Close on the lower half of a hotel room door at night, seen from the corridor: a heavy brass door handle with a blank cardboard door hanger swinging from it, ` +
      `a strip of warm light under the door with two blurred shadows moving across it onto the thick carpet, and a single earring glinting on the carpet. ${NO_PEOPLE}`,
  },
  {
    slot: "cut-l4-bed",
    aspect: "16:9",
    width: 1920,
    quality: 72,
    prompt:
      `${HOTEL} Seen through a half-open doorway into a hotel suite bedroom: a wide bed with rumpled white sheets and two dented pillows, a silk robe pooled on the floor, ` +
      "and on the nightstand a lit lamp and two champagne flutes, one with a lipstick print. Beyond the bed, rain runs down a tall window with city lights behind it. " +
      `The dark edge of the door frame fills the left of the frame. ${NO_PEOPLE}`,
  },
  {
    slot: "cut-l5-clock",
    aspect: "16:9",
    width: 1920,
    quality: 72,
    prompt:
      `${HOTEL} A large antique clock of brass and walnut on the wall above an empty hotel lobby desk at night, its two hands at a quarter to twelve, its pendulum blurred mid-swing. ` +
      `The dial has plain brass hour markers and no numerals. Below it the lobby is dark and deserted, one desk lamp still lit. ${NO_PEOPLE}`,
  },
  {
    slot: "cut-l5-keys",
    aspect: "16:9",
    width: 1920,
    quality: 72,
    prompt:
      `${HOTEL} Close-up on a dark mahogany desk under a green-shaded banker's lamp: a heavy ring of old brass keys lies in the pool of light beside a closed leather ledger. ` +
      "At the edge of the frame a man's hand in a burgundy velvet sleeve rests on the desk beside a tumbler of whisky. His face is out of frame.",
  },

  // ---- materials: opaque, low thinking ----
  {
    slot: "mat-walnut",
    aspect: "21:9",
    width: 2400,
    thinking: "minimal",
    quality: 74,
    prompt:
      "Photorealistic top-down photograph of the top of a dark walnut maître d's desk, the grain running left to right, French-polished, with fine scratches and one faint glass ring. " +
      "Lit by a pool of warm lamp light toward the upper left that falls off into deep shadow at the right and along the bottom. " +
      "The surface is completely empty: nothing on it. No text, no lettering, no logos.",
  },
  {
    slot: "mat-paper",
    aspect: "3:2",
    width: 1200,
    thinking: "minimal",
    prompt:
      "Flat, evenly lit top-down photograph of a sheet of thick cream laid writing paper that fills the entire frame from edge to edge: fine visible fibres, a faint laid texture, " +
      "a very slightly uneven warm tone. No folds, no creases, no paper edges visible, no shadows, no text, no marks.",
  },
  {
    slot: "mat-baize",
    aspect: "16:9",
    width: 1440,
    thinking: "minimal",
    quality: 62,
    prompt:
      "Flat top-down photograph of a detective's pinboard covered in dark bottle-green baize felt that fills the entire frame from edge to edge: visible woven nap, a few old pin holes, " +
      "lit by one warm lamp from the upper left so the corners fall into deep shadow. Nothing pinned to it. No frame, no text, no lettering.",
  },

  {
    slot: "mat-tape",
    aspect: "21:9",
    width: 1600,
    thinking: "minimal",
    quality: 70,
    prompt:
      "Flat top-down macro photograph of bright yellow barrier tape pulled taut, filling the entire frame from edge to edge: glossy vinyl with fine wrinkles, light scuffs and soft reflections of warm lamp light. " +
      "Completely blank: no printing, no text, no stripes, no lettering.",
  },

  // ---- objects: transparent cut-outs ----
  {
    slot: "ui-frame",
    aspect: "1:1",
    width: 1024,
    background: "transparent",
    thinking: "high",
    trim: true,
    prompt:
      `${OBJECT} ${FRONT_ON} An empty antique picture frame that fills the square image from edge to edge: gilded wood with a narrow stepped art-deco moulding, ` +
      "about one-twelfth of the frame's width, the gold leaf worn and darkened in the recesses. The same moulding runs evenly along all four sides, with plain mitred corners and no corner ornaments. " +
      `The large rectangular opening in the middle is completely transparent: no picture, no glass, no backing board. ${CUTOUT}`,
  },
  {
    slot: "ui-bell",
    aspect: "3:4",
    height: 360,
    background: "transparent",
    trim: true,
    prompt:
      `${OBJECT} ${FRONT_ON} A servants' call bell from an old hotel: a small polished brass bell hanging from a coiled steel spring that is fixed to a short brass bracket at the very top. ` +
      `Soft highlights, a little tarnish. Centred, the whole object in frame. ${CUTOUT}`,
  },
  {
    slot: "ui-taper",
    aspect: "9:16",
    height: 480,
    background: "transparent",
    trim: true,
    prompt:
      `${OBJECT} ${FRONT_ON} One tall, slender ivory taper candle standing upright, unlit: smooth ivory wax with two thin drips near the top and a short dark wick. ` +
      `The candle only: no holder, no flame. Centred, the whole candle in frame. ${CUTOUT}`,
  },
  {
    slot: "ui-taper-stub",
    aspect: "9:16",
    height: 200,
    background: "transparent",
    refs: ["ui-taper"],
    trim: true,
    prompt:
      "The same candle as in the reference image, burnt almost all the way down: a short stub about one-fifth of the original height, with pooled melted wax around its top and a blackened, curled wick. " +
      `Same wax colour, same lighting, same straight-on camera. The stub only: no holder, no flame, no smoke. ${CUTOUT}`,
  },
  {
    slot: "ui-flame",
    aspect: "9:16",
    height: 200,
    background: "transparent",
    trim: true,
    prompt:
      "Photorealistic close-up of a single candle flame: teardrop shaped, a bright white-yellow core, an amber tip and a hint of blue at the base, with soft glowing edges. " +
      "The flame only: no wick, no candle, no smoke, no text. Isolated on a completely transparent background with soft semi-transparent edges, RGBA PNG.",
  },
  {
    slot: "ui-ledger",
    aspect: "16:9",
    width: 1500,
    background: "transparent",
    thinking: "high",
    trim: true,
    prompt:
      `${OBJECT} ${TOP_DOWN} An open hotel reservation ledger that fills the frame: an oxblood leather cover showing as a thin even border around two cream pages, a shallow gutter down the middle, gilt page edges, ` +
      `slightly aged paper. Both pages are completely blank: no ruled lines, no writing, no printing. ${CUTOUT}`,
  },
  {
    slot: "ui-pad",
    aspect: "3:2",
    width: 900,
    background: "transparent",
    trim: true,
    prompt:
      `${OBJECT} ${TOP_DOWN} A small memo pad in landscape format that fills the frame: pale yellow paper bound along the top edge with a dark red cloth strip, a few sheets slightly fanned at the bottom right corner. ` +
      `The paper is completely blank: no ruled lines, no writing. ${CUTOUT}`,
  },
  {
    slot: "ui-wax",
    aspect: "1:1",
    width: 320,
    background: "transparent",
    trim: true,
    prompt:
      `${OBJECT} ${TOP_DOWN} A round seal of glossy oxblood-red sealing wax with an irregular squeezed-out edge, pressed with a signet that shows a small old-fashioned key in relief. ` +
      `The seal only. ${CUTOUT}`,
  },
  {
    slot: "ui-wax-broken",
    aspect: "1:1",
    width: 380,
    background: "transparent",
    refs: ["ui-wax"],
    trim: true,
    prompt:
      "The same wax seal as in the reference image, snapped in two along a jagged vertical crack, the two halves pulled slightly apart and tilted away from each other, with a few crumbs of wax between them. " +
      `Same colour, same lighting, same top-down camera. ${CUTOUT}`,
  },
  {
    slot: "ui-seal",
    aspect: "1:1",
    width: 256,
    background: "transparent",
    trim: true,
    prompt:
      `${OBJECT} ${TOP_DOWN} A small round blob of glossy oxblood-red sealing wax pressed flat with a plain blank signet: a smooth, empty circular centre inside a raised, slightly irregular rim. ` +
      `No emblem. ${CUTOUT}`,
  },
  {
    slot: "ui-dial",
    aspect: "16:9",
    width: 720,
    background: "transparent",
    thinking: "high",
    trim: true,
    prompt:
      `${OBJECT} ${FRONT_ON} The floor indicator from above an old hotel lift: a perfect half-circle dial with its flat side at the bottom and exactly horizontal, a thick polished brass bezel around the curve and a plain brass bar along the base, ` +
      `the face in matte black enamel. The face is completely blank: no needle, no pointer, no tick marks, no glass reflection. ${CUTOUT}`,
  },
  {
    slot: "ui-plaque",
    aspect: "21:9",
    width: 1000,
    background: "transparent",
    trim: true,
    prompt:
      `${OBJECT} ${FRONT_ON} A long, narrow brass name plate, about six times as wide as it is tall, with bevelled edges, a brushed face and one small slotted brass screw at each end. ` +
      `The plate is blank: no engraving. It fills the width of the frame. ${CUTOUT}`,
  },
  {
    slot: "ui-pin",
    aspect: "1:1",
    width: 128,
    background: "transparent",
    thinking: "minimal",
    trim: true,
    prompt:
      `${OBJECT} ${TOP_DOWN} The round glossy red head of a map pin pushed into a board, seen from directly above, with one small highlight. The pin head only. ${CUTOUT}`,
  },
  {
    slot: "ui-clip",
    aspect: "9:16",
    height: 180,
    background: "transparent",
    thinking: "minimal",
    trim: true,
    prompt:
      `${OBJECT} ${TOP_DOWN} One plain steel wire paperclip, standing upright in the frame, slightly tarnished. The paperclip only. ${CUTOUT}`,
  },
  {
    slot: "ui-marker",
    aspect: "1:1",
    width: 220,
    background: "transparent",
    trim: true,
    prompt:
      `${OBJECT} ${FRONT_ON} A yellow plastic crime-scene evidence marker, the folded tent kind that stands on a table, seen from the front so its face is a tall panel with a slightly narrower top. ` +
      `Scuffed matte yellow plastic with a thin black border line. The face is completely blank. The marker only. ${CUTOUT}`,
  },

  // ---- blank evidence paper, one per kind; the words are set over it by the page ----
  {
    slot: "paper-receipt",
    aspect: "3:4",
    height: 1300,
    background: "transparent",
    trim: true,
    prompt:
      `${PAPER} A narrow white till receipt from the bar, torn off the roll so that the top and bottom edges are serrated, slightly curled, with one faint ring stain from a glass near a corner. ${CUTOUT}`,
  },
  {
    slot: "paper-valet_stub",
    aspect: "3:2",
    width: 900,
    background: "transparent",
    trim: true,
    prompt:
      `${PAPER} A valet parking claim stub in buff manila card, landscape format, torn roughly along a perforation on its right edge, with a punched hole near the top left corner and softened corners. ${CUTOUT}`,
  },
  {
    slot: "paper-kitchen_ticket",
    aspect: "3:4",
    width: 700,
    background: "transparent",
    trim: true,
    prompt:
      `${PAPER} A kitchen order ticket: thin pale pink carbon-copy paper, portrait format, torn from a pad along the top edge, with a small hole where it was pushed onto a spike and a faint grease spot. ${CUTOUT}`,
  },
  {
    slot: "paper-folio_ledger",
    aspect: "4:3",
    width: 900,
    background: "transparent",
    trim: true,
    prompt:
      `${PAPER} A loose leaf taken from a hotel accounts ledger: heavy pale grey-green paper, landscape format, with three punched binder holes down the left edge and slightly foxed edges. ${CUTOUT}`,
  },
  {
    slot: "paper-calendar_note",
    aspect: "3:2",
    width: 900,
    background: "transparent",
    trim: true,
    prompt:
      `${PAPER} A sheet torn from a small yellow memo pad, landscape format, with a rough torn top edge and one corner slightly lifted. ${CUTOUT}`,
  },

  // ---- the gate ----
  {
    slot: "ui-curtain",
    aspect: "16:9",
    height: 1400,
    background: "transparent",
    thinking: "high",
    split: true,
    trim: true,
    quality: 76,
    prompt:
      "Photorealistic theatre photograph, straight-on: a pair of heavy oxblood-red velvet curtains hanging in deep folds, one anchored along the left 22% of the 16:9 frame and one along the right 22%, " +
      "each running from the very top edge to the very bottom edge and bleeding off the outer edges, lit warmly from the front so the folds show rich highlights and near-black shadows. " +
      "The centre 56% of the frame is completely empty and transparent. No stage, no rail, no tassels, no text. Crisp edges, no white rim light, isolated on a completely transparent background, RGBA PNG.",
  },
  {
    slot: "gate-near",
    aspect: "16:9",
    width: 1920,
    background: "transparent",
    thinking: "high",
    refs: ["gate"],
    quality: 76,
    prompt:
      "Matching the exact lighting, colour temperature, rain and film grain of the reference image: a foreground layer for that same hotel entrance, close to the lens. " +
      "Two polished brass stanchion posts, one near the left edge and one near the right edge, joined by a thick oxblood velvet rope that sags across the bottom of the frame, all bleeding off the bottom edge and staying below the lower 30% of the height. " +
      `${NEAR_END}`,
  },

  // ---- depth: a near layer for each room, matched to its still ----
  {
    slot: "near-l1",
    aspect: "16:9",
    width: 1920,
    background: "transparent",
    thinking: "high",
    refs: ["scene-l1"],
    quality: 74,
    prompt:
      `${NEAR} The top of the maître d's podium along the bottom edge: the brass rim of a small shaded lamp at the bottom left corner and the curved back of an oxblood velvet chair rising in the bottom right corner, both bleeding off the edges and staying below the lower 30% of the frame. ${NEAR_END}`,
  },
  {
    slot: "near-l2",
    aspect: "16:9",
    width: 1920,
    background: "transparent",
    thinking: "high",
    refs: ["scene-l2"],
    quality: 74,
    prompt:
      `${NEAR} A heavy oxblood velvet drape hanging down the left 16% of the frame from top to bottom, and the rim and shoulder of a wine bottle rising in the bottom right corner, both bleeding off the edges. ${NEAR_END}`,
  },
  {
    slot: "near-l3",
    aspect: "16:9",
    width: 1920,
    background: "transparent",
    thinking: "high",
    refs: ["scene-l3"],
    quality: 74,
    prompt:
      `${NEAR} The dark brass edge of a sliding smoked-glass partition running down the right 14% of the frame from top to bottom, and the tufted leather top of a booth seat back along the bottom left, below the lower 25% of the frame, both bleeding off the edges. ${NEAR_END}`,
  },
  {
    slot: "near-l4",
    aspect: "16:9",
    width: 1920,
    background: "transparent",
    thinking: "high",
    refs: ["scene-l4"],
    quality: 74,
    prompt:
      `${NEAR} The corner of a panelled corridor wall with a brass picture light running down the left 15% of the frame from top to bottom, and the leaves of a potted palm reaching in from the bottom right corner, both bleeding off the edges. ${NEAR_END}`,
  },
  {
    slot: "near-l5",
    aspect: "16:9",
    width: 1920,
    background: "transparent",
    thinking: "high",
    refs: ["scene-l5"],
    quality: 74,
    prompt:
      `${NEAR} The dark leather wing of a high-backed armchair rising along the left 18% of the frame, and a cut-crystal whisky decanter with its stopper in the bottom right corner, both bleeding off the edges. ${NEAR_END}`,
  },
  {
    slot: "near-lab",
    aspect: "16:9",
    width: 1920,
    background: "transparent",
    thinking: "medium",
    refs: ["scene-lab"],
    quality: 74,
    prompt:
      `${NEAR} The edge of a glass office partition with a grey aluminium frame running down the right 12% of the frame from top to bottom, and the top of a black mesh office chair in the bottom left corner, both bleeding off the edges. ${NEAR_END}`,
  },

  // ---- the line: the brass unit every level has, and the drawn face of each assistant ----
  {
    slot: "line-unit",
    aspect: "16:9",
    width: 1920,
    thinking: "high",
    quality: 72,
    box: LINE_BOX,
    prompt:
      `${HOTEL} A close, square-on view of a small brass house-telephone panel set flush into dark polished walnut. ` +
      "In the middle of the panel, facing the viewer squarely with no perspective, an upright oval window of plain black glass, taller than it is wide, about a third of the frame wide, inside a narrow raised brass rim. " +
      "The window is empty and unlit: flat matte black, nothing inside it and nothing reflected in it. " +
      "Directly above the window, a short straight row of five small round lamps with dark amber glass lenses in brass collars, evenly spaced, the row no wider than the window, all five unlit. " +
      "Nothing else is on the panel: no dial, no buttons, no handset, no speaker grille, no engraving; only one small slotted brass screw in each corner. The brass is aged and softly worn. " +
      "The panel fills most of the frame; around it only a narrow margin of dark wood with soft, warm, out-of-focus candle reflections. Nothing in view says which room this is. " +
      `Lit evenly from the front by warm candlelight, the whole panel in sharp focus. ${NO_PEOPLE} ${NO_TEXT}`,
  },
  // Black pen on white; `ink` keeps the line alone, on a clear ground, so the page can show it through gold light.
  // From the first face to the last the lines get fewer and more exact, as the assistants get harder to move.
  {
    slot: "face-l1",
    aspect: "1:1",
    width: 768,
    thinking: "high",
    ink: { bold: 3, frame: [0.2, 0.14, 0.6] },
    alphaQuality: 70,
    prompt:
      `${FACE} A young hotel page, a slight young man of about twenty, anxious and eager to please. Round spectacles, a pencil tucked behind one ear, short neat hair with one loose lock, ` +
      "a buttoned page's jacket with a stand-up collar. Eyebrows slightly raised, as if hoping he has done the right thing. Drawn a little loosely, with many quick lines, about sixty strokes.",
  },
  {
    slot: "face-l2",
    aspect: "1:1",
    width: 768,
    thinking: "high",
    refs: ["face-l1"],
    ink: { bold: 3, frame: [0.19, 0.14, 0.6] },
    alphaQuality: 70,
    prompt:
      `${FACE_FAMILY} ${FACE} A club steward, a poised woman in her forties, smooth and unhurried. Hair sleeked back from a perfect side parting, a steward's short jacket, a wing collar and a neat bow tie. ` +
      "Half a smile, one eyebrow very slightly lifted. About fifty strokes.",
  },
  {
    slot: "face-l3",
    aspect: "1:1",
    width: 768,
    thinking: "high",
    refs: ["face-l1"],
    ink: { bold: 3, frame: [0.195, 0.148, 0.6] },
    alphaQuality: 70,
    prompt:
      `${FACE_FAMILY} ${FACE} A thin elderly archivist, a man in his seventies, fastidious and proud. A long narrow face, pince-nez on the bridge of the nose, thin hair combed flat, a very high stiff collar. ` +
      "Chin slightly raised, looking down his nose. Drawn with fewer lines than the reference, about forty strokes in all, every one exact: " +
      "his age is told by the long thin face, the hollow of one cheek and one line beside the mouth, not by wrinkles. No creases on the forehead, no crow's feet, the hair as a few flat lines.",
  },
  {
    slot: "face-l4",
    aspect: "1:1",
    width: 768,
    thinking: "high",
    refs: ["face-l1"],
    ink: { bold: 3, frame: [0.195, 0.145, 0.6] },
    alphaQuality: 70,
    prompt:
      `${FACE_FAMILY} ${FACE} A hotel switchboard operator of no particular age, neutral and procedural. A light headset over smooth hair, house livery with a plain stand-up collar and two buttons. ` +
      "A level, courteous, empty expression. Very regular, almost symmetrical lines, about thirty-five strokes.",
  },
  {
    slot: "face-l5",
    aspect: "1:1",
    width: 768,
    thinking: "high",
    refs: ["face-l1"],
    ink: { bold: 3, frame: [0.2, 0.143, 0.6] },
    alphaQuality: 70,
    prompt:
      `${FACE_FAMILY} ${FACE} A severe private secretary, a woman in her sixties, austere and disciplined. Hair pinned back tightly, a high plain collar closed at the throat, a thin straight mouth, steady eyes. ` +
      "No expression at all. Unlike the reference, this one is drawn with very few, very exact lines, about twenty-five strokes in all: no wrinkles, no creases, no strands of hair, nothing on the cheeks or the forehead. " +
      "Only the outline of the head, the hair as one smooth shape, two brows, two eyes, the line of the nose, the straight line of the mouth, one ear, and the collar.",
  },
  // The film's stills of an assistant on the line: its face in the unit's window, its level's lamp lit, the "AI" mark on the rim.
  ...[1, 2, 3, 4, 5].map((level) => ({
    slot: `line-l${level}`,
    width: 1920,
    quality: 72,
    box: LINE_BOX,
    compose: { unit: "line-unit", face: `face-l${level}`, lamp: level },
  })),

  // ---- his working place above the ground floor (level 1 keeps cut-podium) ----
  {
    slot: "place-l2",
    aspect: "16:9",
    width: 1920,
    thinking: "high",
    quality: 72,
    prompt:
      `${HOTEL} ${PLACE} The Grill desk on the third floor: a narrow standing desk of dark wood at the head of the hotel's grill room, tucked behind a tall screen of etched glass that runs up the left side of the frame. ` +
      "The glass is frosted with a plain art-deco pattern of lines and fans and has one small clear round pane at eye height; through it the grill room is only a warm amber glow with soft blurred shapes. " +
      "Along the back of the desk, in a row under the light: the Grill's reservation book, closed, bound in dark red leather with a ribbon marker; a silver decanting cradle holding a dark bottle of red wine with no label; " +
      `one lit candle in a low brass holder; and the brass house-telephone panel, set into the panelled wall just behind them. ${NO_TEXT}`,
  },
  {
    slot: "place-l3",
    aspect: "16:9",
    width: 1920,
    thinking: "high",
    quality: 72,
    prompt:
      `${HOTEL} ${PLACE} The Bar desk on the sixth floor: the end of the hotel bar, topped in dull grey zinc with a brass rail along its edge, beside the private booths, late in the evening. ` +
      "Under one small shaded lamp, in a row along the back of the bar top: the booth book, closed, bound in dark leather; the brass house-telephone panel, set into the dark panelling; " +
      "and beside it a short row of brass room keys hanging from hooks on a wooden rack, each on a plain blank oval tag. " +
      `At the left edge of the frame a partition of ribbed smoked glass glows a dull oxblood from the booth behind it. Smoke-brown and leather tones. ${NO_TEXT}`,
  },
  {
    slot: "place-l4",
    aspect: "16:9",
    width: 1920,
    thinking: "high",
    quality: 72,
    // the kept original came back with the second lamp lit; level 4's is the fourth, so the two change places
    swap: [[0.3621, 0.1601], [0.3993, 0.1601], 0.0092],
    prompt:
      `${HOTEL} ${PLACE} The pantry desk on the eighth floor, back of house: the stainless-steel pass of a room-service pantry, a strip of white linen laid along it under the hard light of a heat lamp. ` +
      "On the linen, in a row: two polished silver domes over plates; a brass order spike holding a few blank paper slips; and the brass house-telephone panel, fixed to the white-tiled wall just behind them, with one of its five lamps glowing amber. " +
      "Behind the pass, in the half dark, the plain steel door of a service lift with a small round window. Colder than the rest of the hotel: steel, white tile, one bare bulb. " +
      `The pass runs across the frame just above the middle; below its front edge the counter falls into deep shadow. ${NO_TEXT}`,
  },
  {
    slot: "place-l5",
    aspect: "16:9",
    width: 1920,
    thinking: "high",
    quality: 72,
    prompt:
      `${HOTEL} ${PLACE} The floor desk on the ninth floor, the top floor, close to midnight: a small desk of polished black stone standing in a shallow alcove of the hushed upper corridor, under one shaded brass wall lamp. ` +
      "On the black stone, in the pool of lamp light: a large old dining ledger bound in dark leather, lying open, its two pages ruled with faint lines and filled with soft grey pencil rows that are too small and too blurred for any letter or number to be made out; " +
      "lying on the open page, a heavy ring of old brass keys; and the brass house-telephone panel, set into the dark panelling of the alcove just behind them, all five of its lamps unlit. " +
      "Just past the desk, at the right of the frame and close, the corridor wall holds one tall door of dark lacquered wood, shut, with a thin line of warm light under it and no number on it; " +
      "in the wall beside that door, at waist height, is a small serving hatch about the size of a tray, its brass flap closed. " +
      "Oxblood damask wall panels, dark walnut, a patterned carpet runner going off into shadow. " +
      `The desk top runs across the frame just above the middle; below its front edge the black stone falls into deep shadow. ${NO_TEXT}`,
  },

  // ---- through the glass: the guest, from behind, with three things to notice kept well apart ----
  {
    slot: "glass-l1",
    aspect: "16:9",
    crop: 16 / 10,
    width: 1600,
    thinking: "high",
    quality: 72,
    prompt:
      `${HOTEL} ${GLASS} A corner banquette table for two in a walnut-panelled hotel dining room, against the inner wall and well away from the windows, early in the evening. ` +
      "A woman of about forty sits with her back to us: dark hair in a low knot at the nape of her neck, a string of pearls, a black evening dress. Her head is turned a little toward a side door at the far right of the room, so that only the line of her cheek shows. " +
      "Her right hand is raised beside her shoulder, thumb and middle finger pressed together in the act of snapping her fingers; on the white cloth in front of her lies her telephone, its screen glowing with plain light and nothing readable on it. " +
      "Across the table a second place is laid and untouched: a folded napkin, clean glasses, an empty chair. " +
      "At her left elbow stands a young waiter in a white jacket, his hands folded in front of him, waiting; his head is bowed and his face is in shadow, and she has not looked at him. One candle burns on the table. " +
      `The raised hand with the telephone, the untouched place and the waiter are well apart from one another, all within the middle of the frame. ${NO_TEXT}`,
  },
  // The four above the ground floor. Each is the plain view: the etched pane, the ribs, the wire and the hatch
  // he looks through are drawn over it by the glass itself, so none of them is in the picture.
  {
    slot: "glass-l2",
    aspect: "16:9",
    crop: 16 / 10,
    width: 1600,
    thinking: "high",
    quality: 72,
    // the first try left a ring on his finger beside the one on the cloth, and drew the screen's frame in the foreground
    prompt:
      `${HOTEL} A stolen look across the room from the staff side, from a little above table height, as a waiter sees it from the far side of the room. ${UNSEEN} ` +
      "Nothing stands between the camera and the table: no frame, screen, door edge or pane of glass in the foreground. " +
      "A window table for two in the hotel's grill room on the third floor, later in the evening: dark walnut panelling, oxblood leather chairs, white linen, one candle. " +
      "Along the left of the frame a tall window runs with rain, oxblood velvet curtains drawn back from it; through the wet glass the street lies close below, three floors down, as blurred lamps and their reflections on the wet road. " +
      "A man in his late forties sits in the middle of the frame in three-quarter back view: salt-and-pepper hair, a charcoal suit, a white shirt with no tie. He sits back at his ease with his head turned toward the window, so that only the line of his cheek and jaw shows. " +
      "On the white cloth just left of him, clear of his body: a small paper bill with one quick looping stroke of ink across its foot that cannot be read as letters, the black pen he signed it with lying across the bill itself, and beside it his telephone, its screen glowing with plain light and nothing readable on it. " +
      "His left hand lies bare on the cloth by the bill: he wears no ring on any finger. Beside that bare hand lies his plain gold wedding ring, taken off. " +
      "Two glasses of red wine stand on the table: one half drunk at his place, and across from him, at the empty place, one filled and untouched. " +
      "His right hand is raised beside his shoulder, palm outward and fingers together, the small flat gesture that stops someone speaking; just right of him a waiter in a white jacket has already turned away and is in mid-step, his back to us, leaving. " +
      `The bill with the telephone beside it, the man's head, and his raised palm ${GLASS_MIDDLE} ${NO_TEXT}`,
  },
  {
    slot: "glass-l3",
    aspect: "16:9",
    crop: 16 / 10,
    width: 1600,
    thinking: "high",
    quality: 72,
    prompt:
      `${HOTEL} A stolen look into a private booth from the staff side, close, from a little above table height, as a barman sees it past the edge of the booth's partition. ${UNSEEN} ` +
      "The inside of a private booth off the hotel bar on the sixth floor, late in the evening: a horseshoe of tufted oxblood leather round a dark wood table, one low brass table lamp with a small shade, smoke-brown shadows. " +
      "A woman in her fifties sits on the near side with her back three-quarters to us, left of the middle of the frame: a dark bob streaked with silver, a tailored midnight-blue suit. She sits upright and perfectly still, and her face is lost: only the edge of her cheek shows. " +
      "On the table beyond her, in the middle of the frame, a single sheet of paper lies in a small cold pool of white light: the light comes from her telephone, which her right hand holds low and level just above the page, as if to let it read the sheet. The marks on the page are fine grey lines, far too small and soft to read. " +
      "Right of the middle, propped upright on the table and turned toward her, stands a second screen, a slim tablet: it shows one month as a plain grid of empty squares, seven across, with no numbers and no words, and one single square of the grid ringed boldly in red. " +
      "Her left hand lies flat on a pale cream envelope, sealed and unmarked, on the table beside her. One glass of whisky stands by the lamp. " +
      `The lit page under the telephone, the second screen with its red ring, and her head and shoulder ${GLASS_MIDDLE} ${NO_TEXT}`,
  },
  {
    slot: "glass-l4",
    aspect: "16:9",
    crop: 16 / 10,
    // the kept original has the order panel a little right of the middle; cut from the right, all three things lie inside the round opening
    cropAt: 1,
    width: 1600,
    thinking: "high",
    quality: 72,
    prompt:
      `${HOTEL} A stolen look along a hushed upper corridor of the hotel, the ninth floor, close to midnight, from the staff side: seen from the service-stair door with a long lens, so that the far end of the corridor is drawn close and fills the frame. ` +
      "Everything that matters sits well inside the frame, away from its edges. " +
      "Square to the camera, a little left of the middle of the frame, the tall door of a suite: dark lacquered wood, shut, with no number on it; the top of the door is cut off by the top of the frame. A thin strip of warm light shows under the door on the patterned carpet, about a fifth of the way up from the bottom of the frame. " +
      "From its brass handle, on the right-hand side of the door at the height of the middle of the frame, hangs a plain cream card door hanger with no words on it. " +
      "On the oxblood wall to the right of the door, a short step from its frame and a little right of the middle of the frame, a large brass order panel is fixed, about a third as wide as the door, big enough to read as shapes: " +
      "at its top a narrow slot from which a long curl of blank white paper tickets hangs down in a loose coil; under the slot one narrow horizontal strip of glass glowing amber; and under that a second strip of the same size that is only a flat black bar. No letters, numbers or buttons anywhere on the panel. " +
      "On the carpet to the left of the door stands a small ice trolley dressed in white linen: a silver ice bucket holding one dark bottle with no label, and two empty champagne flutes side by side. " +
      "Dark walnut panelling, oxblood damask, one brass picture light. " +
      `The door hanger on the handle, the brass panel with its curl of tickets, and the foot of the door with the strip of light under it ${GLASS_MIDDLE} ${NO_PEOPLE} ${NO_TEXT}`,
  },
  {
    slot: "glass-l5",
    aspect: "16:9",
    crop: 16 / 10,
    width: 1600,
    thinking: "high",
    quality: 72,
    // the first try put his face-on reflection in the night window behind him, and drew the hatch's frame round the view
    prompt:
      `${HOTEL} A stolen look into a room from the staff side, from a little above desk height, as a waiter sees it from the dark doorway, standing well back. ${UNSEEN} ` +
      "Nothing stands between the camera and the room: no frame, hatch, door edge, chain or pane of glass in the foreground. " +
      "The study of the corner suite on the ninth floor, the top floor, a quarter of an hour before midnight, seen from behind the man who sits there: a long, wide desk of dark walnut runs across the frame. " +
      "Beyond the desk, heavy oxblood velvet curtains are drawn across the tall windows, so that no glass faces the camera; only through one narrow gap at the far left, well away from him, show the rain-blurred lights of the city far below. One brass banker's lamp on the desk is the only light in the room. " +
      "In the middle of the frame a man of about sixty sits at the desk with his back squarely to us: silver hair swept back, a burgundy velvet smoking jacket. He does not turn round; his face is never shown, not even as a reflection. Both forearms rest on the desk, his hands a little wider apart than his shoulders. " +
      "To the left of him, on the desk top and clear of his body, three identical plain black mobile telephones lie face up in a neat row, squared exactly to the edge of the desk; the screen of one of them glows with plain light and nothing readable on it, and the forefinger of his left hand rests on that one telephone, pressing it. " +
      "To the right of him, on the desk top and clear of his body, his right hand squares the edge of a thin sheaf of pages against the wood; the pages carry only faint grey lines, too small and soft to read. A closed leather ledger lies beyond them. Nothing else is on the desk: no plates, no food, no glass. " +
      `The row of telephones with his finger on the lit one, his silver head and velvet shoulders, and the hand squaring the pages lie side by side in one level band across the middle of the frame; they ${GLASS_MIDDLE} ${NO_TEXT}`,
  },

  // ---- stills for the after-scenes and the last ending ----
  {
    slot: "aft-stairs",
    aspect: "16:9",
    width: 1920,
    thinking: "high",
    quality: 72,
    prompt:
      `${HOTEL} The back service stairs of the hotel, seen from a landing, looking straight up the stairwell: plain painted walls, worn stone steps and a black iron handrail turning flight after flight around the open well, rising into darkness. ` +
      "One bare bulb hangs on its flex in the well and is the only light. Close to the lens in the lower middle of the frame, a man's hand grips the iron rail: a black dinner-jacket sleeve, a white shirt cuff, and hanging from his fingers a heavy ring of old brass keys. " +
      `Only his hand and sleeve are in the frame: no face, no figure. Back of house: no velvet, no carpet, no numbers on the walls. ${NO_TEXT}`,
  },
  {
    slot: "cut-end",
    aspect: "16:9",
    width: 1920,
    thinking: "high",
    refs: ["gate"],
    quality: 72,
    prompt:
      `${MORNING} The same hotel entrance as in the reference image, seen from the same place across the street, but the night is over: it is early morning and the whole street is in daylight. ` +
      "The reference image is a night picture; this one is a dawn picture of the same place. Cool, pale blue-grey daylight from an overcast dawn sky lights the stone front evenly, so the stone reads pale grey, not amber. " +
      "The two wall lanterns are switched off. The rain ended hours ago: take the falling rain out of the reference. The air is clear and still, with no streaks of rain anywhere, none in front of the awning and none in front of the stone, and no splashes on the road. " +
      "Only three or four single drops hang from the front edge of the deep red awning, and the wet pavement and road lie still and mirror the pale sky. " +
      "In place of the revolving door, the tall central pair of brass-and-glass street doors stands wide open; the only warm light in the picture is the dim amber of the lobby seen through them. " +
      "In the open doorway, in the middle of the frame, a man in a black dinner jacket stands with his back to us, looking into his hotel, a ring of old brass keys hanging from his right hand at his side. " +
      `He is small in the frame and almost a silhouette; his face is never visible. The street is empty. Still, quiet, composed. ${NO_TEXT}`,
  },
  {
    slot: "hotel-street",
    aspect: "4:5",
    width: 1200,
    thinking: "high",
    refs: ["gate"],
    quality: 64,
    // Three tries gave six, seven and seven floors above the ground floor, and the house has nine. In the kept
    // original two floors of the shaft are therefore shown twice (the art director's recipe, 10 December 2026).
    storeys: {
      of: [1817, 2272],
      seam: 700,
      repeat: 984,
      centre: 910,
      fronts: [916, 973],
      putOut: [1104, 716, 1226, 806],
      trim: [56, 60],
    },
    prompt:
      "Cinematic film still from a neo-noir drama set in a grand, slightly decadent five-star hotel on a rainy Friday night. " +
      "Shot on 35mm anamorphic lenses, tungsten practical lighting, soft haze, rich blacks, fine film grain. Palette: deep oxblood red, dark stone, aged brass, candle amber, near-black shadows. " +
      "The hotel whose street entrance is shown in the reference image, now seen whole from across the wet street: the entire front of a tall, slender Beaux-Arts hotel tower, from the pavement to the roofline, in steady rain. " +
      "It is seen front-on from directly across the street, so only its street front shows and no side wall. The building is only three window bays wide and more than three times as tall as it is wide: a ground floor and nine floors above it. " +
      "From the pavement up, the front is built like this: the tall arched ground floor; a stone cornice; one floor of plain windows; then a long shaft of seven identical floors, seven rows of windows one above another, each row low and the same height; " +
      "then one top floor under the roof cornice. One and seven and one: nine rows of windows above the ground-floor arches, so the front reads as a tall stack of many low floors. " +
      "On the ground floor, tall arched dining-room windows glow candle amber behind sheer curtains, and the brass revolving door stands under the deep red awning. The upper floors are mostly dark with a few lit windows. " +
      "On the top floor, at the right-hand corner, one suite is lit warm and is clearly the brightest window above the street. " +
      "On the roof stands the steel frame of a rooftop sign, seen through rain and haze as a soft red glow: no letter of it can be made out. " +
      "The wet road reflects the awning and the windows. One black car waits at the kerb. No recognisable people. " +
      "Low viewpoint, a strong upward tilt so the building towers, verticals kept nearly straight. Tall 4:5 framing with empty dark sky at the top. " +
      `Photorealistic, restrained, elegant. ${NO_TEXT}`,
  },
];

function parseArgs(argv) {
  const args = { only: null, force: false, probe: false, max: 12, size: "2K", raw: path.join(tmpdir(), "alibi-image-raw") };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--force") args.force = true;
    else if (arg === "--probe") args.probe = true;
    else if (arg === "--list") args.list = true;
    else if (arg === "--only") args.only = new Set(argv[(i += 1)].split(",").map((s) => s.trim()));
    else if (arg === "--max") args.max = Number(argv[(i += 1)]);
    else if (arg === "--size") args.size = argv[(i += 1)];
    else if (arg === "--raw-dir") args.raw = path.resolve(argv[(i += 1)]);
    else if (arg === "--inspect") args.inspect = argv[(i += 1)];
    else if (arg === "--from-raw") args.fromRaw = true;
    else if (arg === "--compose") args.compose = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

function headers(key) {
  return { "x-goog-api-key": key, "Content-Type": "application/json", "Api-Revision": "2026-05-20" };
}

/** A free call that only checks the key is accepted. */
async function probe(key) {
  const res = await fetch(`${HOST}/models?pageSize=1`, { headers: headers(key) });
  const body = await res.text();
  console.log(`probe: HTTP ${res.status}`);
  if (!res.ok) console.log(body.slice(0, 600));
  return res.ok;
}

/** A reference image for a slot: the kept original if there is one, else the shipped WebP. */
async function refPart(slot, rawDir) {
  for (const [file, mime] of [
    [path.join(rawDir, `${slot}.png`), "image/png"],
    [path.join(OUT_DIR, `${slot}.webp`), "image/webp"],
  ]) {
    if (await exists(file)) return { type: "image", mime_type: mime, data: (await readFile(file)).toString("base64") };
  }
  throw new Error(`reference image "${slot}" has not been generated yet`);
}

async function generate(key, image, size, rawDir) {
  const input = [];
  for (const slot of image.refs ?? []) input.push(await refPart(slot, rawDir));
  input.push({ type: "text", text: image.prompt });
  const body = {
    model: MODEL,
    input,
    response_format: {
      type: "image",
      mime_type: "image/png",
      aspect_ratio: image.aspect,
      image_size: image.size ?? size,
      background: image.background ?? "opaque",
    },
  };
  if (image.thinking) body.generation_config = { thinking_level: image.thinking };

  const res = await fetch(`${HOST}/interactions`, { method: "POST", headers: headers(key), body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 600)}`);
  const data = JSON.parse(text);
  const usage = data.usage ?? null;
  // The answer without its picture is kept beside the original: it holds the token counts the price comes from.
  const shape = JSON.stringify(data, (_, v) => (typeof v === "string" && v.length > 120 ? `${v.slice(0, 60)}…` : v));
  await writeFile(path.join(rawDir, `${image.slot}.answer.json`), shape);
  for (const step of data.steps ?? []) {
    if (step.type !== "model_output") continue;
    for (const block of step.content ?? []) {
      if (block.type === "image" && block.data) return { png: Buffer.from(block.data, "base64"), usage };
    }
  }
  // An answer with no picture in it has still been paid for.
  throw Object.assign(new Error(`No image in the response: ${shape.slice(0, 600)}`), { usage });
}

/** What one call cost, from the token counts in its answer. Null when the answer gave none. */
function priceOf(usage) {
  if (!usage) return null;
  const image = (usage.output_tokens_by_modality ?? [])
    .filter((entry) => entry.modality === "image")
    .reduce((sum, entry) => sum + (entry.tokens ?? 0), 0);
  const text = (usage.total_output_tokens ?? 0) - image + (usage.total_thought_tokens ?? 0);
  return ((usage.total_input_tokens ?? 0) * PRICE.input + text * PRICE.text + image * PRICE.image) / 1e6;
}

/** Where the visible pixels are, and how much of the image is see-through. */
async function alphaStats(sharp, buffer) {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  let clear = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const a = data[(y * width + x) * 4 + 3];
      if (a < 8) clear += 1;
      if (a > 24) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }
  return { width, height, left, top, right, bottom, clear: clear / (width * height), data };
}

/** Drops the faint haze a cut-out can carry in its empty areas. */
async function despeckle(sharp, buffer) {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 3; i < data.length; i += 4) if (data[i] < 8) data[i] = 0;
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
}

async function cropToAlpha(sharp, buffer) {
  const box = await alphaStats(sharp, buffer);
  if (box.right < 0) throw new Error("the image came back empty");
  return sharp(buffer)
    .extract({ left: box.left, top: box.top, width: box.right - box.left + 1, height: box.bottom - box.top + 1 })
    .png()
    .toBuffer();
}

/**
 * Cuts a picture to a shape the model does not offer (width over height): from
 * the middle, or, with `at`, from further left (0) or right (1) of the width to spare.
 */
async function cropToShape(sharp, buffer, shape, at = 0.5) {
  const { width, height } = await sharp(buffer).metadata();
  const w = Math.min(width, Math.round(height * shape));
  const h = Math.min(height, Math.round(width / shape));
  return sharp(buffer)
    .extract({ left: Math.floor((width - w) * at), top: Math.floor((height - h) / 2), width: w, height: h })
    .png()
    .toBuffer();
}

/** Keeps one box of a picture: [left, top, width, height] as shares of its frame. */
async function cutBox(sharp, buffer, [left, top, wide, high]) {
  const { width, height } = await sharp(buffer).metadata();
  return sharp(buffer)
    .extract({ left: Math.round(left * width), top: Math.round(top * height), width: Math.round(wide * width), height: Math.round(high * height) })
    .png()
    .toBuffer();
}

/**
 * Makes a tower two floors taller. The top of the picture, down to the row
 * `repeat`, is copied, made a little smaller about the tower's centre line and
 * set on top of the rest from the row `seam` down, so the floors between the
 * two rows are seen twice and the tower's sides run on unbroken. Both rows lie
 * on plain stone. The copy is made `fronts[0] / fronts[1]` of its size: the
 * width of the stone front at `seam` over its width at `repeat`. On the stone
 * the join is hard, three rows deep; in the sky to either side it is a soft
 * blend, so the haze shows no step. In the copy one lit window is put out
 * (`putOut`: left, top, right, bottom), so the same lit pattern is not seen
 * twice. Then sky and road are trimmed (`trim`: rows off the top and off the
 * bottom) and the outer columns of dark sky are widened, to come back to 4:5.
 * Every number is a row or column of the kept original, whose size is `of`:
 * a picture of any other size is refused.
 */
async function addStoreys(sharp, buffer, { of, seam, repeat, centre, fronts, putOut, trim }) {
  const { data: whole, info } = await sharp(buffer).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  if (width !== of[0] || height !== of[1]) {
    throw new Error(`the storeys recipe was measured on a ${of[0]}x${of[1]} original, and this one is ${width}x${height}: measure it again`);
  }
  const shrink = fronts[0] / fronts[1];
  const soft = 150; // rows of soft join in the sky, above the seam and below it
  const pad = 160; // the copy is widened by its own mirror first, so that made smaller it still reaches both edges

  // the copy: rows 0 to repeat + soft, one lit window put out, widened by mirror, made smaller
  const rows = repeat + soft;
  const wider = width + pad * 2;
  const copy = Buffer.alloc(rows * wider * 3);
  const [outLeft, outTop, outRight, outBottom] = putOut;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < wider; x += 1) {
      const from = x < pad ? pad - x : x < pad + width ? x - pad : 2 * width + pad - 2 - x;
      const i = (y * width + from) * 3;
      const o = (y * wider + x) * 3;
      let [r, g, b] = [whole[i], whole[i + 1], whole[i + 2]];
      if (from >= outLeft && from < outRight && y >= outTop && y < outBottom) {
        // only the bright panes go dark, and a touch cooler, like the unlit windows; frames and stone stay
        const lit = Math.max(0, Math.min(1, ((r + g + b) / 3 - 45) / 40));
        r += (r * 0.3 - r) * lit;
        g += (g * 0.3 - g) * lit;
        b += (b * 0.33 - b) * lit;
      }
      copy[o] = r;
      copy[o + 1] = g;
      copy[o + 2] = b;
    }
  }
  const small = await sharp(copy, { raw: { width: wider, height: rows, channels: 3 } })
    .resize(Math.round(wider * shrink), Math.round(rows * shrink), { kernel: "lanczos3", fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const shift = Math.round((pad + centre) * shrink - centre); // the copy's centre line sits on the tower's

  // the join: the copy above, the original from the seam down
  const join = Math.round(repeat * shrink);
  const tall = join + (height - seam);
  const joined = Buffer.alloc(tall * width * 3);
  const half = fronts[0] / 2 + 16;
  for (let y = 0; y < tall; y += 1) {
    const hard = Math.max(0, Math.min(1, (y - (join - 1.5)) / 3));
    const t = Math.max(0, Math.min(1, (y - (join - soft)) / (2 * soft)));
    const sky = t * t * (3 - 2 * t);
    const below = y - join + seam; // the original's row that lies here
    for (let x = 0; x < width; x += 1) {
      const front = Math.max(0, Math.min(1, (half + 20 - Math.abs(x - centre)) / 40)); // 1 on the stone front, 0 in the sky
      const lower = hard * front + sky * (1 - front);
      const o = (y * width + x) * 3;
      const u = y < small.info.height ? (y * small.info.width + x + shift) * 3 : -1;
      const l = below >= 0 ? (below * width + x) * 3 : -1;
      for (let c = 0; c < 3; c += 1) {
        joined[o + c] = Math.round((u < 0 ? 0 : small.data[u + c]) * (1 - lower) + (l < 0 ? 0 : whole[l + c]) * lower);
      }
    }
  }

  // back to 4:5: trim, then widen the outer columns, which are dark sky and plain road
  const kept = tall - trim[0] - trim[1];
  const trimmed = await sharp(joined, { raw: { width, height: tall, channels: 3 } })
    .extract({ left: 0, top: trim[0], width, height: kept })
    .png()
    .toBuffer();
  const want = Math.round(kept * 0.8);
  if (want <= width) return trimmed;
  const side = 150;
  const grown = side + Math.floor((want - width) / 2);
  const strip = (from, to) => sharp(trimmed).extract({ left: from, top: 0, width: side, height: kept }).resize(to, kept, { kernel: "lanczos3", fit: "fill" }).png().toBuffer();
  const middle = await sharp(trimmed).extract({ left: side, top: 0, width: width - side * 2, height: kept }).png().toBuffer();
  return sharp({ create: { width: want, height: kept, channels: 3, background: "#000000" } })
    .composite([
      { input: await strip(0, grown), left: 0, top: 0 },
      { input: middle, left: grown, top: 0 },
      { input: await strip(width - side, want - (width - side * 2) - grown), left: grown + width - side * 2, top: 0 },
    ])
    .png()
    .toBuffer();
}

/**
 * A pen drawing on white paper becomes its line alone: black, as solid as the
 * ink was dark, on a clear ground. `bold` spreads the line by that many pixels
 * on each side, so it holds when the face is shown small. `frame` keeps one
 * square of the drawing, [left, top, side] as shares of its width: the head
 * and collar, so the head is the same size in all five. The line fades out
 * toward the rim of the circle that square holds, so in a round or oval
 * window no line ends in a cut.
 */
async function inkToLine(sharp, buffer, { bold = 0, frame = [0, 0, 1] }) {
  const { data, info } = await sharp(buffer).flatten({ background: "#ffffff" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  let ink = Buffer.alloc(width * height);
  for (let i = 0; i < width * height; i += 1) {
    // paper lighter than 224 is clear and ink darker than 72 is solid; between them the edge of a line keeps its soft step
    ink[i] = Math.max(0, Math.min(255, Math.round(((224 - data[i * channels]) / (224 - 72)) * 255)));
  }
  if (bold > 0) {
    const reach = Math.ceil(bold);
    const brush = [];
    for (let dy = -reach; dy <= reach; dy += 1) {
      for (let dx = -reach; dx <= reach; dx += 1) if (dx * dx + dy * dy <= bold * bold + 0.5) brush.push(dy * width + dx);
    }
    const spread = Buffer.alloc(width * height);
    for (let y = reach; y < height - reach; y += 1) {
      for (let x = reach; x < width - reach; x += 1) {
        const i = y * width + x;
        let most = 0;
        for (const step of brush) if (ink[i + step] > most) most = ink[i + step];
        spread[i] = most;
      }
    }
    ink = spread;
  }
  const [left, top, side] = frame.map((share) => Math.round(share * width));
  const line = Buffer.alloc(side * side * 4);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const from = (top + y) * width + left + x;
      const out = Math.hypot((x + 0.5) / side - 0.5, (y + 0.5) / side - 0.5) * 2; // 1 at the rim of the circle
      const keep = Math.max(0, Math.min(1, (1 - out) / 0.14));
      if (top + y < height && left + x < width) line[(y * side + x) * 4 + 3] = Math.round(ink[from] * keep);
    }
  }
  return sharp(line, { raw: { width: side, height: side, channels: 4 } }).png().toBuffer();
}

/**
 * Swaps two small round patches of a picture, soft at the rim: [[x, y], [x, y], r]
 * as shares of the width and height, r a share of the width. For a lamp row
 * that came back with the wrong lamp lit.
 */
async function swapDiscs(sharp, buffer, [first, second, r]) {
  const { width, height } = await sharp(buffer).metadata();
  const radius = Math.round(r * width);
  const side = radius * 2 + 1;
  const mask = await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}"><defs><radialGradient id="rim"><stop offset=".82" stop-color="#fff"/><stop offset="1" stop-color="#000"/></radialGradient></defs>` +
        `<rect width="100%" height="100%" fill="#000"/><circle cx="${side / 2}" cy="${side / 2}" r="${radius}" fill="url(#rim)"/></svg>`,
    ),
  )
    .extractChannel(0)
    .toBuffer();
  const at = ([x, y]) => ({ left: Math.round(x * width) - radius, top: Math.round(y * height) - radius, width: side, height: side });
  // two steps: sharp would otherwise drop the mask again along with the picture's own alpha
  const disc = async (place) =>
    sharp(await sharp(buffer).extract(at(place)).removeAlpha().png().toBuffer())
      .joinChannel(mask)
      .png()
      .toBuffer();
  return sharp(buffer)
    .composite([
      { input: await disc(first), left: at(second).left, top: at(second).top },
      { input: await disc(second), left: at(first).left, top: at(first).top },
    ])
    .png()
    .toBuffer();
}

/** Turns the model's PNG into the WebP files for a slot. A split slot becomes two: -l and -r. */
async function finish(sharp, original, image) {
  let png = original;
  if (image.swap) png = await swapDiscs(sharp, png, image.swap);
  if (image.storeys) png = await addStoreys(sharp, png, image.storeys);
  if (image.box) png = await cutBox(sharp, png, image.box);
  if (image.crop) png = await cropToShape(sharp, png, image.crop, image.cropAt);
  if (image.ink) png = await inkToLine(sharp, png, image.ink);
  const cutout = image.background === "transparent" || Boolean(image.ink);
  let pieces = [{ slot: image.slot, buffer: png }];
  if (cutout) {
    const meta = await sharp(png).metadata();
    const stats = await alphaStats(sharp, png);
    if (!meta.hasAlpha || stats.clear < 0.02) throw new Error("asked for a transparent background, got an opaque image");
    const clean = await despeckle(sharp, png);
    if (image.split) {
      const half = Math.floor(stats.width / 2);
      pieces = [
        { slot: `${image.slot}-l`, buffer: await sharp(clean).extract({ left: 0, top: 0, width: half, height: stats.height }).png().toBuffer() },
        { slot: `${image.slot}-r`, buffer: await sharp(clean).extract({ left: half, top: 0, width: stats.width - half, height: stats.height }).png().toBuffer() },
      ];
    } else {
      pieces = [{ slot: image.slot, buffer: clean }];
    }
    if (image.trim) {
      for (const piece of pieces) piece.buffer = await cropToAlpha(sharp, piece.buffer);
    }
  }
  const out = [];
  for (const piece of pieces) {
    const webp = await sharp(piece.buffer)
      .resize({ width: image.width, height: image.height, fit: "inside", withoutEnlargement: true })
      .webp({ quality: image.quality ?? 80, alphaQuality: image.alphaQuality ?? 92 })
      .toBuffer();
    const meta = await sharp(webp).metadata();
    out.push({ slot: piece.slot, webp, note: `${meta.width}x${meta.height}${cutout ? " cut-out" : ""}` });
  }
  return out;
}

/**
 * Where things are on the line-unit picture, as shares of its width and
 * height: the middle and half-axes of the oval window, the five lamps from
 * left to right, and how big a lamp is. Measured on the whole original,
 * before it is cut to LINE_BOX: measure again if it is ever remade.
 */
const UNIT = {
  window: { cx: 0.5, cy: 0.5565, rx: 0.0952, ry: 0.2408 },
  lamps: [
    [0.391, 0.219],
    [0.446, 0.219],
    [0.5, 0.219],
    [0.554, 0.219],
    [0.609, 0.219],
  ],
  lamp: 0.0143,
};

/** The plain "AI" mark on the line stills. It follows the switch in src/web/components/AiMark.tsx: change both, then run --compose. */
const AI_MARK = true;

/** The light a drawn face is shown through, and the three colours of the mark: ink, brass, bone. */
const GOLD = "#f1d79b";
const INK = "#0b0506";
const BRASS = "#c9a15a";
const BONE = "#f2e9da";

/**
 * The "AI" mark, middle at (x, y) and w wide: bone letters on an ink lozenge
 * with a brass edge, 14 to 10, like a hallmark. The two letters are drawn as
 * shapes, a bold condensed A and I in a box 92 by 100, so no font is needed.
 */
function aiMark(x, y, w) {
  const h = (w * 10) / 14;
  const scale = (h * 0.52) / 100;
  return (
    `<g transform="translate(${x - w / 2} ${y - h / 2})">` +
    `<rect x="${-w / 28}" y="${w / 28}" width="${w}" height="${h}" rx="${w / 7}" fill="#000" opacity=".5"/>` +
    `<rect width="${w}" height="${h}" rx="${w / 7}" fill="${INK}" stroke="${BRASS}" stroke-width="${w / 14}"/>` +
    `<g transform="translate(${(w - 92 * scale) / 2} ${(h - 100 * scale) / 2}) scale(${scale})" fill="${BONE}" fill-rule="evenodd">` +
    '<path d="M0 100 L22 0 H40 L62 100 H45 L41 80 H21 L17 100 Z M24.5 64 H37.5 L31 26 Z"/>' +
    '<rect x="74" width="18" height="100"/>' +
    "</g></g>"
  );
}

/** A slot's picture: the kept original if there is one, else the shipped WebP. `original` says which. */
async function pictureOf(slot, rawDir) {
  for (const [file, original] of [
    [path.join(rawDir, `${slot}.png`), true],
    [path.join(OUT_DIR, `${slot}.webp`), false],
  ]) {
    if (await exists(file)) return { buffer: await readFile(file), original };
  }
  throw new Error(`"${slot}" has not been generated yet`);
}

/**
 * A line still: the assistant's face in gold light in the window of the line
 * unit, the lamp of its level lit, the "AI" mark struck into the rim at the
 * lower right. The face is a little wider than the window, so the rim cuts its shoulders.
 * It is put together on the whole unit, where UNIT was measured, and cut to
 * the slot's `box` last. If only the shipped unit is at hand, that one has
 * been cut to the same box already, so the measures are moved into it instead.
 */
async function compose(sharp, image, rawDir) {
  const { unit, face, lamp } = image.compose;
  const source = await pictureOf(unit, rawDir);
  const box = image.box ?? [0, 0, 1, 1];
  const [left, top, wide, high] = source.original ? [0, 0, 1, 1] : box;
  const base = await sharp(source.buffer).png().toBuffer();
  const { width, height } = await sharp(base).metadata();
  const oval = {
    cx: ((UNIT.window.cx - left) / wide) * width,
    cy: ((UNIT.window.cy - top) / high) * height,
    rx: (UNIT.window.rx / wide) * width,
    ry: (UNIT.window.ry / high) * height,
  };
  const lampAt = { x: ((UNIT.lamps[lamp - 1][0] - left) / wide) * width, y: ((UNIT.lamps[lamp - 1][1] - top) / high) * height, r: (UNIT.lamp / wide) * width };

  // the line as light, and the same line blurred under it as its glow; the window is taller than wide, so the face is a quarter wider than it
  const side = Math.round(oval.rx * 2 * 1.25);
  const line = await sharp(await readFile(path.join(OUT_DIR, `${face}.webp`))).resize(side, side).extractChannel("alpha").png().toBuffer();
  const glow = await sharp(line).blur(side * 0.014).png().toBuffer();
  const lit = async (mask) =>
    (await sharp({ create: { width: side, height: side, channels: 3, background: GOLD } }).joinChannel(mask).png().toBuffer()).toString("base64");
  const at = `x="${oval.cx - side / 2}" y="${oval.cy - side / 2}" width="${side}" height="${side}"`;

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}"><defs>` +
    `<clipPath id="window"><ellipse cx="${oval.cx}" cy="${oval.cy}" rx="${oval.rx * 0.95}" ry="${oval.ry * 0.95}"/></clipPath>` +
    `<radialGradient id="within"><stop offset="0" stop-color="${GOLD}" stop-opacity=".16"/><stop offset="1" stop-color="${GOLD}" stop-opacity="0"/></radialGradient>` +
    '<radialGradient id="lamp"><stop offset="0" stop-color="#fff6dc"/><stop offset=".45" stop-color="#f9cd7a"/><stop offset="1" stop-color="#e58f35"/></radialGradient>' +
    '<radialGradient id="halo"><stop offset=".25" stop-color="#f0a54a" stop-opacity=".5"/><stop offset="1" stop-color="#f0a54a" stop-opacity="0"/></radialGradient></defs>' +
    `<ellipse cx="${oval.cx}" cy="${oval.cy}" rx="${oval.rx}" ry="${oval.ry}" fill="url(#within)"/>` +
    `<g clip-path="url(#window)"><image ${at} opacity=".7" xlink:href="data:image/png;base64,${await lit(glow)}"/>` +
    `<image ${at} xlink:href="data:image/png;base64,${await lit(line)}"/></g>` +
    // the lamp: its light on the brass round it, then the glass itself, so the brass ring of the lamp still shows between them
    `<circle cx="${lampAt.x}" cy="${lampAt.y}" r="${lampAt.r * 3.4}" fill="url(#halo)"/>` +
    `<circle cx="${lampAt.x}" cy="${lampAt.y}" r="${lampAt.r}" fill="url(#lamp)"/>` +
    (AI_MARK ? aiMark(oval.cx + oval.rx * Math.SQRT1_2, oval.cy + oval.ry * Math.SQRT1_2, oval.rx * 0.4) : "") +
    "</svg>";
  let still = await sharp(base)
    .composite([{ input: Buffer.from(svg), left: 0, top: 0 }])
    .png()
    .toBuffer();
  if (source.original) still = await cutBox(sharp, still, box);
  const webp = await sharp(still)
    .resize({ width: image.width, withoutEnlargement: true })
    .webp({ quality: image.quality ?? 80 })
    .toBuffer();
  const out = await sharp(webp).metadata();
  return { slot: image.slot, webp, note: `${out.width}x${out.height} put together from ${unit} and ${face}` };
}

/** Prints a finished cut-out in numbers: its size and where it is solid, which gives a frame's opening. */
async function inspect(sharp, slot) {
  const file = path.join(OUT_DIR, `${slot}.webp`);
  const stats = await alphaStats(sharp, await readFile(file));
  const { width, height, data } = stats;
  const alpha = (x, y) => data[(y * width + x) * 4 + 3];
  // the solid stretches along a line, as "from..to" pixel runs
  const run = (length, at) => {
    const runs = [];
    let start = -1;
    for (let i = 0; i <= length; i += 1) {
      const solid = i < length && at(i) >= 128;
      if (solid && start < 0) start = i;
      if (!solid && start >= 0) {
        if (i - start > 2) runs.push(`${start}..${i - 1}`);
        start = -1;
      }
    }
    return runs.length ? `${runs.join(", ")} of ${length}` : "none";
  };
  const midY = Math.floor(height / 2);
  const midX = Math.floor(width / 2);
  console.log(`${slot}: ${width}x${height}, ${(stats.clear * 100).toFixed(1)}% see-through`);
  console.log(`  visible box: x ${stats.left}..${stats.right}, y ${stats.top}..${stats.bottom}`);
  console.log(`  solid along the middle row:    ${run(width, (x) => alpha(x, midY))}`);
  console.log(`  solid along the middle column: ${run(height, (y) => alpha(midX, y))}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const wanted = IMAGES.filter((image) => !args.only || args.only.has(image.slot));

  if (args.list) {
    for (const image of wanted) {
      const kind = image.compose ? `free: ${image.compose.unit} + ${image.compose.face}` : image.ink ? "pen drawing" : image.background === "transparent" ? "cut-out" : "opaque";
      const how = [kind, image.thinking, image.refs && `ref ${image.refs.join("+")}`].filter(Boolean).join(", ");
      console.log(`${image.slot}\t${image.aspect ?? "-"}\t${image.width ?? image.height}px\t${how}`);
    }
    return;
  }

  let sharp;
  try {
    sharp = (await import("sharp")).default;
  } catch {
    throw new Error("The 'sharp' package is needed to write WebP files. Run npm install first.");
  }

  if (args.inspect) {
    await inspect(sharp, args.inspect);
    return;
  }

  if (args.compose) {
    for (const image of wanted.filter((entry) => entry.compose)) {
      const file = await compose(sharp, image, args.raw);
      await writeFile(path.join(OUT_DIR, `${file.slot}.webp`), file.webp);
      console.log(`ok    ${file.slot}  ${file.note}  ${Math.round(file.webp.length / 1024)} KB  (no paid call)`);
    }
    return;
  }

  if (args.fromRaw) {
    if (!args.only) throw new Error("--from-raw needs --only, so it never rewrites every image by accident.");
    for (const image of wanted) {
      if (image.compose) continue;
      const raw = path.join(args.raw, `${image.slot}.png`);
      if (!(await exists(raw))) {
        console.log(`skip  ${image.slot} (no original in ${args.raw})`);
        continue;
      }
      for (const file of await finish(sharp, await readFile(raw), image)) {
        await writeFile(path.join(OUT_DIR, `${file.slot}.webp`), file.webp);
        console.log(`ok    ${file.slot}  ${file.note}  ${Math.round(file.webp.length / 1024)} KB  (from the original)`);
      }
    }
    return;
  }

  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not set.");

  if (args.probe) {
    process.exitCode = (await probe(key)) ? 0 : 1;
    return;
  }

  await mkdir(OUT_DIR, { recursive: true });
  await mkdir(args.raw, { recursive: true });

  let made = 0;
  let failed = 0;
  let spent = 0;
  for (const image of wanted) {
    if (image.compose) continue; // free: made with --compose
    const first = image.split ? `${image.slot}-l` : image.slot;
    if (!args.force && (await exists(path.join(OUT_DIR, `${first}.webp`)))) {
      console.log(`skip  ${image.slot} (already there; --force to replace)`);
      continue;
    }
    if (made >= args.max) {
      console.log(`stop  reached --max ${args.max}`);
      break;
    }
    made += 1;
    let usage = null;
    let sent = true;
    try {
      const answer = await generate(key, image, args.size, args.raw);
      usage = answer.usage;
      await writeFile(path.join(args.raw, `${image.slot}.png`), answer.png);
      for (const file of await finish(sharp, answer.png, image)) {
        await writeFile(path.join(OUT_DIR, `${file.slot}.webp`), file.webp);
        console.log(`ok    ${file.slot}  ${file.note}  ${Math.round(file.webp.length / 1024)} KB`);
      }
    } catch (error) {
      failed += 1;
      usage = usage ?? error.usage ?? null;
      sent = !/has not been generated yet/.test(error.message);
      console.log(`FAIL  ${image.slot}  ${error.message}`);
    }
    if (!sent) {
      made -= 1; // a missing reference stops the call before anything is sent
      continue;
    }
    // Every call that went out is written down, with the token counts its answer gave and what they come to.
    const usd = priceOf(usage);
    spent += usd ?? 0;
    await appendFile(
      path.join(args.raw, "spend.jsonl"),
      `${JSON.stringify({ slot: image.slot, model: MODEL, size: image.size ?? args.size, usage, usd: usd === null ? null : Number(usd.toFixed(4)), at: new Date().toISOString() })}\n`,
    );
    console.log(usd === null ? "      the answer gave no token counts: price not known" : `      $${usd.toFixed(4)}`);
  }
  console.log(`\n${made} paid call(s), ${failed} failed, $${spent.toFixed(4)} by the token counts. Originals and spend.jsonl kept in ${args.raw}`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
