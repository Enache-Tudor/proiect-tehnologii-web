import fs from 'node:fs';
import path from 'node:path';
import express from 'express';

// Serves the built SPA from the API (same origin => no CORS). Everything that is not /api/*
// and not a real file falls back to index.html so client-side routes survive a refresh.
export function mountSpa(app, staticDir, logger) {
  const root = path.resolve(staticDir);
  const indexFile = path.join(root, 'index.html');
  if (!fs.existsSync(indexFile)) {
    logger.warn('STATIC_DIR has no index.html, SPA serving disabled', { staticDir: root });
    return false;
  }

  app.use(
    express.static(root, {
      index: false,
      setHeaders(res, file) {
        // Vite fingerprints files under /assets: cache forever. index.html must always revalidate.
        res.setHeader(
          'Cache-Control',
          file.includes(`${path.sep}assets${path.sep}`)
            ? 'public, max-age=31536000, immutable'
            : 'no-cache',
        );
      },
    }),
  );
  app.get(/^\/(?!api(?:\/|$)).*/, (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexFile);
  });
  return true;
}
