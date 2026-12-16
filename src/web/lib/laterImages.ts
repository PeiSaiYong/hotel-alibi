/**
 * The pictures only the game shows: the assistants' drawn faces, the line
 * unit and its stills, the places of the calls, the stairs,
 * the street, the last still of the film and the sheets of the house plan.
 * lib/images.ts leaves them out of the home page's list; this file is
 * imported by App.tsx alone, so their addresses travel with the game. Once it has run, img(), faceFor() and the
 * `--img-<slot>` and `has-<slot>` hooks answer for them as for any other slot.
 *
 * The former peephole pictures stay excluded from both lists.
 */
import { addImages } from "./images";

addImages(
  import.meta.glob("../assets/img/@(aft-*|cut-end|face-*|hotel-*|line-*|place-*|plan-*).{webp,jpg,jpeg,png,avif}", {
    eager: true,
    query: "?url",
    import: "default",
  }) as Record<string, string>,
);
