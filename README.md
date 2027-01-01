<div align="center">
  <img src="resources/icon.png" alt="Lux Logo" width="128" />
  <h1><strong>Lux Website</strong></h1>

  <p>
    <em>
      The website and server behind the <b>Lux Launcher</b> and the <b>Lux Client</b> mod.<br />
      <a href="https://lux.pluginhub.de">lux.pluginhub.de</a>
    </em>
  </p>
</div>

---

## What is what?

- **Lux Launcher** is the Minecraft launcher for Windows and Linux ([Lux-Client](https://github.com/Lux-Client/Lux-Client)).
- **Lux Client** is the Fabric mod for Minecraft ([jars](https://github.com/Lux-Client/Lux-Mod-Releases/releases)).
- **This repository** is the website, the admin panel and the API that both of them talk to.

---

## What the site does

**For players**
- Downloads for the launcher and the mod, docs and changelog
- Lux accounts with email and password, Google, passkeys and two-factor sign-in
- Cape marketplace with 3D preview (`/capes`), redeem codes (`/redeem`) and the streak leaderboard (`/leaderboard`)
- Preview of modpack codes (`/code`)
- Themes and extensions for the launcher (`/extensions`)

**For creators and developers**
- Creator dashboard with creator code, milestones and OBS overlays (`/creator`)
- Upload and manage your own extensions and themes (`/developer`)

**For the team**
- Admin panel (`/admin`): news, moderation, accounts, shop, daily rewards, creators, Host World, Lux Cloud, virus check and audit log

**In the background, for the launcher and the mod**
- Lux Cloud (instances synced between PCs) and modpack codes with a virus check
- Friends, chat and online status
- Cosmetics, shop, daily rewards and the Host World relay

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
| Lux Client page with the jar download | `client/src/pages/LuxClientMod.jsx` |
| Lux Launcher page | `client/src/pages/LuxLauncher.jsx` |
| Colours, light and dark theme | `client/src/index.css` (variables at the top) |
| Screenshots on the site | `resources/screenshots/` (each as `.webp` and a small `-800.webp`) |
| Shop prices (defaults, admins can change them live) | `server/lux/luxShop.js` |
| Daily shop, limited items and bundles | `server/lux/luxStore.js` |
| Daily rewards | `server/lux/luxDaily.js` |
| Creator codes and OBS overlays | `server/lux/luxCreators.js`, page `client/src/pages/Creator.jsx` |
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

You need [Node.js](https://nodejs.org/) 20 or newer.

```bash
git clone https://github.com/Lux-Client/Lux-Website.git
cd Lux-Website
npm install
cd client && npm install && cd ..
npm run dev:full
```

Then open [http://localhost:5173](http://localhost:5173). The local server needs no database and no API keys: it uses sample
data and has its own sign-in at [localhost:3001/auth/dev-login](http://localhost:3001/auth/dev-login?role=admin&returnTo=/).
It does not include the API for the mod (`/api/lux`); use the tests below for that.

| Command | What it does |
| --- | --- |
| `npm run dev:full` | Local server and website with live reload |
| `npm run dev` | Only the local server (port 3001) |
| `npm run client:build` | Build the website into `client/dist` |
| `npm start` | The real server, needs PostgreSQL and a filled `.env` |
| `npm run test:cloud` | The automatic tests for the whole server |
| `npm run test:lux` | Only the tests for the mod's API |
| `npm run test:auth` | Only the tests for accounts and sign-in |

For the real server, copy `.env.example` to `.env`. Every setting is explained in that file.

---

## Deployment

The site runs from the `Dockerfile` (Node.js 20). Every push to `main` is deployed. Port `3001` serves the
website, port `25565` the Host World relay.

### Persistent storage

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

## Lux Client mod

Everything the mod needs is under `/api/lux`:

| Feature | Code | Good to know |
| --- | --- | --- |
| Capes, name styles, cosmetics, emotes | `server/routes/luxCosmetics.js` | Players only see what the wearer really owns |
| Shop and Lux Credits | `server/lux/luxShop.js`, `luxStore.js` | Credits cannot be bought with money. Daily deals change at 00:00 UTC |
| Daily rewards and streaks | `server/lux/luxDaily.js` | A new day starts at midnight German time |
| Creator codes, partners, OBS overlays | `server/lux/luxCreators.js` | A code stays active for 14 days |
| Redeem codes | `server/lux/luxRedeem.js` | Created in the admin panel |
| Friends and chat | `server/lux/luxFriends.js`, `luxServers.js` | Shared by mod and launcher, up to 200 friends |
| Host World | `server/lux/luxHost.js` | Relay for shared singleplayer worlds |
| Jar downloads on `/client` | `server/lux/luxModDownloads.js` | Reads the releases of Lux-Mod-Releases |

- **Capes are checked first.** Nobody else sees an uploaded picture until an admin approves it under
  **Admin → Moderation**.
- **Changes arrive live.** Prices, cosmetics and approvals reach running games within seconds.
- **3D previews** come from the mod's own code. After adding or changing cosmetics in the mod, run this in the mod's
  repository and commit the result here:

  ```bash
  sh "Lux Client/tools/export-cosmetics.sh" <path to Lux-Website>/client/public/lux-cosmetics
  ```

---

## Built with

Express, PostgreSQL, Socket.IO and Passport on the server, React, Vite, Tailwind CSS and three.js in the browser.

---

## Contributors

- Fernsehheft
- Mobilestars
- ItzzMateo
- Tamino112
- Foxof7207
- blaxk

---

## Support

Questions, bugs or ideas? [Open an issue](https://github.com/Lux-Client/Lux-Client/issues/new/choose) or
[start a discussion](https://github.com/Lux-Client/Lux-Client/discussions).

## License

[PolyForm Shield License 1.0.0](LICENSE.md)
