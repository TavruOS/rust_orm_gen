const { defineConfig } = require("@playwright/test");
module.exports = defineConfig({
  testDir: "./test/ui",
  use: {
    baseURL: "http://127.0.0.1:4317",
    viewport: { width: 1500, height: 950 },
  },
  webServer: {
    command: "node test/server.js",
    url: "http://127.0.0.1:4317",
    reuseExistingServer: !process.env.CI,
  },
  reporter: "list",
});
