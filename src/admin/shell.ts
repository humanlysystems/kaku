// The admin app's one HTML page. Every admin address that is not the API gets this page; the app
// reads the admin address from a meta tag and draws the screen for the rest of the path. There is
// no inline script or style, so the admin's CSP stays 'self' only.

import { ADMIN_HEADERS } from "../http/headers";
import { htmlResponse } from "../http/respond";
import { html } from "../lib/html";

const ASSET_BASE = "/_kaku/admin";

export const adminShell = (adminPath: string): Response =>
  htmlResponse(
    html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="kaku-admin-path" content="${adminPath}">
<title>Admin</title>
<link rel="icon" href="/favicon.ico">
<link rel="stylesheet" href="${ASSET_BASE}/app.css">
<script type="module" src="${ASSET_BASE}/app.js"></script>
</head>
<body>
<div id="app" aria-live="polite"></div>
<noscript>The admin needs JavaScript.</noscript>
</body>
</html>`,
    200,
    ADMIN_HEADERS,
  );
