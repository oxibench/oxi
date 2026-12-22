/* Oxibench · Image editor · ready-made templates (loaded lazily by image.js).
 *
 * Every design is data: shapes, gradients, text and "your photo" frames that build() turns into ordinary editor
 * layers in named groups. Nothing is fetched and nothing is third-party: no pictures, fonts or logos, and every name,
 * place and price below is made up. The gallery previews are rendered from the same build, so they cannot differ
 * from what opens.
 *
 * Coordinates are document pixels. x, y is the top left corner of a box; for text, x is the left edge, the centre or
 * the right edge (by align) and y the top. A text size is the largest the design wants: it is reduced until the words
 * fit the width w, because the fonts differ from one computer to the next. */
"use strict";

(function () {
  if (window.OXI_IMAGE_TEMPLATES) return;

  const g = (name, ...items) => ({ k: "group", name, items });
  const rect = (name, x, y, w, h, fill, o = {}) => ({ k: "rect", name, x, y, w, h, fill, ...o });
  const oval = (name, x, y, w, h, fill, o = {}) => ({ k: "ellipse", name, x, y, w, h, fill, ...o });
  const shape = (kind, name, x, y, w, h, fill, o = {}) => ({ k: kind, name, x, y, w, h, fill, ...o });
  const line = (name, x1, y1, x2, y2, color, width, o = {}) => ({ k: "line", name, x1, y1, x2, y2, color, width, ...o });
  const grad = (name, x, y, w, h, c1, c2, o = {}) => ({ k: "grad", name, x, y, w, h, c1, c2, ...o });
  const text = (name, str, x, y, w, size, color, o = {}) => ({ k: "text", name, text: str, x, y, w, size, color, ...o });
  const photo = (name, x, y, w, h, tones, o = {}) => ({ k: "photo", name, x, y, w, h, tones, ...o });

  const leaf = (x, y, len, wid, rot, fill) => oval("Leaf", x - len / 2, y - wid / 2, len, wid, fill, { rot });
  const sprig = (name, x, y, dir, fill, stem) => g(name,
    line("Stem", x, y, x + 190 * dir, y - 120, stem, 4),
    leaf(x + 45 * dir, y - 52, 78, 30, -68 * dir, fill), leaf(x + 72 * dir, y - 14, 78, 30, 4 * dir, fill),
    leaf(x + 108 * dir, y - 96, 72, 28, -66 * dir, fill), leaf(x + 138 * dir, y - 56, 72, 28, -2 * dir, fill),
    leaf(x + 210 * dir, y - 134, 74, 30, -34 * dir, fill));

  const LIST = [
    /* ------------------------------------------------ social */
    { id: "sale-post", name: "Weekend sale", cat: "Social", w: 1080, h: 1080, bg: "#e4472b", items: [
      g("Background",
        oval("Sun", 700, -240, 620, 620, "#f0653f"),
        rect("Cream band", 0, 790, 1080, 290, "#fbf1dd")),
      photo("Your photo", 520, 450, 488, 566, ["#f7c59f", "#8c2f1b"], { radius: 244, fx: "soft" }),
      g("Headline",
        text("Weekend", "weekend", 72, 68, 800, 58, "#fbf1dd", { align: "left", font: "Avenir / Futura", weight: 600, ls: 18, caps: true }),
        text("Sale", "SALE", 64, 130, 960, 372, "#fbf1dd", { align: "left", font: "Condensed", weight: 800, lh: 1 }),
        text("Up to", "up to\n40% off", 76, 532, 380, 78, "#2b0f0a", { align: "left", font: "Avenir / Futura", weight: 800, lh: 1.05 })),
      g("Details",
        text("Dates", "Friday to Sunday", 72, 838, 420, 46, "#2b0f0a", { align: "left", font: "Georgia", weight: 700 }),
        text("Where", "In store and online", 72, 910, 420, 36, "#7a3b2c", { align: "left", font: "Georgia", weight: 400 }),
        line("Rule", 72, 988, 432, 988, "#e4472b", 8)),
    ] },
    { id: "quote-post", name: "Morning quote", cat: "Social", w: 1080, h: 1080, bg: "#103c3b", items: [
      g("Background",
        oval("Halo", 640, 640, 760, 760, "#16504c"),
        oval("Inner halo", 800, 800, 440, 440, "#103c3b")),
      g("Quote",
        text("Mark", "“", 90, 40, 300, 330, "#e9b44c", { align: "left", font: "Georgia", weight: 700, lh: 1 }),
        text("Words", "Small steps, taken every day, go further than you think.", 100, 310, 860, 92, "#f6efe0", { align: "left", font: "Georgia", weight: 400, lh: 1.22, wrap: true, maxLines: 5 })),
      g("Signature",
        line("Rule", 104, 872, 224, 872, "#e9b44c", 6),
        text("Who", "Notes to self", 104, 900, 500, 40, "#e9b44c", { align: "left", font: "Avenir / Futura", weight: 600, ls: 10, caps: true })),
    ] },
    { id: "workshop-post", name: "Workshop", cat: "Social", w: 1080, h: 1080, bg: "#f4f1ea", items: [
      g("Background",
        rect("Blue block", 0, 0, 1080, 610, "#2443c4"),
        oval("Yellow dot", 896, 44, 140, 140, "#ffcf3f"),
        rect("Pink square", 866, 500, 140, 140, "#ff8fa3", { rot: 12 })),
      g("Title",
        text("Kicker", "A hands-on workshop", 80, 92, 600, 34, "#cdd6ff", { align: "left", font: "Avenir / Futura", weight: 600, ls: 8, caps: true }),
        text("Headline", "Make your\nfirst zine", 76, 190, 860, 150, "#ffffff", { align: "left", font: "Gill Sans", weight: 800, lh: 1.04 })),
      photo("Your photo", 80, 660, 420, 340, ["#b9c4f5", "#2443c4"], { radius: 24 }),
      g("Details",
        text("Day", "Saturday 14 June", 556, 672, 450, 52, "#16192b", { align: "left", font: "Gill Sans", weight: 700 }),
        text("Time", "10:00 to 13:00", 556, 746, 450, 40, "#4c5068", { align: "left", font: "Gill Sans", weight: 400 }),
        text("Place", "The Reading Room\n12 Orchard Street", 556, 818, 450, 36, "#4c5068", { align: "left", font: "Gill Sans", weight: 400, lh: 1.35 }),
        text("Seats", "10 seats · free", 556, 940, 440, 34, "#16192b", { align: "left", font: "Gill Sans", weight: 700, bg: "#ffcf3f" })),
    ] },
    { id: "gig-portrait", name: "Open mic night", cat: "Social", w: 1080, h: 1350, bg: "#17120f", items: [
      photo("Your photo", 0, 0, 1080, 860, ["#7d4a39", "#1d1410"], { label: [0.5, 0.36] }),
      g("Shade",
        grad("Fade", 0, 470, 1080, 392, "#17120f", null, { from: [0.5, 1], to: [0.5, 0] })),
      g("Headline",
        text("Open", "OPEN MIC", 540, 700, 960, 250, "#ff7a3d", { font: "Impact", weight: 700, lh: 1 }),
        text("Sub", "poems · songs · stories", 540, 958, 900, 50, "#f5e9d7", { font: "Georgia", weight: 400, italic: true })),
      g("Details",
        line("Top rule", 80, 1066, 1000, 1066, "#4a3b33", 3),
        text("Date", "THU\n22 MAY", 80, 1100, 220, 62, "#f5e9d7", { align: "left", font: "Condensed", weight: 800, lh: 1.05 }),
        line("Divider", 342, 1096, 342, 1256, "#4a3b33", 3),
        text("Venue", "The Cellar Room\nDoors 19:30 · Sign up at the bar", 384, 1112, 620, 40, "#cdbba6", { align: "left", font: "Avenir / Futura", weight: 500, lh: 1.6 })),
    ] },
    { id: "product-portrait", name: "New in the shop", cat: "Social", w: 1080, h: 1350, bg: "#d9e0d0", items: [
      g("Background",
        rect("Card", 70, 70, 940, 1210, "#f7f5ee", { radius: 36 }),
        oval("Backdrop", 190, 250, 700, 700, "#e7cbb0")),
      photo("Your photo", 230, 290, 620, 620, ["#efe0cd", "#9a6b4b"], { circle: true, fx: "soft" }),
      g("Title",
        text("New", "new in", 540, 116, 500, 90, "#47603f", { font: "Script", weight: 700 }),
        text("Name", "Stoneware mug", 540, 970, 820, 92, "#24301f", { font: "Didot / Bodoni", weight: 700 }),
        text("Line", "Glazed by hand in small batches", 540, 1092, 800, 36, "#6b7564", { font: "Avenir / Futura", weight: 400 })),
      g("Price",
        oval("Price disc", 790, 760, 200, 200, "#47603f", { fx: "soft" }),
        text("Price", "$24", 890, 826, 160, 64, "#f7f5ee", { font: "Didot / Bodoni", weight: 700 }),
        text("Button", "Order today", 540, 1170, 500, 36, "#f7f5ee", { font: "Avenir / Futura", weight: 600, bg: "#24301f" })),
    ] },
    { id: "travel-story", name: "Slow weekend", cat: "Social", w: 1080, h: 1920, bg: "#0e2430", items: [
      photo("Your photo", 0, 0, 1080, 1920, ["#4f93a8", "#12303d"], { label: [0.5, 0.42] }),
      g("Shade",
        grad("Top shade", 0, 0, 1080, 520, "#071820", null, { from: [0.5, 0], to: [0.5, 1], opacity: 0.75 }),
        grad("Bottom shade", 0, 1100, 1080, 820, "#071820", null, { from: [0.5, 1], to: [0.5, 0], opacity: 0.95 })),
      g("Heading",
        text("Place", "Field notes · the north coast", 540, 150, 900, 40, "#ffffff", { font: "Avenir / Futura", weight: 600, ls: 10, caps: true }),
        line("Rule", 460, 232, 620, 232, "#ffd9a0", 5)),
      g("Title",
        text("Slow", "slow", 92, 1280, 800, 150, "#ffd9a0", { align: "left", font: "Didot / Bodoni", italic: true, weight: 400 }),
        text("Weekend", "Weekends", 86, 1430, 920, 230, "#ffffff", { align: "left", font: "Didot / Bodoni", weight: 700, lh: 1 }),
        text("Note", "Two days, one bag, no plans.", 92, 1690, 880, 44, "#d6e6ec", { align: "left", font: "Avenir / Futura", weight: 400 })),
    ] },
    { id: "menu-story", name: "Autumn menu", cat: "Social", w: 1080, h: 1920, bg: "#f3ecdf", items: [
      g("Background",
        rect("Frame", 44, 44, 992, 1832, null, { stroke: { color: "#5c6b3c", width: 5 }, radius: 8 })),
      photo("Your photo", 290, 120, 500, 500, ["#e2b276", "#7a3e22"], { circle: true }),
      g("Title",
        text("Season", "our", 540, 660, 400, 80, "#b4532a", { font: "Script", weight: 700 }),
        text("Menu", "Autumn menu", 540, 760, 900, 130, "#2f3720", { font: "Georgia", weight: 700 }),
        line("Rule", 420, 940, 660, 940, "#b4532a", 5)),
      g("Dishes",
        text("Dish 1", "Roast squash soup", 120, 1010, 640, 52, "#2f3720", { align: "left", font: "Georgia", weight: 700 }),
        text("Price 1", "8", 960, 1010, 120, 52, "#b4532a", { align: "right", font: "Georgia", weight: 700 }),
        text("About 1", "Sage butter, toasted seeds", 120, 1086, 700, 36, "#77705f", { align: "left", font: "Georgia", weight: 400, italic: true }),
        line("Dots 1", 120, 1170, 960, 1170, "#c9bfa9", 4, { dash: "dot" }),
        text("Dish 2", "Mushroom tart", 120, 1220, 640, 52, "#2f3720", { align: "left", font: "Georgia", weight: 700 }),
        text("Price 2", "12", 960, 1220, 120, 52, "#b4532a", { align: "right", font: "Georgia", weight: 700 }),
        text("About 2", "Thyme, soft cheese, green leaves", 120, 1296, 700, 36, "#77705f", { align: "left", font: "Georgia", weight: 400, italic: true }),
        line("Dots 2", 120, 1380, 960, 1380, "#c9bfa9", 4, { dash: "dot" }),
        text("Dish 3", "Spiced pear cake", 120, 1430, 640, 52, "#2f3720", { align: "left", font: "Georgia", weight: 700 }),
        text("Price 3", "7", 960, 1430, 120, 52, "#b4532a", { align: "right", font: "Georgia", weight: 700 }),
        text("About 3", "Warm, with vanilla cream", 120, 1506, 700, 36, "#77705f", { align: "left", font: "Georgia", weight: 400, italic: true })),
      g("Footer",
        rect("Footer band", 120, 1660, 840, 140, "#5c6b3c", { radius: 70 }),
        text("Hours", "Served daily from 17:00", 540, 1702, 740, 42, "#f3ecdf", { font: "Avenir / Futura", weight: 600 })),
    ] },
    { id: "drop-story", name: "Flash sale story", cat: "Social", w: 1080, h: 1920, bg: "#121212", items: [
      g("Background",
        text("Ghost 1", "SALE SALE", 540, 70, 1040, 230, "#3a3a3a", { font: "Impact", hollow: true, outline: { color: "#3f3f3f", width: 3 }, lh: 1 }),
        text("Ghost 2", "SALE SALE", 540, 1650, 1040, 230, "#3a3a3a", { font: "Impact", hollow: true, outline: { color: "#3f3f3f", width: 3 }, lh: 1 })),
      photo("Your photo", 110, 390, 860, 860, ["#7a7f86", "#1f2226"], { radius: 40 }),
      g("Offer",
        shape("star", "Burst", 720, 250, 320, 320, "#d7ff3e", { points: 14, inner: 80, rot: 8, fx: "soft" }),
        text("Burst text", "48h\nonly", 880, 344, 210, 62, "#121212", { font: "Avenir / Futura", weight: 800, lh: 1.05, rot: 8 }),
        text("Headline", "Everything\n30% off", 540, 1306, 940, 148, "#ffffff", { font: "Avenir / Futura", weight: 800, lh: 1.04 }),
        text("Code", "Use code SPRING30", 540, 1676, 600, 46, "#121212", { font: "Monospace", weight: 700, bg: "#d7ff3e" })),
    ] },

    /* ------------------------------------------------ video */
    { id: "howto-thumb", name: "How-to thumbnail", cat: "Video", w: 1280, h: 720, bg: "#102a52", items: [
      photo("Your photo", 620, 0, 660, 720, ["#8fb3d9", "#1d3b66"], { label: [0.62, 0.5] }),
      g("Shade",
        grad("Blend", 618, 0, 300, 720, "#102a52", null, { from: [0, 0.5], to: [1, 0.5] })),
      g("Headline",
        text("Tag", "Weekend project", 68, 66, 520, 34, "#ffffff", { align: "left", font: "Avenir / Futura", weight: 800, caps: true, bg: "#e2402f" }),
        text("Line 1", "FIX A", 60, 170, 640, 170, "#ffffff", { align: "left", font: "Impact", lh: 1, fx: "soft" }),
        text("Line 2", "SQUEAKY", 60, 340, 660, 170, "#ffd23f", { align: "left", font: "Impact", lh: 1, fx: "soft" }),
        text("Line 3", "DOOR", 60, 510, 640, 170, "#ffffff", { align: "left", font: "Impact", lh: 1, fx: "soft" })),
      g("Callout",
        oval("Time disc", 1040, 500, 180, 180, "#ffd23f", { fx: "lift" }),
        text("Minutes", "5\nmin", 1130, 532, 140, 52, "#102a52", { font: "Avenir / Futura", weight: 800, lh: 1.02 })),
    ] },
    { id: "versus-thumb", name: "This or that", cat: "Video", w: 1280, h: 720, bg: "#111111", items: [
      photo("Left photo", 0, 0, 634, 720, ["#f2a65a", "#8a3b12"], { label: [0.5, 0.4] }),
      photo("Right photo", 646, 0, 634, 720, ["#5ab7d8", "#124559"], { label: [0.5, 0.4] }),
      g("Labels",
        grad("Shade", 0, 420, 1280, 300, "#000000", null, { from: [0.5, 1], to: [0.5, 0], opacity: 0.85 }),
        text("Left", "OVEN", 317, 560, 500, 110, "#ffffff", { font: "Impact", fx: "soft" }),
        text("Right", "AIR FRYER", 963, 560, 560, 110, "#ffffff", { font: "Impact", fx: "soft" })),
      g("Versus",
        oval("Disc", 550, 270, 180, 180, "#ffffff", { fx: "lift" }),
        text("VS", "VS", 640, 314, 140, 80, "#111111", { font: "Impact" })),
    ] },

    /* ------------------------------------------------ banners */
    { id: "studio-x", name: "Studio header", cat: "Banners", w: 1500, h: 500, bg: "#1f1d1a", items: [
      g("Shapes",
        oval("Ochre circle", 1010, 60, 260, 260, "#d99b3f"),
        rect("Clay block", 1140, 190, 260, 260, "#b8533a"),
        oval("Cream circle", 940, 300, 150, 150, "#efe4cf"),
        shape("triangle", "Sage triangle", 1300, 40, 150, 140, "#7f9a7a")),
      g("Name",
        text("Studio", "Your Studio", 96, 118, 760, 128, "#f3ead9", { align: "left", font: "Palatino", weight: 700 }),
        line("Rule", 100, 300, 260, 300, "#d99b3f", 6),
        text("Services", "identity · print · web", 100, 330, 760, 38, "#c9bfac", { align: "left", font: "Avenir / Futura", weight: 500, ls: 16 })),
    ] },
    { id: "role-linkedin", name: "Profile banner", cat: "Banners", w: 1584, h: 396, bg: "#eef1f5", items: [
      g("Background",
        rect("Ink panel", 1140, 0, 444, 396, "#14324a"),
        oval("Teal ring", 1468, 280, 200, 200, null, { stroke: { color: "#1f9e8f", width: 32 } }),
        rect("Teal edge", 1140, 0, 14, 396, "#1f9e8f")),
      photo("Your photo", 1220, 66, 264, 264, ["#9fd6cc", "#14605a"], { circle: true }),
      g("Words",
        text("Headline", "I help small teams ship\ncalmer software.", 432, 84, 660, 60, "#14324a", { align: "left", font: "Gill Sans", weight: 700, lh: 1.2 }),
        line("Rule", 436, 262, 540, 262, "#1f9e8f", 6),
        text("Role", "Product design · Research · Writing", 432, 290, 660, 34, "#52677a", { align: "left", font: "Gill Sans", weight: 400 })),
    ] },
    { id: "garden-cover", name: "Community cover", cat: "Banners", w: 1640, h: 624, bg: "#24492f", items: [
      photo("Your photo", 880, 0, 760, 624, ["#a8c98a", "#2f5d34"]),
      g("Background",
        oval("Bulge", 700, -60, 300, 744, "#24492f"),
        sprig("Sprig", 640, 560, 1, "#6f9a5b", "#8fb277")),
      g("Words",
        text("Kicker", "Riverside community garden", 100, 110, 700, 32, "#cfe0b4", { align: "left", font: "Avenir / Futura", weight: 600, ls: 6, caps: true }),
        text("Headline", "Grow\ntogether", 94, 180, 720, 142, "#fbf6e6", { align: "left", font: "Georgia", weight: 700, lh: 1.02 }),
        text("When", "Saturdays 9 to 12 · all welcome", 100, 512, 520, 34, "#24492f", { align: "left", font: "Avenir / Futura", weight: 600, bg: "#f2c14e" })),
    ] },

    /* ------------------------------------------------ print */
    { id: "expo-poster", name: "Exhibition poster", cat: "Print", w: 1240, h: 1754, bg: "#f2efe8", items: [
      g("Header",
        text("Kicker", "An exhibition of new photography", 80, 76, 900, 30, "#161616", { align: "left", font: "Helvetica / Arial", weight: 700, ls: 4, caps: true }),
        line("Rule", 80, 136, 1160, 136, "#161616", 6),
        text("Title", "FORM &\nLIGHT", 72, 170, 1100, 270, "#161616", { align: "left", font: "Helvetica / Arial", weight: 800, lh: 0.98 })),
      photo("Your photo", 80, 760, 1080, 720, ["#b9b4a8", "#43403a"]),
      g("Accent", oval("Red dot", 930, 600, 230, 230, "#e0341f")),
      g("Details",
        line("Foot rule", 80, 1540, 1160, 1540, "#161616", 3),
        text("Dates", "3 – 28 October\nTuesday to Sunday", 80, 1575, 500, 38, "#161616", { align: "left", font: "Helvetica / Arial", weight: 700, lh: 1.4 }),
        text("Venue", "North Hall Gallery\nFree entry", 660, 1575, 500, 38, "#161616", { align: "left", font: "Helvetica / Arial", weight: 400, lh: 1.4 })),
    ] },
    { id: "bake-flyer", name: "Bake sale flyer", cat: "Print", w: 1240, h: 1754, bg: "#ffd567", items: [
      g("Background",
        oval("Plate", 210, 440, 820, 820, "#fff6dc"),
        shape("heart", "Heart left", 90, 1150, 120, 110, "#e2503f", { rot: -14 }),
        shape("heart", "Heart right", 1035, 470, 100, 92, "#e2503f", { rot: 16 })),
      g("Headline",
        text("Homemade", "~ all homemade ~", 620, 90, 900, 70, "#8a3a1c", { font: "Handwriting", weight: 700 }),
        text("Bake sale", "BAKE SALE", 620, 200, 1100, 240, "#5a2410", { font: "Condensed", weight: 800, lh: 1 })),
      photo("Your photo", 270, 500, 700, 700, ["#f6b98b", "#a34a22"], { circle: true }),
      g("Details",
        rect("Ticket", 140, 1330, 960, 300, "#5a2410", { radius: 32 }),
        text("When", "Sunday 8 March · 11 – 3", 620, 1376, 860, 62, "#ffd567", { font: "Avenir / Futura", weight: 800 }),
        text("Where", "School hall, Maple Lane", 620, 1470, 860, 44, "#fff6dc", { font: "Avenir / Futura", weight: 500 }),
        text("Why", "Every coin goes to the library fund", 620, 1546, 860, 36, "#f3b98f", { font: "Georgia", italic: true, weight: 400 }),
        text("Bring", "Bring a bag and an appetite", 620, 1668, 900, 38, "#5a2410", { font: "Handwriting", weight: 700 })),
    ] },
    { id: "business-card", name: "Business card", cat: "Print", w: 1050, h: 600, bg: "#f6f3ec", items: [
      g("Mark",
        rect("Panel", 0, 0, 360, 600, "#14392c"),
        oval("Ring", 90, 170, 180, 180, null, { stroke: { color: "#d8b25c", width: 8 } }),
        text("Initials", "AM", 180, 224, 140, 68, "#f6f3ec", { font: "Didot / Bodoni", weight: 700 }),
        text("Trade", "joinery", 180, 404, 260, 34, "#d8b25c", { font: "Avenir / Futura", weight: 500, ls: 16 })),
      g("Name",
        text("Name", "Alex Morgan", 440, 110, 540, 70, "#14392c", { align: "left", font: "Didot / Bodoni", weight: 700 }),
        text("Role", "Furniture maker", 444, 204, 500, 32, "#7a7263", { align: "left", font: "Avenir / Futura", weight: 500 }),
        line("Rule", 446, 284, 540, 284, "#d8b25c", 6)),
      g("Contact",
        text("Phone", "+00 1234 567 890", 444, 336, 540, 30, "#2b2a26", { align: "left", font: "Avenir / Futura", weight: 500 }),
        text("Email", "alex@example.com", 444, 390, 540, 30, "#2b2a26", { align: "left", font: "Avenir / Futura", weight: 500 }),
        text("Web", "example.com", 444, 444, 540, 30, "#2b2a26", { align: "left", font: "Avenir / Futura", weight: 500 })),
    ] },

    /* ------------------------------------------------ invitations */
    { id: "wedding-invite", name: "Wedding invitation", cat: "Invites", w: 1500, h: 2100, bg: "#f7f2e8", items: [
      g("Border",
        rect("Outer line", 80, 80, 1340, 1940, null, { stroke: { color: "#9b8456", width: 5 } }),
        rect("Inner line", 106, 106, 1288, 1888, null, { stroke: { color: "#9b8456", width: 2 } })),
      sprig("Top sprig", 180, 400, 1, "#8a9a7b", "#6f7f62"),
      sprig("Top sprig right", 1320, 400, -1, "#8a9a7b", "#6f7f62"),
      g("Names",
        text("Intro", "Together with their families", 750, 450, 1100, 52, "#6d6657", { font: "Garamond", italic: true, weight: 400 }),
        text("First", "Alex", 750, 600, 1100, 240, "#2f3b2b", { font: "Script", weight: 700 }),
        text("And", "&", 750, 900, 300, 130, "#9b8456", { font: "Garamond", italic: true, weight: 400 }),
        text("Second", "Sam", 750, 1070, 1100, 240, "#2f3b2b", { font: "Script", weight: 700 }),
        text("Ask", "invite you to celebrate their wedding", 750, 1420, 1100, 54, "#6d6657", { font: "Garamond", weight: 400 })),
      g("Date",
        line("Rule", 630, 1540, 870, 1540, "#9b8456", 4),
        text("Day", "Saturday 12 September", 750, 1600, 1100, 72, "#2f3b2b", { font: "Garamond", weight: 700, caps: true, ls: 6 }),
        text("Venue", "at four in the afternoon\nThe Old Orchard, Willow Lane\nDinner and dancing to follow", 750, 1740, 1100, 46, "#6d6657", { font: "Garamond", weight: 400, lh: 1.5 })),
    ] },
    { id: "birthday-invite", name: "Birthday party", cat: "Invites", w: 1080, h: 1350, bg: "#2b3fbf", items: [
      g("Confetti",
        oval("Dot 1", 70, 90, 70, 70, "#ffcb47"), oval("Dot 2", 930, 240, 44, 44, "#ff7aa2"), oval("Dot 3", 120, 620, 36, 36, "#6ee7c8"),
        rect("Strip 1", 860, 80, 130, 28, "#6ee7c8", { rot: 35, radius: 14 }), rect("Strip 2", 40, 420, 120, 26, "#ff7aa2", { rot: -40, radius: 13 }),
        rect("Strip 3", 920, 700, 110, 24, "#ffcb47", { rot: 62, radius: 12 }), shape("triangle", "Flag", 180, 250, 66, 60, "#ff7aa2", { rot: 24 }),
        shape("star", "Star", 900, 520, 90, 90, "#ffcb47", { points: 5, inner: 46, rot: -12 })),
      photo("Your photo", 300, 110, 480, 480, ["#ffd0dc", "#c2476f"], { circle: true, fx: "sticker" }),
      g("Headline",
        text("Kicker", "you're invited", 540, 640, 900, 56, "#ffcb47", { font: "Handwriting", weight: 700 }),
        text("Who", "Jo turns 30", 540, 736, 980, 170, "#ffffff", { font: "Rounded", weight: 900 })),
      g("Details",
        rect("Card", 110, 980, 860, 280, "#fff7ea", { radius: 40 }),
        text("When", "Friday 6 June, 8 pm", 540, 1022, 760, 58, "#1d2568", { font: "Rounded", weight: 800 }),
        text("Where", "Rooftop at 40 Mill Street", 540, 1112, 760, 42, "#4a528f", { font: "Rounded", weight: 500 }),
        text("Reply", "Tell us you are coming", 540, 1184, 700, 34, "#c2476f", { font: "Rounded", weight: 700 })),
    ] },
    { id: "quote-wide", name: "Quote with photo", cat: "Social", w: 1600, h: 900, bg: "#efe7da", items: [
      photo("Your photo", 0, 0, 700, 900, ["#c8a58a", "#5b3b2c"]),
      g("Quote",
        text("Words", "“The best time to start is while you are still curious.”", 800, 170, 720, 96, "#2a211b", { align: "left", font: "Palatino", weight: 400, lh: 1.24, wrap: true, maxLines: 6 }),
        line("Rule", 814, 704, 914, 704, "#b4532a", 6),
        text("Name", "Robin Hale", 812, 736, 600, 40, "#2a211b", { align: "left", font: "Avenir / Futura", weight: 700 }),
        text("Title", "Gardener and part-time poet", 812, 796, 640, 32, "#7c6d60", { align: "left", font: "Avenir / Futura", weight: 400 })),
    ] },
  ];

  /* ------------------------------------------------------------ build */
  const rad = (d) => (d * Math.PI) / 180;

  /** The "your photo" picture of an empty frame, at the frame's shape: soft hills in the template's colours, a picture
   *  glyph and the words. Returns a canvas. */
  function placeholder(it, newCanvas, roundRect) {
    const k = Math.min(1, 1600 / Math.max(it.w, it.h));
    const W = Math.max(2, Math.round(it.w * k)), H = Math.max(2, Math.round(it.h * k));
    const c = newCanvas(W, H), x = c.getContext("2d");
    clipFrame(x, W, H, it.circle ? "circle" : "rect", (it.radius || 0) * k, roundRect);
    const gr = x.createLinearGradient(0, 0, W * 0.35, H);
    gr.addColorStop(0, it.tones[0]); gr.addColorStop(1, it.tones[1]);
    x.fillStyle = gr; x.fillRect(0, 0, W, H);
    const hill = (base, amp, phase, alpha) => {
      x.beginPath(); x.moveTo(0, H);
      for (let i = 0; i <= 40; i++) x.lineTo((W * i) / 40, H * (base + amp * Math.sin(phase + i * 0.17) + amp * 0.4 * Math.sin(phase * 2 + i * 0.41)));
      x.lineTo(W, H); x.closePath();
      x.fillStyle = `rgba(0,0,0,${alpha})`; x.fill();
    };
    hill(0.74, 0.07, 1.2, 0.14); hill(0.86, 0.05, 3.4, 0.18);
    const [u, v] = it.label || [0.5, 0.5];
    const s = Math.max(14, Math.min(W * 0.075, H * 0.085, 64));
    const cx = W * u, cy = H * v;
    x.strokeStyle = x.fillStyle = "rgba(255,255,255,0.94)";
    x.lineWidth = Math.max(2, s * 0.13); x.lineJoin = x.lineCap = "round";
    const iw = s * 2.4, ih = s * 1.8, ix = cx - iw / 2, iy = cy - ih - s * 0.25;
    x.beginPath(); roundRect(x, ix, iy, iw, ih, s * 0.28); x.stroke();
    x.beginPath(); x.arc(ix + iw * 0.7, iy + ih * 0.33, s * 0.2, 0, Math.PI * 2); x.fill();
    x.beginPath(); x.moveTo(ix + iw * 0.12, iy + ih * 0.84); x.lineTo(ix + iw * 0.38, iy + ih * 0.46); x.lineTo(ix + iw * 0.58, iy + ih * 0.7); x.lineTo(ix + iw * 0.7, iy + ih * 0.58); x.lineTo(ix + iw * 0.9, iy + ih * 0.84); x.stroke();
    x.textAlign = "center"; x.textBaseline = "top";
    x.shadowColor = "rgba(0,0,0,0.35)"; x.shadowBlur = s * 0.4;
    let fs = s * 0.8;
    const words = "Drop your photo here";
    x.font = `600 ${fs}px system-ui, sans-serif`;
    const wide = x.measureText(words).width;
    if (wide > W * 0.86) { fs *= (W * 0.86) / wide; x.font = `600 ${fs}px system-ui, sans-serif`; }
    x.fillText(words, cx, cy + s * 0.15);
    return c;
  }
  /** Clip x (a W × H canvas) to a frame's shape. */
  function clipFrame(x, W, H, kind, radius, roundRect) {
    if (kind === "circle") { x.beginPath(); x.ellipse(W / 2, H / 2, W / 2, H / 2, 0, 0, Math.PI * 2); x.clip(); }
    else if (radius > 0) { x.beginPath(); roundRect(x, 0, 0, W, H, radius); x.clip(); }
  }

  /** Effects at a fixed strength per design (not scaled with the document, unlike the panel's one-click looks). */
  function effects(kind, unit) {
    const shadow = { on: true, color: "#000000", opacity: 0.35, blur: 24 * unit, x: 0, y: 12 * unit };
    const glow = { on: false, color: "#ffd166", opacity: 0.85, size: 28 * unit };
    const stroke = { on: false, color: "#ffffff", opacity: 1, width: 10 * unit };
    if (kind === "lift") Object.assign(shadow, { blur: 44 * unit, y: 22 * unit, opacity: 0.32 });
    if (kind === "sticker") { Object.assign(stroke, { on: true, width: 14 * unit }); Object.assign(shadow, { blur: 18 * unit, y: 8 * unit }); }
    return { shadow, glow, stroke };
  }

  /**
   * The template as a new document. kit gives what the editor owns:
   *   uid(), fitText(L), measure(L) → the text layout, newCanvas(w, h), roundRect(x, …), addPicture(canvas, name) → source id.
   * addPicture may be asynchronous (the editor keeps the picture with the session).
   */
  async function build(tpl, kit) {
    const doc = { w: tpl.w, h: tpl.h, bg: tpl.bg, name: `${tpl.name}.png`, size: 0, layers: [], groups: [] };
    const unit = Math.max(tpl.w, tpl.h) / 1400;
    let slot = 0;
    const base = (type, name) => ({ id: kit.uid(), type, name, visible: true, locked: false, opacity: 1, blend: "source-over", x: 0, y: 0, w: 1, h: 1, rot: 0, flipX: false, flipY: false });
    const boxed = (L, it) => { L.x = it.x + it.w / 2; L.y = it.y + it.h / 2; L.w = it.w; L.h = it.h; L.rot = it.rot || 0; if (it.opacity != null) L.opacity = it.opacity; return L; };
    const make = async (it, group) => {
      let L;
      if (it.k === "photo") {
        const src = await kit.addPicture(placeholder(it, kit.newCanvas, kit.roundRect), `${it.name}.png`);
        L = boxed(base("image", it.name), it);
        Object.assign(L, { src, adj: {}, filter: null, curves: null, mask: [],
          slot: { n: ++slot, shape: it.circle ? "circle" : "rect", radius: it.radius || 0, orig: null, ox: 0.5, oy: 0.5, zoom: 1 } });
      } else if (it.k === "text") {
        L = base("text", it.name);
        Object.assign(L, {
          text: it.text, font: it.font || "System", size: it.size, weight: it.weight || 400, italic: Boolean(it.italic), color: it.color,
          align: it.align || "center", lineHeight: it.lh || 1.15, letterSpacing: it.ls || 0, curve: it.curve || 0, deco: "none", caps: Boolean(it.caps), hollow: Boolean(it.hollow), rot: it.rot || 0,
          stroke: it.outline ? { on: true, color: it.outline.color, width: it.outline.width } : { on: false, color: "#000000", width: 4 },
          shadow: { on: Boolean(it.fx), color: "#000000", blur: 18 * unit, x: 0, y: 6 * unit, opacity: 0.4 },
          bg: { on: Boolean(it.bg), color: it.bg || "#111111", radius: 100, opacity: 1 },
        });
        if (it.wrap) L.wrap = it.w;
        // Shrink until the words fit: every line within w, no word broken, and no more lines than the design has room for.
        const words = String(it.caps ? it.text.toUpperCase() : it.text).split(/\s+/).filter(Boolean);
        const lines = it.maxLines || String(it.text).split("\n").length;
        for (let i = 0; i < 80; i++) {
          const m = kit.measure(L);
          const fits = it.wrap ? m.lines.length <= lines && words.every((t) => kit.measure({ ...L, text: t, wrap: 0 }).w - 2 * m.pad <= it.w) : m.w - 2 * m.pad <= it.w;
          if (fits || L.size <= 8) break;
          L.size = Math.max(8, L.size * 0.95);
        }
        L.size = Math.round(L.size * 10) / 10;
        const m = kit.fitText(L);
        const half = (Math.abs(Math.cos(rad(L.rot))) * L.w) / 2;
        L.x = it.rot ? it.x : L.align === "left" ? it.x - m.pad + half : L.align === "right" ? it.x + m.pad - half : it.x;
        L.y = it.y - m.pad + L.h / 2;
        // A pill keeps its left or right edge where the design put it, padding included.
        if (it.bg && L.align === "left") L.x += m.pad;
        if (it.opacity != null) L.opacity = it.opacity;
      } else if (it.k === "grad") {
        L = boxed(base("draw", it.name), it);
        L.strokes = [{ id: kit.uid(), tool: "gradient", kind: it.radial ? "radial" : "linear", a: it.from || [0.5, 0], b: it.to || [0.5, 1], c1: it.c1, c2: it.c2, opacity: 1 }];
      } else {
        L = base("shape", it.name);
        if (it.k === "line") {
          const dx = it.x2 - it.x1, dy = it.y2 - it.y1;
          Object.assign(L, { kind: "line", x: (it.x1 + it.x2) / 2, y: (it.y1 + it.y2) / 2, w: Math.hypot(dx, dy), h: Math.max(2, it.width), rot: (Math.atan2(dy, dx) * 180) / Math.PI,
            fill: { on: false, color: it.color }, stroke: { on: true, color: it.color, width: it.width, dash: it.dash || "solid" }, radius: 0, sides: 6, points: 5, inner: 45 });
        } else {
          boxed(L, it);
          Object.assign(L, { kind: it.k, fill: { on: Boolean(it.fill), color: it.fill || "#ffffff" },
            stroke: it.stroke ? { on: true, color: it.stroke.color, width: it.stroke.width, dash: it.stroke.dash || "solid" } : { on: false, color: "#ffffff", width: 6, dash: "solid" },
            radius: it.radius || 0, sides: it.sides || 6, points: it.points || 5, inner: it.inner || 45 });
        }
      }
      if (it.fx && it.k !== "text") L.fx = effects(it.fx, unit);
      if (group) L.group = group;
      doc.layers.push(L);
    };
    const walk = async (items, group) => {
      for (const it of items) {
        if (it.k !== "group") { await make(it, group); continue; }
        if (group) { await walk(it.items, group); continue; } // one level of groups only
        const gid = kit.uid();
        doc.groups.push({ id: gid, name: it.name, open: false });
        await walk(it.items, gid);
      }
    };
    await walk(tpl.items, null);
    return doc;
  }

  window.OXI_IMAGE_TEMPLATES = { list: LIST, byId: Object.fromEntries(LIST.map((t) => [t.id, t])), build, clipFrame };
})();
