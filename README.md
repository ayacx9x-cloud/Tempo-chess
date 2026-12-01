# Tempo Chess

A single-page chess site (bots, puzzles, analysis, 4-player, online rooms) with a tiny Node server.

- `public/index.html` is the whole site in one file.
- `server.js` serves that page and runs the live lobby for online rooms. It has no dependencies.

## Run it on your computer

    node server.js

Then open http://localhost:3000. Open it in two tabs to try an online room.

## Put it online with GitHub and Render

1. Create a new repository on GitHub (for example `tempo-chess`) and upload every file in this folder, keeping `index.html` inside the `public` folder.
2. On render.com choose **New > Web Service** and connect that repository.
3. Use these settings (Render reads most of them from `render.yaml`):
   - Runtime: **Node**
   - Build command: `echo no build needed`
   - Start command: `node server.js`
   - Instance type: **Free**
4. Press **Create Web Service**. After a minute Render gives you an address like `https://tempo-chess.onrender.com`. Anyone who opens it can play, and Online rooms work between everyone on that address.

## Good to know

- Keep it at **one instance**. The lobby lives in the server's memory, so two instances would not see each other's players.
- On Render's free plan the server sleeps when nobody has used it for a while; the first visit after that takes up to a minute to load.
- Ratings, settings and game history are saved in each player's own browser, not on the server.
- A restart or redeploy clears the lobby and ends online games in progress.
