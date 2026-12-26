# DevLog client

Use Node.js 24. Run `npm ci`, then `npm run dev` on port 5173. Vite forwards API and socket requests to the local server on 5000. For the full setup see the [project README](../../README.md).

Build with `npm run build` and run `npm run lint` before committing. Production Express serves the generated dist directory and handles deep links. The frontend uses same-origin URLs. Do not add secrets to Vite settings or browser storage.
