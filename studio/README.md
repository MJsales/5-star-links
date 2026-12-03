# 5 Star Studio

A desktop app (its own window, not a browser tab) with an AI assistant you chat with. Give it a YouTube link or a video file and tell it what you want. It finds the best moments in the transcript, renders vertical 9:16 TikTok clips with the title and word-by-word captions, and posts them to your TikTok.

It runs on the same engine as the 5 Star Splicer (`app/web.js`): the same cookie handling, stall-proof downloads, H.264-first formats and blurred 9:16 layout.

## Run it

You need Node.js 20 or newer.

```
cd studio
npm install
npm start
```

On first launch, open **Settings** (the gear icon):

1. **Claude API key.** Create one at console.anthropic.com under API keys and paste it in. It's stored encrypted on this computer.
2. **Install tools.** If ffmpeg or yt-dlp shows ✗, click **Install tools**. This uses winget on Windows and Homebrew on Mac.
3. **TikTok** (optional, only needed for posting). See the next section.

## Connect TikTok

1. Go to developers.tiktok.com, create an app, and add **Login Kit** and **Content Posting API**.
2. Under Login Kit, choose **Desktop** and add this redirect URI: `http://localhost:3455/callback/`
3. Turn on these scopes: `user.info.basic`, `video.upload` and `video.publish`.
4. Paste the app's **Client key** and **Client secret** into Settings, then click **Connect TikTok**. A browser tab opens so you can approve access.

**Posting modes**
- **Send to TikTok drafts** (the default). The clip lands in your TikTok inbox, and you publish it from your phone. This works as soon as the app is set up.
- **Publish right away.** Until TikTok audits and approves your app, TikTok forces these posts to "only me". Once the app is approved, they go public.

**Ask me before each post** is on by default. With it on, the app shows you each clip and its caption before anything goes out.

## Things to say to it

- "Clip the 3 best moments from https://youtube.com/watch?v=…"
- "Find the 5 funniest parts, 30 seconds each, and send them to my drafts"
- "Make clips about the money advice only"
- "Post my unposted clips"
- "Redo the second clip but start 5 seconds earlier"

You can also drag a video file onto the window. For local files, captions only work if a matching `.srt` or `.vtt` file sits next to the video with the same name. Without one, the app makes evenly spaced clips.

## Build an installer

```
npm run dist:win    # Windows .exe installer (run on Windows)
npm run dist:mac    # Mac .dmg (run on a Mac)
```

## Files

| File | Purpose |
|---|---|
| `main.js` | Window and the wiring between the UI and the engine |
| `src/agent.js` | The assistant: the Claude API plus its tools (get_video, find_best_moments, make_clips, list_clips, post_clip) |
| `src/clipper.js` | yt-dlp/ffmpeg: info, transcripts, downloads, 9:16 rendering, captions |
| `src/tiktok.js` | TikTok sign-in (PKCE) and chunked upload/posting |
| `src/settings.js` | Settings and the clip library (keys encrypted with the OS keychain) |
| `renderer/` | The UI |
| `test/` | `node test/clip-test.js`, `agent-test.js`, `tiktok-test.js` |
