// A conversation played without a microphone, a key or a network: what a person says, and what the model answers when it
// has heard it. The same engine runs it as runs a real one, and the tests replay it too.

import type { Json } from "../engine/plan.ts";

export type Call = [name: string, args: Json];

export interface Answer {
  /** Answered once these words have been heard. */
  heard: RegExp;
  calls: Call[];
  /** Answered when the checker sent some of the calls back. */
  repair?: Call[];
}

export interface Turn {
  says: string;
  /** Quiet after it, ms: time to look. */
  pause: number;
  answers: Answer[];
  /** What the voice says when it is done. */
  voice: string;
}

const change = (plan: Json): Call => ["change_plan", { patch: { "plan:House": plan } }];

export const DEMO: Turn[] = [
  {
    says: "I'd like a small house. Let's start with a living room, five and a half metres by four, with a big window at the bottom, and a sofa and a TV.",
    pause: 900,
    answers: [
      {
        heard: /by four/,
        calls: [change({ grid: { lines_x: [5500], lines_y: [4000] }, "room:Living": { type: "living", x: [0, 1], y: [0, 1] } })]
      },
      { heard: /big window/, calls: [change({ "room:Living": { window: { wall: "bottom", offset: 1500, width: 2400 } } })] },
      {
        heard: /a TV/,
        calls: [change({ "room:Living": { sofa: { wall: "left", offset: 800, width: 2200 } } }), change({ "room:Living": { tv_stand: { wall: "right", offset: 1100, width: 1600 } } })]
      }
    ],
    voice: "There's your living room, with the sofa facing the TV."
  },
  {
    says: "Next to it on the right, a kitchen three metres wide, open to the living room, and a hall behind them both with the front door.",
    pause: 900,
    answers: [
      {
        heard: /kitchen three metres wide/,
        calls: [
          change({
            grid: { lines_x: [5500, 8500] },
            "room:Kitchen": {
              type: "kitchen", x: [1, 2], y: [0, 1],
              window: { wall: "right", offset: 1200, width: 1200 },
              cabinet: { wall: "right", offset: 600, width: 3300 },
              sink: { wall: "right", offset: 1400, width: 800 },
              cooktop: { wall: "right", offset: 2700, width: 600 },
              fridge: { wall: "right", offset: 0, width: 600 }
            }
          })
        ]
      },
      { heard: /open to the living room/, calls: [change({ "opening:Living-Kitchen": { between: ["Living", "Kitchen"], width: 1000, at: "start" } })] },
      {
        heard: /front door/,
        calls: [
          change({
            grid: { lines_y: [4000, 5500] },
            "room:Hall": { type: "circulation", x: [0, 2], y: [1, 2], window: { wall: "right", offset: 300, width: 800 } },
            "door:outside-Hall": { between: ["outside", "Hall"], side: "left", width: 1000, at: "center" },
            "opening:Hall-Living": { between: ["Hall", "Living"], width: 1400, at: "center" }
          })
        ]
      }
    ],
    voice: "Kitchen on the right, and a hall across the back with the front door at the left end."
  },
  {
    says: "Behind the hall I need a big bedroom with a double bed and a wardrobe, and a bathroom with a shower.",
    pause: 1000,
    answers: [
      {
        heard: /big bedroom/,
        calls: [
          change({
            grid: { lines_y: [4000, 5500, 9000] },
            "room:Bedroom": { type: "bedroom", x: [0, 1], y: [2, 3], window: { wall: "top", offset: 1600, width: 2000 } },
            "door:Hall-Bedroom": { between: ["Hall", "Bedroom"], width: 900, at: "end" }
          })
        ]
      },
      {
        heard: /a wardrobe/,
        calls: [
          change({ "room:Bedroom": { bed: { wall: "left", offset: 900, width: 1800, nightstands: "both" } } }),
          change({ "room:Bedroom": { wardrobe: { wall: "right", offset: 1200, width: 2200 } } })
        ]
      },
      {
        heard: /a shower/,
        calls: [
          change({
            "room:Bathroom": {
              type: "bathroom", x: [1, 2], y: [2, 3],
              window: { wall: "top", offset: 1200, width: 600 },
              shower: { wall: "right", offset: 2500, width: 900 },
              sink: { wall: "right", offset: 1300, width: 800 },
              toilet: { wall: "right", offset: 400, width: 500 }
            },
            "door:Hall-Bathroom": { between: ["Hall", "Bathroom"], width: 800, at: "start" }
          })
        ]
      }
    ],
    voice: "The bedroom and the bathroom are in, both off the hall."
  },
  {
    says: "Make the kitchen bigger.",
    pause: 1200,
    answers: [
      {
        heard: /kitchen bigger/,
        calls: [change({ grid: { lines_x: [5500, 9500] }, "room:Kitchen": { table: { wall: "left", offset: 2600, width: 1000, depth: 700, chairs: ["front", "start"] } } })]
      }
    ],
    voice: "The kitchen is a metre wider now, with room for a small table."
  },
  {
    says: "And move the sofa to the other wall.",
    pause: 1300,
    answers: [
      {
        heard: /other wall/,
        // The first try leaves the sofa in the opening to the kitchen; the checker says so, and it is mended.
        calls: [change({ "room:Living": { sofa: { wall: "right", offset: 200 }, tv_stand: { wall: "left", offset: 1100 } } })],
        repair: [change({ "room:Living": { sofa: { offset: 1500 }, tv_stand: { offset: 1800 } } })]
      }
    ],
    voice: "The sofa and the TV have changed places."
  },
  { says: "Show me in 3D.", pause: 3500, answers: [], voice: "Here it is from above." },
  { says: "Go to the living room.", pause: 3500, answers: [], voice: "You're in the living room." },
  {
    says: "Put an armchair here by the window.",
    pause: 3000,
    answers: [{ heard: /by the window/, calls: [change({ "room:Living": { armchair: { wall: "left", offset: 200, padding: 300, width: 850 } } })] }],
    voice: "There's an armchair by the window."
  },
  { says: "Go to the kitchen.", pause: 5500, answers: [], voice: "This way." },
  { says: "Back to the plan.", pause: 1500, answers: [], voice: "Here's the plan." },
  { says: "Undo.", pause: 1500, answers: [], voice: "The armchair is gone again." }
];
