// A file of house plans, invented for the tests.

import type { Json } from "../src/engine/plan.ts";

/** A living room with a kitchen beside it, as wide as asked, a table with the option Porch and a plant with Yard. */
export function entry(id: string, width: number, about: Json): Json {
  const plan: Json = {
    grid: { lines_x: [5000, width], lines_y: [4000] },
    "group:Outside": { pick: "any", default: ["Porch"] },
    "room:Living": { type: "living", x: [0, 1], y: [0, 1], window: { wall: "top", offset: 1500, width: 2000 }, sofa: { wall: "left", offset: 800, width: 2200 } },
    "room:Kitchen": { type: "kitchen", x: [1, 2], y: [0, 1], sink: { wall: "top", offset: 600, width: 800 }, "table:1:Outside:Porch": { wall: "right", offset: 1000, width: 900 }, "fridge:1:Outside:Yard": { wall: "bottom", offset: 100, width: 600 } },
    "door:Living-Kitchen": { between: ["Living", "Kitchen"], width: 900 },
    "door:outside-Living": { between: ["outside", "Living"], side: "bottom", width: 1000 }
  };
  return { id, name: `House ${id}`, description: "Invented.", style: "modern", properties: { storeys: 1, bedrooms: 1, bathrooms: 1, area: 30, shape: "rectangle", orientation: { living: ["back"] }, features: [], ...about }, plandl: { version: "1.0", "plan:House": plan } };
}
export const FILE = { version: 1, plans: [entry("a", 8000, {}), entry("b", 9000, { bedrooms: 3, features: ["sauna"] }), entry("c", 17000, { bedrooms: 3, storeys: 2 })] };
