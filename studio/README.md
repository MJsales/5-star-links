# 5 Star Studio

A desktop app (its own window) that clips videos for TikTok and does most of the work on its own. It runs on the 5 Star Splicer engine (`app/web.js`): the same cookie handling, stall-proof downloads and 9:16 layout. No paid AI is needed.

## Three tabs

**Clipper.** Paste a YouTube link or drop in a video file, then choose a mode:
- *Best moments*: it finds the strongest parts and builds each clip around one.
- *Split into parts*: it cuts the whole video back-to-back into Part 1, Part 2, and so on.

Clips default to **1:30**. They're never shorter than **1:01** (you can change this in Settings), because TikTok's Creator Rewards only pays for videos over a minute. Every cut lands in a pause between sentences, never mid-word. You can also just type what you want, like "find a Kai Cenat stream and clip the 3 best moments", and it searches YouTube, picks a video and clips it.

**Edits.** Enter a show or character ("SpongeBob") and a song. It then:
1. Pulls synced lyrics from lrclib.net.
2. Finds the song on YouTube and picks the catchiest stretch (the chorus plus YouTube's most-replayed part).
3. Finds a matching scene for each lyric line. For example, "walking through the fire" becomes a search for SpongeBob plus fire.
4. Cuts the scenes full-screen to the music with the lyrics on screen.

**Autopilot.** Turn it on, list what to look for, and choose how often it runs. While the app is open, it finds a fresh video each run, clips it, and can post the clips too. It never uses the same video twice.

## How it decides (no AI needed)

- **YouTube's "most replayed" graph**: where viewers actually rewatch.
- **Speech energy and hype words** ("no way", "bro", "crazy", laughter and so on).
- **Natural pauses** for the start and end of each clip.

## Optional: free local AI (Ollama)

Install Ollama from ollama.com and leave it running. Then open Settings and click **Download model** (the default is `qwen2.5:7b`, about 4.7 GB). With Ollama running, the AI picks from the rules' shortlist, writes the on-screen titles and TikTok captions, turns plain-English requests into searches, and picks scenes for edits. Without it, everything still works on the rules alone.

## Run it

**Windows, easiest:** double-click `Start 5 Star Studio.bat`. The first run installs everything, puts a **5 Star Studio** shortcut on your Desktop, and opens the app. After that, just use the Desktop shortcut.

Or from a terminal (needs Node.js 20 or newer):

```
cd studio
npm install
npm start
```

If the yellow bar says ffmpeg or yt-dlp is missing, click **Install them**. This uses winget on Windows and Homebrew on Mac.

## Connect TikTok (for posting)

1. Go to developers.tiktok.com, create an app, and add **Login Kit** (Desktop) and **Content Posting API**.
2. Add the redirect URI `http://localhost:3455/callback/` and the scopes `user.info.basic`, `video.upload` and `video.publish`.
3. Paste the Client key and Client secret into Settings, then click **Connect TikTok**.

By default, clips go to your **TikTok drafts**, and you publish them from your phone. Until TikTok approves the app, "Publish right away" posts are set to only you.

## Build an installer

```
npm run dist:win    # run on Windows
npm run dist:mac    # run on a Mac
```

## Files

| File | Purpose |
|---|---|
| `src/brain.js` | Where to cut, which moments to use, which video to grab, and reading typed commands |
| `src/edits.js` | Song edits: lyrics, song section, scene matching, rendering |
| `src/pipelines.js` | Jobs: clip, find-and-clip, edit, post, Autopilot |
| `src/clipper.js` | yt-dlp/ffmpeg: search, info, transcripts, downloads, 9:16 rendering, captions |
| `src/llm.js` | Optional local AI through Ollama |
| `src/tiktok.js` | TikTok sign-in and posting |
| `test/` | `node test/<name>-test.js` |
