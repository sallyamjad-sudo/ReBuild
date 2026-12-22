# ReBuild visual assets

## Current licensed photographs

| Surface | Local WebP families | Source and license |
| --- | --- | --- |
| Home hero | `beirut-construction-*.webp` | Francisco Anzola, [Beirut under construction](https://commons.wikimedia.org/wiki/File:Beirut_under_construction_(4694166183).jpg), [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/). Captured in Beirut, Lebanon. |
| Dashboard welcome banner | `dashboard-amman-*.webp` | High Contrast, [Building construction in Amman](https://commons.wikimedia.org/wiki/File:Building_construction_in_Amman.JPG), [CC BY 3.0 Germany](https://creativecommons.org/licenses/by/3.0/de/). Resized, WebP encoded, and cropped in the interface. |
| Optimization unavailable-route state | `amman-formwork-*.webp` | High Contrast, [Building construction in Amman](https://commons.wikimedia.org/wiki/File:Building_construction_in_Amman.JPG), [CC BY 3.0 Germany](https://creativecommons.org/licenses/by/3.0/de/). Captured in Amman, Jordan. |
| Supplier Intelligence reference | `site-steel-frames-*.webp` | Senanur Ceylan, [Building Materials on Construction Site](https://www.pexels.com/photo/building-materials-on-construction-site-9026149/), [Pexels License](https://www.pexels.com/license/). Location is unspecified. |

All four sources were cropped, resized and encoded as WebP without upscaling. The generated photographs listed later are historical assets from earlier iterations. The Rawabi documentary image retains its original attribution and Login uses the ReBuild vector blueprint.

The three generated photographic concepts below were created for ReBuild with the built-in OpenAI ImageGen tool. They depict illustrative scenes and contain no stock photography or third-party reference images. WebP variants were encoded from the native generated images without upscaling.

| Use | Asset family | Native source dimensions | WebP widths |
| --- | --- | --- | --- |
| Former Home hero | `home-construction-*.webp` | 1254 × 1254 | 640, 960, 1254 |
| Legacy Material Demand sidebar (former Login photo) | `login-architecture-*.webp` | 1086 × 1448 | 640, 960, 1086 |
| Former Dashboard banner | `dashboard-material-yard-*.webp` | 2172 × 724 | 640, 1024, 1600 |

The generated files originally replaced the shared `pages/MaterialDemand/assets/demand/site.webp`. The legacy Material Demand logo and six navigation icons now use the project's existing SVG icon paths. Login now uses the original ReBuild vector artwork in `../login-blueprint.svg`, drawn from the supplied visual reference. The generated Home and Dashboard scenes are illustrative and do not depict identified real locations.

## Documentary photograph

The below-the-fold Home figure uses [Rawabi - industrial area.jpg](https://commons.wikimedia.org/wiki/File:Rawabi_-_industrial_area.jpg) by Sir Shurf, dated 3 October 2014, under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The local `rawabi-construction-640.webp` and `rawabi-construction-1280.webp` derivatives were resized or re-encoded from the Commons 1280 × 720 derivative and are distributed under the same license.

## ImageGen prompts

### Home hero

Generate a new high-resolution 1536x1536 or larger square photorealistic architectural editorial photograph for ReBuild’s sustainable construction homepage hero. A striking three-quarter view of a real mid-rise building under construction in Riyadh, warm off-white concrete and reclaimed timber formwork, rich crisp structural details, deep forest-green protective mesh, a small amber tower crane, morning sun and pale blue sky. Neatly sorted reusable beams at ground level convey material reuse. Building fills the frame and recognizable focal point near the center, suitable for square and moderate landscape crops. Natural premium architectural magazine photography, technically plausible, crisp edges, muted color, no text, no logos, no watermark.

### Login

Generate a new high-resolution portrait 1536x2048 (or largest native portrait) architectural editorial photograph for the ReBuild login panel. Upward perspective through a partially constructed building with a rhythmic grid of warm off-white concrete columns and reused timber formwork, bold architectural geometry, single restrained amber construction accent, deep forest-green scaffolding mesh and sunlit overcast sky. Physically plausible textures, crisp structural edges, elegant professional architectural photography. Make the center and right composition strong and the left and bottom visually calmer so a forest-green gradient and white page text can overlay them. Will be cropped at desktop portrait and mobile landscape. No typography, no logos, no watermark.

### Dashboard

Generate a new high-resolution ultra-wide landscape photorealistic editorial image for a ReBuild dashboard banner. Elevated oblique view of an organized construction materials reuse and logistics depot in Riyadh, rows of reclaimed steel beams and clean concrete pallets, an amber forklift and a delivery truck, industrial architecture. Tight compelling composition, set the dock and amber forklift in the center-right for a shallow panoramic crop, fine native detail, muted natural light, forest-green warehouse trim and warm pale surfaces. No text, signage, logos, people in close-up, or watermark.

## UI imagery refresh

The current Home hero, Dashboard banner, and Optimization illustration were generated for ReBuild using the built-in OpenAI ImageGen tool. They depict geographically anonymous construction scenes. Each WebP variant was encoded from the corresponding native original without upscaling.

| Use | Current asset family | Native resolution | Exported widths |
| --- | --- | --- | --- |
| Home hero | `home-limestone-construction-*.webp` | 1254 × 1254 | 640, 960, 1254 |
| Dashboard banner | `dashboard-recovery-depot-*.webp` | 2172 × 724 | 640, 1024, 1600 |
| Optimization unavailable-route state | `transfer-materials-*.webp` | 1774 × 887 | 360, 720 |

Login uses a revised original architectural SVG at `../login-blueprint.svg`. The documentary Rawabi figure retains its existing CC BY-SA 4.0 attribution.

### Refresh prompts

- **Home** — Create a near-square, highest native resolution editorial architecture photograph for ReBuild’s web homepage hero, with an authentically plausible Levantine hillside construction setting, geographically anonymous. Modern mid-rise concrete apartment building in progress, a partially clad warm limestone facade alongside crisp and physically believable reinforced concrete and timber formwork. Viewed from a nearby terrace in three-quarter elevation with corrected verticals, one distant crane and tidy reusable formwork in the foreground. A sophisticated architectural publication photograph, natural soft side light, sharp but not oversharpened. Main structure concentrated around the middle so several near-square crops work. Restrained olive safety net accents and warm stone. No text, signs, logos, watermark, people, oversaturation, synthetic glow, or render-like style.
- **Dashboard** — Create a sharp, wide panoramic editorial photograph, aspect 3:1, for an enterprise construction materials dashboard banner. Realistic shaded open-sided materials recovery depot with an orderly inventory of salvaged steel reinforcement bundles, reusable timber formwork, strapped masonry pallets, clean concrete floor and a single yellow forklift parked toward the right. Geographically anonymous Levantine industrial construction context, daylight, clear realistic textures, no staged people. Focal material details and forklift occupy central-to-right portion, with the main activity concentrated in the middle vertically for cropping. Neutral colors, subtle warm accents. No text, logos, watermark, illustrations, or map.
- **Optimization** — Create a wide editorial detail photograph for a materials sourcing UI, highest native landscape resolution. A stationary flatbed trailer loaded with neatly strapped stacks of salvaged timber formwork and bundled steel beams at a clean construction materials depot. Show the materials and trailer bed in precise close-to-medium detail, no driver, no plates, no road, no map, no identifiable location or text. Believable transport straps, soft daylight, quiet professional composition, amber and desaturated green accents. The important subject sits in the center band for a shallow responsive crop. No logos or watermark.
