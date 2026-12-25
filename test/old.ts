// A plan in the form the language had before it was final.

import type { Json } from "../src/engine/plan.ts";

/** As SkyPlanDL saved one, without errors, with PlanDL 0.13.1: storeys in order, a pool's size, a round shower, and a door slid along its wall by hand. */
export const OLD: Json = {
  version: "1.0",
  "plan:House": {
    grid: { lines_x: [5000, 8000], lines_y: [4000] },
    "storey:Cellar": { basement: true, height: 2400, "room:Store": { type: "storage", x: [0, 1], y: [0, 1] } },
    "storey:Ground": {
      height: 2700,
      "room:main": { type: "living", x: [0, 1], y: [0, 1], window: { wall: "bottom", offset: 1500, width: 2000 } },
      "room:Bath": { type: "bathroom", x: [1, 2], y: [0, 1], shower: { wall: "top", offset: 0, width: 900, depth: 900, quadrant: "start" } },
      "door:Main-Bath": { width: 800, wall: "Bath.left", offset: 2150 },
      "door:outside-Main": { between: ["outside", "main"], side: "left", width: 1000 }
    }
  },
  "plot:Plot": { points: [[0, 0], [20000, 0], [20000, 24000], [0, 24000]], "building:House": { plan: "House", at: [5000, 7000] }, "pool:Pool": { size: [8000, 4000], at: [9000, 17000] } }
};
