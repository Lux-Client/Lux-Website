<div align="center">
  <img src="resources/icon.png" alt="Lux Client Logo" width="128" />
  <h1><strong>Lux Client Website • lux.pluginhub.de</strong></h1>

  <p>
    <em>
      <b>This</b> is the official web platform for <b>Lux Client</b>, offering features for users, extension developers, and admin moderators.<br />
      Discover, submit, review, and manage extensions, as well as stay up to date with the latest news and analytics from the Lux Client community!
    </em>
  </p>
</div>

---

## What is Lux Client?

Lux Client is a cutting-edge Minecraft launcher and platform. Its Website is the central location for:

- Browsing and downloading community and official extensions/plugins.
- Checking the latest news and events.
- Administering and reviewing extension submissions.
- Viewing live analytics and stats for the launcher and its ecosystem.

---

## Main Features

- **Plugin & Extension Gallery:** Discover and download a wide range of game extensions, resourcepacks, and shaders compatible with Lux Client.
- **Extension Submission & Approval:** Submit your own extensions or mods, and have them reviewed by Lux moderators.
- **Admin Panel:** Secure dashboard for moderators to review, approve/reject, and manage all submitted content.
- **News Center:** Stay updated with announcements and news directly from the Lux team.
- **Live Analytics:** See stats on downloads and usage across the Lux Client ecosystem (when enabled).
- **Modern UI:** Built with React and Tailwind CSS for a fluid user and moderator experience.
- **Secure Authentication:** Google-based OAuth for users and admins.

---

## Where is what?

| I want to change... | Look here |
| --- | --- |
| Text or look of a page | `client/src/pages/` (one file per page) |
| **Imprint (Impressum)** | `client/src/pages/Imprint.jsx` |
| Privacy policy (Datenschutz) | `client/src/pages/Privacy.jsx` |
| Start page | `client/src/pages/LandingPage.jsx`, its sections are in `client/src/components/` |
| Menu at the top / footer | `client/src/components/Navbar.jsx` / `Footer.jsx` |
| Docs texts | `client/src/content/docs.js` |
| Which address opens which page | `client/src/App.jsx` |
| Admin panel | `client/src/components/admin/views/` (one file per tab) |
| Shop prices | `server/lux/luxShop.js` |
| E-mail texts | `server/services/email.js` |
| Logo and launcher screenshots | `resources/` |

```
server.js            starts the server (site, extensions, news, admin API)
client/              the website itself (React)
server/
  routes/            API addresses for accounts, Lux Client mod and cloud
  lux/               Lux Client mod: shop, friends, daily rewards, creators, Host World
  cloud/             Lux Cloud (saved instances)
  codes/             modpack codes and their virus scan
  services/          e-mail, Google login, error monitoring, Discord alerts
  database/          database connection and tables
  middleware/        login checks and upload rules
  storage/, jobs/    file storage and nightly clean-up jobs
  auth/              passwords and encryption
public/              install scripts for the launcher (install.sh, install.ps1)
resources/           logo, screenshots
dev/                 local test server with sample data (npm run dev)
tests/               automatic tests
```

Uploads from users are **not** in this repo. They live on the server in `DATA_DIR/uploads`.

---

## Getting Started as a Developer

### Prerequisites

- [Node.js](https://nodejs.org/) (LTS recommended)
- [npm](https://www.npmjs.com/)

### Setup

1. **Clone the repository:**

   ```bash
   git clone https://github.com/Lux-Client/Lux-Website.git
   cd Lux-Website
   ```

2. **Install dependencies:**

   ```bash
   npm install
   ```

3. **Set up your environment variables:**

   - Copy `.env.example` to `.env` and add your secrets (Google OAuth keys, PostgreSQL config, etc).
   - For fast local development or testing (no database required, analytics/statistics in-memory only):

     ```bash
     npm run dev
     ```

     - Local dev server runs on [http://localhost:3001](http://localhost:3001).
   - For full production functionality (Google auth, database, etc):

     ```bash
     npm start
     ```

---

## Deployment: persistent storage

Uploaded avatars, extension files, `analytics.json`, `news.json` and the Lux Cloud
blobs are stored on disk under `DATA_DIR` (default `/app/data`). Containers get a
fresh filesystem on every deploy, so that path **needs a persistent volume mounted
on it**. Setting the `DATA_DIR` variable alone does not do this — it only names a
directory; without a volume it is a folder inside the container image and each
redeploy starts empty, which looks exactly like "the server deleted all profile
pictures".

- **Coolify** — open the application, go to **Storages → Add**, and set
  *Destination Path* to the same value as `DATA_DIR` (e.g. `/app/data`), then
  redeploy. Note that `docker-compose.yml` is only used if the application's build
  pack is *Docker Compose*; with the *Dockerfile* build pack its volume definition
  is ignored and the mount has to be added here.
- **docker compose** — already covered by the `lux_data` volume in
  `docker-compose.yml`.

The server reports the result on every boot:

```
[Storage] DATA_DIR   = /app/data
[Storage] Persistence OK - volume first seen 2025-09-03T07:51:02.691Z, this is boot #7
[Storage] 42 file(s) currently in UPLOAD_DIR
```

If instead the log says `no marker from an earlier boot was found in DATA_DIR`
after **every** deployment, the volume is not mounted and data is still being lost.

---

## Lux Client mod: capes, name styles, cosmetics & Lux Credits

The Lux Client Fabric mod (repo `fernsehheft/SpawnSound`, folder `Lux Client`) talks to
`/api/lux` on this site, so Lux players see each other's capes, name styles and the Lux icon
on every server.

- **Page `/capes`** – cape marketplace: upload a PNG (signed in with the normal Lux account),
  browse, and "Wear this cape". Wearing needs the Minecraft account linked: in the game, module
  **Lux Account → "Link website account"** opens `/capes?link=CODE`, which links it to the
  signed-in account.
- **Cape page `/capes/:id`** – click a cape in the marketplace: who made it (with their other
  capes), how often it was worn, how many wear it right now, and a **3D preview** of the cape on
  your own Minecraft skin (type any Minecraft name; linked accounts are filled in). Skins come
  through `GET /api/lux/skin/:name` (Mojang profile → skin PNG, `X-Skin-Model: slim|classic`,
  cached for an hour). The viewer (`client/src/components/lux/MinecraftViewer.jsx`, three.js) is
  built exactly like Minecraft's player model.
- **In-game previews in the admin panel** – under **Admin → Community → Lux Shop**, click an item
  (eye icon) to see it as in game: cosmetics and emotes in 3D on Steve, name styles and the second
  line with the same colour/animation formulas as the mod. The 3D models are **exported from the
  mod's own code** into `client/public/lux-cosmetics/` (`index.json` + one gzipped file per
  cosmetic/emote). After adding or changing cosmetics in the mod, run in the SpawnSound repo:
  `sh "Lux Client/tools/export-cosmetics.sh" <path to lux-website>/client/public/lux-cosmetics`
  (needs Java 21+ and a Gradle build of the mod once, for the joml/gson jars).
  HD cosmetics (branch `hd-cosmetics` of the mod): the export also writes the code-painted texture
  atlas (`atlas<n>.png`) and the runtime-painted shield pictures (`d/<n>.png`); textured faces and
  camera-facing sprites are rebuilt by `MinecraftViewer.jsx`.
- **Moderation** – every picture (marketplace uploads *and* the own picture a player picks in
  the mod) is invisible to everybody else until an admin approves it under
  **Admin → Moderation → Capes**. Rejecting (or removing a published cape) takes it off every
  player at once; the uploader gets a notification with the reason, and the action is in the
  audit log. A rejected picture cannot simply be uploaded again.
- **Mod sign-in** works like a Minecraft server: `POST /api/lux/auth/start` → the mod calls
  Mojang `joinServer` → `POST /api/lux/auth/finish` checks Mojang `hasJoined` and returns a
  30-day token. Nobody can change another player's cosmetics.
- **Cosmetics & emotes** – the mod also shares its cosmetics (hats, glasses, backpacks, wings,
  tails, auras …, `cosmetics` in `PUT /api/lux/me/profile`, returned by `/api/lux/players`) and
  emotes (`POST /api/lux/me/emote`). Cosmetics are built into the mod, so they need no review.
- **Fast sync** – `POST /api/lux/live {uuids}` is polled about every 1.5 s by the mod. It answers
  with a revision number per player (bumped whenever cape, name style or cosmetics change) and the
  running emotes, so the mod only re-fetches the profiles that actually changed. Live state is kept
  in memory only. (Older mods poll `GET /api/lux/emotes?uuids=…` instead; it still works.)
- **Partner emotes** – high five, fist bump, handshake, hug and partner dance: one player starts
  the emote and waits; players nearby see "X wants a high five – press G to join". Joining sends
  the same emote with `partner` set, then both play the action together. Joining someone is free,
  even without owning the emote.
- **Cosmetic slots** – a player wears one item per slot: head, bandana, ears, face, neck, shoulder
  pet, head pet, companion (an animal that walks next to the player), back, wings, tail, aura, ring
  and shield (replaces the shield in the hand). The server only accepts these slot names
  (`COSMETIC_SLOTS` in `server/routes/luxCosmetics.js`); the mod draws everything itself.
- **Lux Credits (shop)** – cosmetics, emotes and name style features (colors, animations, bold,
  the custom second line under the name and its own colors/animations) cost Lux Credits; a few
  items are free. Default prices live in `server/lux/luxShop.js` (names for the admin panel in the generated
  `server/lux/luxShopNames.js`); admins change prices under **Admin → Community → Lux Shop** (table
  `lux_prices`). `/live` carries a price version, so every mod reloads the shop within seconds. The mod reads `GET /api/lux/shop` (balance, prices, owned items) and buys with
  `POST /api/lux/shop/buy {item}`. The server only shares what a player owns: unowned items are
  stripped from the profile on save. **Credits cannot be bought** – they are only handed out
  (giveaways) by admins.
- **Gifting** – `POST /api/lux/shop/gift {item, name}`: the sender pays the price, the recipient
  (looked up by Minecraft name, must have used Lux Client and not own the item yet) gets it with
  source `gift`. Gifts are stored in `lux_gifts`; unseen ones come with the recipient's own profile
  (`gifts`), the mod shows a pop-up and confirms them with `POST /api/lux/me/gifts/seen {ids}`.
  The sender's credit history notes who got the gift.
- **Admin → Community → Lux Credits** – give credits quickly (Minecraft name + amount), or look a
  player up by Minecraft name: balance, add/remove credits, credit history, unlocked items
  (grant/revoke), and reset the second line or take off all cosmetics. Every action is in the
  audit log. API: `/api/lux/admin/players…`, `/api/lux/admin/credits/give`. Every admin change
  raises the player's revision, so their game picks it up right away.
- **Capes from the website** – "Wear this cape" stores the cape with a timestamp and raises the
  player's revision: the mod switches to "From the marketplace" by itself and everybody sees the
  new cape within seconds. Approving or rejecting a picture also refreshes everybody wearing it.
- Code: `server/routes/luxCosmetics.js`, tables in `server/database/db_init_lux.js`, test `npm run test:lux`.

- **Friends & chat** (`server/lux/luxFriends.js`, like Discord without voice) – requests by Minecraft name
  (`POST /api/lux/friends/request {name}`, `accept` / `decline` / `cancel` / `remove` / `block` /
  `unblock` / `mute` with `{uuid}`), `GET /api/lux/friends` (friends with online status and
  activity, requests, blocked players). The mod sends a heartbeat `POST /api/lux/friends/poll
  {kind: menu|single|server, version, server, address, since}` every few seconds; the answer brings
  new messages. Friends only see the public server name, never the address. Chats:
  `GET/POST /api/lux/friends/messages/:uuid` (max 500 characters, formatting codes removed),
  invites `POST /api/lux/friends/invite/:uuid` – valid only while the sender is still on that
  server. Blocking ends the friendship and stops requests and messages.
- **Admin → Community → Lux Credits → Friends & chat** – ban a player from the whole social
  feature (`POST/DELETE /api/lux/admin/players/:uuid/social-ban`, list: `GET /api/lux/admin/social-bans`).
  Banned players look offline to their friends. Tests: `node tests/luxFriends.test.js`.

---

## Platform Usage

- **Plugin Gallery:** Visit the homepage to browse or search for plugins, extensions, resourcepacks, or shaders.
- **Extension Submissions:** To submit a new extension or  theme, use the submission page (login required).
- **Admin Dashboard:** Accessible at `/admin` (Google login and admin permissions required) – manage submissions, approve, reject, or update extensions. Not for users like you - Moderator / ADmin Only
- **News:** Find the latest announcements on the News page.
- **Live Analytics:** (DEV mode) for admins, live usage and download stats can be viewed.

---

## Tech Stack

- **Express.js** – Backend server and API
- **React** – User/admin UI (extensions, approval flows, news)
- **Tailwind CSS** – Modern styles
- **Socket.IO** – Real-time analytics/live updates
- **Passport** – Google OAuth login and secure authentication
- **PostgreSQL** – Data storage (extensions, users, news) in production

---

## Development

- No database or API keys are required for development: `npm run dev` starts an in-memory server safe for local UI/feature testing.
- All UI (user and admin) lives in `client/src/`.
- For full-stack testing (OAuth, PostgreSQL, etc), configure `.env` and use `npm start`.

---

## Contributors

- Fernsehheft
- Mobilestars
- ItzzMateo
- Tamino112
- Foxof7207
- blaxk

---

## Screenshots

Screenshots coming soon! Want to contribute screenshots or UX feedback? Open an issue or a pull request.

---

## Support

For questions, bug reports, or feature requests, [create an issue](https://github.com/Lux-Client/LuxClient-News-Admin/issues).  
For discussion, join the main Lux Client community at [Lux Client GitHub Discussions](https://github.com/Lux-Client/LuxClient/discussions).

---

