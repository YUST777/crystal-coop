# Crystal Co-op — Fireboy & Watergirl Online Multiplayer

Play the **exact official Friv game** (`https://www.friv.com/z/games/fireboyandwatergirlcrystal/game.html`) together online with a friend — zero remake, zero physics desync.

## How it works

1. **Host (you)** runs the **Linux `.AppImage`** (`Crystal-Coop-1.0.0-x86_64.AppImage`).
   - Loads the live Friv game directly inside the app window.
   - Streams the game tab's live 60 FPS video + audio over peer-to-peer **WebRTC**.
   - Receives your friend's keyboard controls over a low-latency WebRTC DataChannel and injects them natively into the game alongside your own keyboard.
2. **Cloudflare (`cloudflare/`)** hosts the lightweight **Join Room** web player (Workers Static Assets) + **WebRTC Signaling Room** (Durable Object WebSocket).
3. **Friend (Guest)** opens the invite link in any normal web browser (no download needed!) — or runs the `.AppImage` in *Join Friend* mode.

---

## Quick Start (Already Live!)

- **Web Player (Join in any browser — no download needed):** https://crystal-coop.yousefmsmsallah.workers.dev
- **Linux `.AppImage` Download:** https://github.com/YUST777/crystal-coop/releases/download/v1.0.0/Crystal-Coop-1.0.0-x86_64.AppImage

The `.AppImage` is pre-configured to connect to `https://crystal-coop.yousefmsmsallah.workers.dev` out of the box!

---

## Step 1: Launch the `.AppImage`

Make it executable (first time only) and run it:

```bash
chmod +x Crystal-Coop-1.0.0-x86_64.AppImage
./Crystal-Coop-1.0.0-x86_64.AppImage
```

1. Pick your character (**You: Fireboy (Arrows)** or **You: Watergirl (WASD)**).
2. Click **Start Co-op Room** → click **Copy Invite Link** → send it to your friend!
3. Your friend opens the link in any browser (or in the `.AppImage` under **Join Friend**) and plays immediately.

---

## Controls

- **Host**: Play directly on the game using your chosen character's keys (**Arrow keys** for Fireboy, **WASD** for Watergirl).
- **Friend**: With **Auto-Remap: ON** (default), your friend can press **either WASD or Arrow keys** on their keyboard and it automatically controls their assigned character. Touch controls also appear automatically on phones/tablets.
