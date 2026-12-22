import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import { config } from "./config.js";
import { migrate, query } from "./db.js";
import { AppError } from "./errors.js";
import { handleMcp } from "./mcp.js";
import { apiRouter } from "./api.js";
import { loadCatalog } from "./services/catalog.js";

export async function createApp() {
  await migrate();
  const count = await query("select count(*)::int as n from restaurants");
  if (!count[0].n) {
    const { seed } = await import("./seed.js");
    console.log("seeding catalogue", await seed());
  }
  await loadCatalog();

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "200kb" }));

  // CORS for MCP Inspector and browser based MCP clients.
  app.use("/mcp", (req, res, next) => {
    res.set({
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id",
      "Access-Control-Expose-Headers": "Mcp-Session-Id",
      "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
    });
    if (req.method === "OPTIONS") return void res.sendStatus(204);
    next();
  });

  app.get("/health", (_req, res) => void res.json({ ok: true, service: "twiggy-genie" }));
  app.post("/mcp", (req, res) => void handleMcp(req, res));
  app.all("/mcp", (_req, res) => void res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Use POST (stateless Streamable HTTP)." }, id: null }));
  app.use("/api", apiRouter);

  const webDist = process.env.WEB_DIST ?? "web/dist";
  if (existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get(/^(?!\/(api|mcp)\b).*/, (_req, res) => void res.sendFile("index.html", { root: webDist }));
  }

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof AppError) return void res.status(error.status).json(error.toBody());
    if ((error as any)?.type === "entity.parse.failed") return void res.status(400).json({ error: { code: "BAD_JSON", message: "request body is not valid JSON" } });
    console.error(error);
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Something went wrong on our side." } });
  });
  return app;
}

if (process.argv[1]?.endsWith("server.ts")) {
  createApp()
    .then((app) => app.listen(config.port, () => console.log(`Twiggy listening on :${config.port}  (MCP at /mcp)`)))
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}
