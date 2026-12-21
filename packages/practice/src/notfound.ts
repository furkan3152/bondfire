/**
 * The answer to a path the service does not serve: a short page in words
 * with a link home for a browser, and a JSON code for the API and for
 * clients that do not ask for HTML. Unit-tested in test/notfound.test.ts.
 */

const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="theme-color" content="#0b1026" />
    <link rel="icon" href="/icon.svg" type="image/svg+xml" />
    <title>Not here · Bondfire</title>
    <style>
      body { margin: 0; min-height: 100vh; display: grid; place-items: center;
        background: #0b1026; color: #f4e9d8; font: 18px/1.5 system-ui, sans-serif; }
      main { padding: 24px; text-align: center; }
      a { color: #ffb347; }
    </style>
  </head>
  <body>
    <main>
      <h1>Nothing here</h1>
      <p>This page does not exist.</p>
      <p><a href="/">Back to Bondfire</a></p>
    </main>
  </body>
</html>
`;

export interface NotFoundPage {
  type: string;
  body: string;
}

/** The 404 body for `method url`, given the request's Accept header. */
export function notFoundPage(
  method: string,
  url: string,
  accept: string | undefined,
): NotFoundPage {
  const wantsHtml = (accept ?? "").includes("text/html");
  if ((method === "GET" || method === "HEAD") && wantsHtml && !url.startsWith("/api/")) {
    return { type: "text/html; charset=utf-8", body: PAGE };
  }
  return { type: "application/json; charset=utf-8", body: JSON.stringify({ error: "not_found" }) };
}
