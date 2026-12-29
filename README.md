# Dropcut

An open-source video editor for vlogs that runs in the browser, on phones and computers. Drop in videos, cut them, save an MP4. Footage is never uploaded.

## What it does

- Joins dropped videos and photos in name order
- Trim, split, reorder, duplicate, speed (0.25× to 4×, pitch kept), volume, rotate, zoom, looks, fades
- Two cuts from the same footage: Long (16:9) and Short (9:16), plus 1:1 and 4:5
- Remove pauses, and make a 15, 30 or 60 second short from the liveliest moments by sound
- Text, `.srt` caption import, and music that gets quieter when someone talks
- Undo, redo, and autosave on the device
- MP4 export at 720p, 1080p or 4K, at 24, 30 or 60 frames per second

## Browser support

Export needs WebCodecs with sound: Chrome, Edge or Samsung Internet, Safari 26 or newer (including iPhone), or Firefox 130 or newer on a computer. Firefox for Android can't export. Which camera formats open, such as HEVC, depends on the device.

## Run it

There is no build step. Serve the folder with any web server:

    python3 -m http.server 8000

Then open http://localhost:8000. To use it on a phone, put the folder on any HTTPS host, such as GitHub Pages, and choose Add to Home Screen.

## Code

- `app.js`: project state, timeline, preview, panels
- `engine.js`: reading files, drawing frames, sound, export
- `vendor/`: libraries, unmodified except for file names

## Licenses

Dropcut is MIT (see `LICENSE`). It includes [Mediabunny](https://github.com/Vanilagy/mediabunny) 1.66.8 and `@mediabunny/aac-encoder` 1.66.8 under MPL-2.0 (`vendor/MEDIABUNNY-LICENSE.txt`). The AAC encoder contains a build of FFmpeg under LGPL 2.1 or later (`vendor/aac-licenses/`).
