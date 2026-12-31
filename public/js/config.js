/**
 * FileFlow Runtime Frontend Configuration
 *
 * Leave `apiBase` empty ('') when the frontend and backend are served from the
 * same origin (local development or single-server Render deployment).
 *
 * When deploying the frontend separately on Vercel, `scripts/build-vercel.js`
 * injects the `BACKEND_URL` environment variable into `dist/js/config.js`.
 */
(function (root) {
  'use strict';

  var existing = root.FILEFLOW_CONFIG || {};
  root.FILEFLOW_CONFIG = {
    apiBase: typeof existing.apiBase === 'string' ? existing.apiBase : '',
  };
})(typeof window !== 'undefined' ? window : globalThis);
