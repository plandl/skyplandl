# SkyPlanDL

Talk, and a floor plan is built as you speak. SkyPlanDL is a desktop app: you describe a home, and its plan grows on the screen while you are still talking. Change it, look at it in 3D and walk through it, all by voice. You say it "Sky Plandel".

![The plan fills the window. A house is described, the words appear over the plan as they are said, and it grows room by room, then is seen in 3D and walked through](docs/demo.webp)

*The app's built-in demo: scripted words and answers, run by the same engine as a real conversation.*

- **The plan grows while you talk.** "A living room, five by four, with a big window…" is drawn before you have finished the sentence.
- **Change anything.** "Make the kitchen bigger." "Move the sofa to the other wall." "Undo."
- **Start from a whole house.** "Something with three bedrooms and a sauna, for a narrow plot." A hundred ready-made houses come with the app: the AI finds one that fits, turns it to the street and the sun, and you change it from there.
- **Move things while you talk.** Drag a wall, a door, the sofa, a tree or the fence, even while the AI is changing the plan: both changes are kept.
- **Walk through it.** "Show me around the house." "Go to the kitchen." You go on foot, through the doors and up the stairs, and hear what each room is. The plan can change during the walk, and you stay where you are.
- **See it in another season.** "Show me how it looks in autumn." "At sunset." "In December, at night." "Back to normal."
- **Interrupt it.** The app listens while it speaks and stops when you do. Esc stops whatever it is doing.
- **Nothing but the plan.** The plan fills the window. The microphone button and the words you are saying lie over it, and the words fade once they are done.
- **Your files.** Plans are open [PlanDL](https://plandl.org) files (`.plandl.json`), opened and saved wherever you like. A plan saved before PlanDL 0.15 still opens: its file stays as it is, and saving makes a new one.

It is an early version, made on macOS. CI installs it and plays its demo on macOS, Windows and Ubuntu. Talking has been tried with recorded speech on macOS only, not yet on Windows or Linux.

## Install

One line builds the newest version from source and installs it. It takes 5 to 10 minutes.

**macOS** 14.5 or newer, in Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/plandl/skyplandl/main/install.sh | bash
```

**Linux**, in a terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/plandl/skyplandl/main/install.sh | bash
```

**Windows** 10 or 11, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/plandl/skyplandl/main/install.ps1 | iex
```

The same line again brings the app up to date. Save your plan and quit the app first: it never closes an open one, but stops and says so. You can read the scripts first: [install.sh](install.sh), [install.ps1](install.ps1).

- **What it needs.** A C compiler and, on Linux, WebKitGTK: `xcode-select --install` on a Mac, Microsoft's C++ build tools on Windows, a few packages on Linux. If something is missing, it stops and gives you the command that installs it.
- **What it fetches.** Node.js and Rust, if yours are missing or too old, from nodejs.org and rust-lang.org into a temporary folder that it deletes at the end. It never asks for an administrator's password.
- **Where the app goes.** `/Applications` on a Mac, the Start menu on Windows (`%LOCALAPPDATA%\Programs\SkyPlanDL`), `~/.local/bin/skyplandl` and your applications on Linux. To remove it, delete it there.

## From a checkout

With [Node.js](https://nodejs.org) 22.18 or newer, [Rust](https://rustup.rs) 1.94 or newer and [what Tauri needs](https://tauri.app/start/prerequisites/):

```sh
git clone https://github.com/plandl/skyplandl
cd skyplandl
npm install
npm run demo      # the demo: no key, no microphone, no network
npm start         # the app
npm run package   # on a Mac: an app to double-click, in src-tauri/target/release/bundle/macos/
```

## Talk to it

To talk, you need an [OpenRouter](https://openrouter.ai) API key. The app asks for it the first time you press the microphone. Give the key a spending limit on openrouter.ai, and keep at least $1 of credit: OpenRouter holds $0.50 while a voice session is open.

macOS asks once whether SkyPlanDL may use the microphone. Started with `npm start`, it may be the terminal that macOS asks about. A new build of the app is a new app to macOS, so it may ask again for the microphone and for the key in the Keychain.

Let the voice finish, or pause a moment after it stops: words said over it can lose their beginning, because the echo canceller takes them out with the voice.

The app is made for talking and dragging: there is nothing to type in. The microphone button shows what it is doing: Talk, Connecting, Listening with a wave that moves with your voice, Muted, or Try again when something went wrong, with the reason above it. Space presses it, and so does ⇧⌘M (Ctrl+Shift+M). While the plan is being changed a Stop button stands beside it; Esc does the same.

Your words appear over the plan as you say them, and under them what the app answers or did. Both fade after a moment; a question stays until you answer. They step aside when you drag something under them. No list of the conversation is kept on the screen.

**Choose the model that draws** in Settings (⌘, or Ctrl+,), next to the key. Each says what an hour costs and what to expect: the cheapest make mistakes. It holds from your next words and is remembered. The voice is always Muse: in our trials no other wrote down the words while they were being said.

**Changes are animated** in 2D and in 3D: walls draw themselves or rise from the ground, furniture drops into place, what moves glides. It takes less than a second and holds nothing up. Turn it off with Animate changes in Settings; it is also off when the computer is set to reduce motion.

## Move things yourself

A new plan starts from the land: an empty plot. Drag its fences and corners to its size, or say how big it is; the house is built on it as you talk.

- **Drag what is there** in the 2D plan: walls by their grid lines, doors, windows, furniture, the gate, trees and other garden things, and the house by the handle at its corner. Drag either end of a window to make it wider or narrower. Paths find their own way from the gate to the door, so they follow. Dragging adds nothing new: for that, say it.
- **Together with the AI.** You can drag while it is changing the plan, and both changes are kept. Where the two disagree, what you put by hand stays, and the AI is told. Every drag is one step to undo.

## Point and say

Click a window, a piece of furniture, a wall or a room, in 2D, in 3D, from outside or on a walk. It is marked in the picture and named above the microphone, and the AI knows it is selected. Then say "make this wider", "remove it", "put a table in here" or "what is this?". You can click while you talk: "this" is what was selected when you said it.

- A house selected by the handle at its corner shows its width and depth in the 2D plan, from outer wall to outer wall and without its terraces, also while you drag it. So do a carport and a pool.
- It stays selected from view to view, until you click something else, or nothing, or press Esc. If it is removed, undo brings it back selected.
- A drag turns the picture and selects nothing. A click on a door still opens or shuts it, and one on a fireplace lights it; both are selected too.
- On a walk, a click on the floor takes you there, so to select the room click its ceiling.

## An apartment

Say "make it an apartment", "a two-room flat on the ninth floor", or open a file of one. The land goes, and the roof with it: the home is one of many in a building. Its front door opens onto the building's corridor, and the city is outside its windows, as far down as the storey it is on.

- "From outside" takes you onto its balcony, looking out over the city, or into the corridor when there is no balcony.
- A tour starts in the corridor. A season or an hour asked for from the plan is seen from the balcony, or out of a window.
- It has no garden, garage, basement or steps outside, and the ready-made houses are houses. "Make it a house" turns it back.

## A tour of the house

"Show me around", "fly me through the house" or "give me a tour" starts at the front door and goes from room to room: the living rooms first, then the kitchen, the bedrooms and the rest, one storey after another. In each room you look at what is worth seeing, and are told its name, its size and what is in it.

- "Next room" goes on at once, "stop" or Esc stops, and "go on" takes up the tour where it was left. "Show me around upstairs" keeps to that storey.
- Drag, or press a walking key, and you have the walk in hand. A tour waits for you, and goes on when you have been still for a few seconds.
- The way is found on foot and indoors. It leads out of doors only to what has no way indoors, such as a separate flat. A room whose door is blocked by furniture cannot be walked to: the camera glides straight into it.
- In a large house the toilets and store rooms are left out.

## Seasons and hours

Ask to see the house in spring, summer, autumn or winter, in a month or on a date, at sunrise, in the morning, at noon, in the afternoon, at sunset, in the evening, at night or at a clock time: "show me how it looks in autumn", "at sunset", "on a winter night". From the plan the view goes outside; on a walk you stay where you are. "Back to normal" returns to what you saw before. The plan itself does not change, so there is nothing to undo.

- The app picks the day when the season shows most where the house stands: autumn comes in October or November in Europe, in April or May in Australia. Sunrise and sunset are those of the place and the day.
- The place and north are those in the Sun panel, London until you choose another. The panel opens with the day and hour you asked for, and you can go on from there by hand.
- The colours are in the garden. Without trees there is little of autumn to see, and the app says so.

## What is sent, and where

Everything goes to [OpenRouter](https://openrouter.ai/privacy), which passes it to the provider of the model, and nowhere else. SkyPlanDL has no server, no account and no analytics.

| What | When | To |
| --- | --- | --- |
| The microphone's sound | From pressing Talk until you mute it or it disconnects; the wave on the button shows it | Meta's Muse Realtime Voice 1.0, the voice |
| The words said, the plan, what is on screen and what is selected | After each phrase | The builder, the model that draws: OpenAI's or Anthropic's, as chosen in Settings |
| Short facts about what was done, for the voice to say | When you stop speaking | Muse |

Muted, no sound is sent. After two and a half minutes of silence, or 45 seconds muted, the voice disconnects by itself.

Your key is kept in the macOS Keychain, in the Credential Manager on Windows, or in the system's keyring on Linux. It is never written to a file or a log, and the window that shows the plan cannot read it. The plan stays on your computer unless you save it elsewhere yourself.

## What it costs

You pay OpenRouter directly, at its prices of December 2026:

- the voice, $0.02 for each minute it is connected, so $1.20 an hour;
- the builder, the model that draws, by what it reads and writes.

In trials with recorded speech, steady talking came to about $5 an hour with the default builder. With the others in Settings it is roughly $1.60 to $12.50, the voice included; those are estimates. The app shows what the conversation has cost so far. The demo costs nothing.

## How it works

```
microphone ──── Muse ──── words as they are said ──┐
    ▲            ▲                                 ▼
 speaker         └── what was done ◄── engine ── the builder
                                         │    ◄── JSON Merge Patches
                                         ▼
                         PlanDL checks each one ── good: drawn
                                               └── errors: back to the model
```

Muse writes down what you say while you say it, and speaks. It says only what the engine gives it once a change is made, so it cannot tell you of one that was not. The engine reads the transcript as it comes, a clause at a time, and gives the new words to the builder model. The builder answers with small patches, one for each room or idea, and each is applied the moment it is complete.

Every patch goes through PlanDL's own compiler first. A plan with errors never replaces the one on the screen: the errors, which say what to change, go back to the model. When only a sofa does not fit, the room appears without it and the sofa is tried again.

Short orders such as "undo", "show me in 3D" and, in English, "show me how it looks in autumn" are carried out at once, without asking the model.

| | |
| --- | --- |
| `src/engine` | From words to plan: the transcript, when to act, the builder's loop, the plan and its history, walks. No network, no window |
| `src-tauri` | The app's process, in Rust with [Tauri](https://tauri.app): the key, the network, files |
| `src/voice` | The microphone, playing the voice, the session |
| `src/window` | The window, and moving things by hand |
| `src/demo` | The scripted conversation, and a model that answers from it |

The language, the checker, the drawing and the 3D view are PlanDL's: `@plandl/core`, `@plandl/svg`, `@plandl/3d` and `@plandl/viewer`.

## Develop

```sh
npm run check        # types
npm test             # the engine, with simulated models
npm run test:rust    # the app's process, and the protocols of the models

npm run build:drive  # the app, made to be driven by the checks; then:
npm run check:demo   # the demo in the real window
npm run check:awake  # the app keeps its pace while its window cannot be seen (macOS)
npm run check:window # what lies over the plan: the microphone, the words, a first run without a key
npm run check:hand   # moving things by hand, also while the plan is being changed
npm run check:select # selecting by a click, in 2D, in 3D and on a walk
npm run check:motion # changes in motion: they end as the plan is, whatever comes meanwhile
npm run check:seasons # seasons and hours, outside and on a walk, and back to what there was
npm run check:walk   # walks and a tour: indoors all the way, stopped, gone on with, and taken in hand
npm run check:tours  # a tour of each of the hundred houses, without a window
npm run check:models # choosing the model that draws, with a stand-in for OpenRouter
npm run check:files  # a plan saved before PlanDL 0.15: it opens, and its file stays as it was
npm run check:voice  # recorded speech through the microphone's way to a stand-in for OpenRouter (macOS)
```

None of these needs a key or costs anything. [docs/release.md](docs/release.md) says what a downloadable build and Windows need.

## License

[MIT](LICENSE)
