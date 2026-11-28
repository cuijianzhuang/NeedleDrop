# NeedleDrop — An Online Retro Vinyl Record Player

A web-based music player that simulates the experience of listening to
vinyl records — and a *generic* one: the site name, media storage,
analytics and library are all configuration, so anyone can point it at
their own collection. No artist, author or domain is hardcoded.

> Forked from [Vinyl-Vue](https://github.com/ventuss/vinyl-vue) by
> [ventuss](https://ventuss.xyz); the generic-edition design lives in
> [DESIGN.md](./DESIGN.md).

## Configure your site

Everything deployment-specific lives in **`public/site.json`** and is read
at runtime — change it and refresh, no rebuild needed:

```json
{
  "title": "NeedleDrop",
  "mediaBaseUrl": "/records",
  "baseUrl": "",
  "statsApiUrl": "",
  "umamiSrc": "",
  "umamiWebsiteId": ""
}
```

- `mediaBaseUrl` — where your audio/covers live (an R2 public URL, a CDN,
  or a site-relative path like `/records` for the bundled demo library).
  The `${R2_PUBLIC_URL}` placeholder in the library JSON is replaced with
  it at runtime.
- `statsApiUrl` / `umami*` — optional; the footer stats and analytics are
  only rendered when configured.
- The `VITE_*` variables in `.env.example` still work as build-time
  fallbacks when the corresponding `site.json` field is left empty.

## Features

*   **Retro Aesthetics**: A skeuomorphic interface that brings back the nostalgic feel of a classic vinyl record player.
*   **Authentic Sound & Motion**: Features a gentle vinyl crackle sound on play/pause, a rotating record, and a tonearm that realistically tracks with the music's progress.
*   **Intuitive Controls**: Playback can be toggled by clicking the control button or the tonearm itself. When paused, the tonearm gracefully moves aside.
*   **Dot-Matrix Display**: Track information is displayed using a font reminiscent of vintage CD players.
*   **Album Browsing**: Click the album art to view the entire collection. The tracklist is intentionally hidden to better simulate a true vinyl experience.

Anyway, enjoy the music!

## Deploy to Cloudflare Pages (one-click)

NeedleDrop is a static Vite site and deploys to Cloudflare Pages with zero
server configuration. Pick any one of the three paths:

**A. Cloudflare dashboard (no secrets, recommended)**

1. Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git,
   select this repository.
2. Build settings: build command `npm run build`, output directory `dist`.
3. Save and Deploy. Every later push to `main` redeploys automatically.
   Set the `VITE_*` variables from `.env.example` under
   Settings → Environment variables if you use R2 / stats.

**B. One command from your machine**

```bash
npm install
npm run deploy   # builds, then `wrangler pages deploy` (asks you to log in once)
```

**C. GitHub Actions (push to `main` = deploy)**

`.github/workflows/deploy.yml` is ready. Add two repository secrets
(Settings → Secrets and variables → Actions), the same pair used by your
other Cloudflare projects:

- `CLOUDFLARE_API_TOKEN` (needs the Cloudflare Pages: Edit permission)
- `CLOUDFLARE_ACCOUNT_ID`

Notes: `wrangler.toml` names the Pages project `needledrop` (created on first
deploy). `public/_redirects` provides the SPA fallback so deep links like
`/album/3` work, and `public/_headers` sets security/cache headers. Custom
domains are attached in the Pages project under Custom domains.

## How to Use

Follow these steps to get the project running on your local machine.

**1. Prerequisites**
*   [Node.js](https://nodejs.org/) (v18 or higher recommended)
*   [pnpm](https://pnpm.io/) (or npm/yarn)

**2. Clone the Repository**
```bash
git clone https://github.com/cuijianzhuang/NeedleDrop.git
cd NeedleDrop
```

**3. Install Dependencies**
```bash
pnpm install
```

**4. Set Up Environment Variables**
Copy the example environment file and fill in your own credentials and URLs.
```bash
cp .env.example .env
```
You will need to update the `.env` file with your own keys for Cloudflare R2 (or another S3-compatible storage) and your application's URLs.

**5. Set up Your Music Library & Storage**

*   **a) Upload Your Files**: Upload your audio files (`.m4a`, `.mp3`, etc.) and cover images to your object storage bucket. The `scripts/upload-to-r2.js` script is provided as a utility to help you. Configure your R2 credentials in `.env` and run `node scripts/upload-to-r2.js` to use it.

*   **b) Update the Library JSON**: Edit `public/records/records-library.json` to reflect your album and track structure. The `coverSrc` and `src` paths should use the `${R2_PUBLIC_URL}` placeholder, which is replaced at runtime by `mediaBaseUrl` from `public/site.json` (see "Configure your site" above).

*   **c) Configure CORS**: To allow your web application to fetch resources from your bucket, you must configure Cross-Origin Resource Sharing (CORS).
    1.  In the `scripts/` directory, copy `cors-config.example.json` to `cors-config.json`.
    2.  Open your new `scripts/cors-config.json` and replace `"https://*.your-domain.com"` with your application's actual domain.
    3.  Apply these CORS rules to your R2 bucket via the `wrangler` CLI or by pasting the JSON into your Cloudflare dashboard.

**6. Run the Development Server**
```bash
pnpm run dev
```
The application should now be running on `http://localhost:5173`.

## Tech Stack

*   **Framework:** Vue 3 (using `<script setup>`)
*   **Language:** TypeScript
*   **Build Tool:** Vite
*   **State Management:** Pinia
*   **Routing:** Vue Router
*   **Styling:** Tailwind CSS
*   **Audio Playback:** HTML5 `<audio>` element
*   **File Storage:** Cloudflare R2 (or any other object storage)

## Project Structure
```
.
├── public/             # Static assets (like records.json, favicon, etc.)
├── src/                # Source code
│   ├── assets/         # Assets processed by Vite (images, fonts, etc.)
│   ├── layouts/        # Layout components (optional)
│   ├── router/         # Vue Router configuration (index.ts)
│   ├── services/       # Business logic, API calls (e.g., musicService.ts)
│   ├── store/          # Pinia state stores (libraryStore.ts, playerStore.ts)
│   ├── styles/         # Global styles or Tailwind base styles (style.css)
│   ├── types/          # TypeScript type definitions
│   ├── views/          # Page-level components (AlbumBrowse.vue, AlbumPlayer.vue)
│   ├── App.vue         # Root Vue component
│   └── main.ts         # Application entry point
├── index.html          # Main HTML file
├── package.json        # Project dependencies and scripts
├── tailwind.config.js  # Tailwind CSS configuration
├── tsconfig.json       # TypeScript configuration
└── vite.config.ts      # Vite configuration
```

## Acknowledgements

*   This project retains a small legacy from **[codrops/RecordPlayer](https://github.com/codrops/RecordPlayer)**: the gentle vinyl scratch sound you hear on play/pause.
*   Design inspiration from the [**Record Deck Illustration**](https://www.figma.com/community/file/1205465845271811637) by Joseph on the Figma Community.
*   This project was brought to life with significant help from AI tools like **Cursor**, **Claude**, and **Gemini**, which contributed to about 90% of the code. Thank you, AI.


