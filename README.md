# SkyPlanDL

Talk, and a floor plan is built as you speak. SkyPlanDL is a desktop app: you describe a home, and its plan grows on the screen while you are still talking. Change it, look at it in 3D and walk through it, all by voice. You say it "Sky Plandel".

![A house is described and appears room by room, then is seen in 3D and walked through](docs/demo.webp)

*The app's built-in demo: scripted words and answers, run by the same engine as a real conversation.*

- **The plan grows while you talk.** "A living room, five by four, with a big window…" is drawn before you have finished the sentence.
- **Change anything.** "Make the kitchen bigger." "Move the sofa to the other wall." "Undo."
- **Walk through it.** "Show me in 3D." "Walk me through the house." "Go to the kitchen." The plan can change during the walk, and you stay where you are.
- **Interrupt it.** The app listens while it speaks and stops when you do. Esc stops whatever it is doing.
- **Your files.** Plans are open [PlanDL](https://plandl.org) files (`.plandl.json`), opened and saved wherever you like.

It is an early version, for macOS on Apple silicon. Windows comes later.

## Run it

There is no download yet: build it from source with [Node.js](https://nodejs.org) 22.18 or newer.

```sh
git clone https://github.com/plandl/skyplandl
cd skyplandl
npm install
npm run demo      # the demo: no key, no microphone, no network
npm start         # the app
npm run package   # an app to double-click, in release/
```

To talk, you need an [OpenRouter](https://openrouter.ai) API key. The app asks for it the first time you press the microphone. Give the key a spending limit on openrouter.ai, and keep at least $1 of credit: OpenRouter holds $0.50 while a voice session is open.

macOS asks once whether SkyPlanDL may use the microphone. Started with `npm start`, it is the terminal that macOS asks about. A new build of the app is a new app to macOS, so it may ask again for the microphone and for the key in the Keychain.

Let the voice finish, or pause a moment after it stops: words said over it can lose their beginning, because the echo canceller takes them out with the voice.

You can also type instead of talking, in the box beside the microphone.

## What is sent, and where

Everything goes to [OpenRouter](https://openrouter.ai/privacy), which passes it to the provider of the model, and nowhere else. SkyPlanDL has no server, no account and no analytics.

| What | When | To |
| --- | --- | --- |
| The microphone's sound | While the button is red and says Listening | Meta's Muse Realtime Voice 1.0, the voice |
| The words said and typed, the plan, and what is on screen | After each phrase | OpenAI GPT-6.1 Terra, the builder |
| Short facts about what was done, for the voice to say | When you stop speaking | Muse |

Muted, no sound is sent. After two and a half minutes of silence, or 45 seconds muted, the voice disconnects by itself.

Your key is kept in the macOS Keychain. It is never written to a file or a log, and the window that shows the plan cannot read it. The plan stays on your computer unless you save it elsewhere yourself.

## What it costs

You pay OpenRouter directly, at its prices of December 2026:

- the voice, $0.02 for each minute it is connected, so $1.20 an hour;
- the builder, roughly a cent for each sentence.

In trials with recorded speech, steady talking came to about $5 an hour. The app shows what the conversation has cost so far. The demo costs nothing.

## How it works

```
microphone ──── Muse ──── words as they are said ──┐
    ▲            ▲                                 ▼
 speaker         └── what was done ◄── engine ── GPT-6.1 Terra
                                         │    ◄── JSON Merge Patches
                                         ▼
                         PlanDL checks each one ── good: drawn
                                               └── errors: back to the model
```

Muse writes down what you say while you say it, and speaks. It says only what the engine gives it once a change is made, so it cannot tell you of one that was not. The engine reads the transcript as it comes, a clause at a time, and gives the new words to the builder model. The builder answers with small patches, one for each room or idea, and each is applied the moment it is complete.

Every patch goes through PlanDL's own compiler first. A plan with errors never replaces the one on the screen: the errors, which say what to change, go back to the model. When only a sofa does not fit, the room appears without it and the sofa is tried again.

Short orders such as "undo" and "show me in 3D" are carried out at once, without asking the model.

| | |
| --- | --- |
| `src/engine` | From words to plan: the transcript, when to act, the builder's loop, the plan and its history, walks. No network, no window |
| `src/main` | Electron's main process: the key, the network, files |
| `src/voice` | The microphone, playing the voice, the session |
| `src/renderer` | The window |
| `src/demo` | The scripted conversation, and a model that answers from it |

The language, the checker, the drawing and the 3D view are PlanDL's: `@plandl/core`, `@plandl/svg`, `@plandl/3d` and `@plandl/viewer`.

## Develop

```sh
npm run check        # types
npm test             # the engine and the protocols, with simulated models
npm run build        # then:
npm run check:app    # the demo in the real window
npm run check:voice  # recorded speech through the microphone's way to a stand-in for OpenRouter (macOS)
```

None of these needs a key or costs anything. [docs/release.md](docs/release.md) says what a downloadable build and Windows need.

## License

[MIT](LICENSE)
