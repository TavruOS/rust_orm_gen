"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const files = {
  "/": "designer.html",
  "/designer.css": "designer.css",
  "/model.js": "model.js",
  "/designer.js": "designer.js",
};
http
  .createServer((req, res) => {
    const name = files[req.url];
    if (!name) {
      res.writeHead(404).end();
      return;
    }
    let value = fs.readFileSync(path.join(__dirname, "../media", name), "utf8");
    if (name.endsWith(".html"))
      value = value
        .replaceAll("{{csp}}", "'self'")
        .replaceAll("{{nonce}}", "test-nonce")
        .replace(/\{\{(designer\.css|model\.js|designer\.js)\}\}/g, "/$1");
    res.setHeader(
      "Content-Type",
      name.endsWith(".html")
        ? "text/html"
        : name.endsWith(".css")
          ? "text/css"
          : "text/javascript",
    );
    res.end(value);
  })
  .listen(4317, "127.0.0.1");
