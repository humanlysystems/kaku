// Kaku Worker entry point.
//
// This first build only proves the Worker deploys and answers: a public page at "/" and the
// admin's address at "/ctrl". Publishing, sign-in and storage come in later builds.

const ADMIN_PATH = "/ctrl";

// Same header set the design gives the public site; the admin adds no-store and noindex.
const PUBLIC_SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data:; style-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

const ADMIN_EXTRA_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
};

// Kaku's ensō mark, served from ./public. The black stroke suits light browser tabs and the white
// stroke dark ones; favicon.ico covers browsers that ignore the media queries.
const FAVICON_LINKS = `<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-light-32.png" media="(prefers-color-scheme: light)">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-dark-32.png" media="(prefers-color-scheme: dark)">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">`;

function htmlPage(title: string, heading: string, body: string): string {
  // No inline styles or scripts: the CSP above forbids them, and the real themes follow the same rule.
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
${FAVICON_LINKS}
</head>
<body>
<h1>${heading}</h1>
<p>${body}</p>
</body>
</html>
`;
}

function htmlResponse(html: string, status: number, extraHeaders: Record<string, string> = {}): Response {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      ...PUBLIC_SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function isAdminPath(pathname: string): boolean {
  return pathname === ADMIN_PATH || pathname.startsWith(`${ADMIN_PATH}/`);
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }

    if (url.pathname === "/") {
      return htmlResponse(htmlPage("Kaku", "Hello, world", "This site runs on Kaku."), 200);
    }

    if (isAdminPath(url.pathname)) {
      return htmlResponse(
        htmlPage("Kaku admin", "Kaku admin", "Sign-in is not built yet."),
        200,
        ADMIN_EXTRA_HEADERS,
      );
    }

    return htmlResponse(htmlPage("Not found", "Not found", "There is no page at this address."), 404, {
      "Cache-Control": "no-cache",
    });
  },
} satisfies ExportedHandler<Env>;
