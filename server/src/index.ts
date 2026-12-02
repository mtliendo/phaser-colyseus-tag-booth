import "dotenv/config";
import { Server } from "colyseus";
import { authMode } from "./auth/verifyToken.js";
import { TagRoom } from "./rooms/TagRoom.js";
import { fgaStatus, initFga } from "./fga/fgaClient.js";

const port = Number(process.env.PORT ?? 2567);

/**
 * Colyseus 0.18 owns the HTTP + WebSocket server. Matchmake routes are bound
 * only after `listen()`. Custom routes go in the `express` hook.
 */
const gameServer = new Server({
  express(app) {
    app.get(
      "/health",
      (
        _req: unknown,
        res: {
          setHeader: (name: string, value: string) => void;
          status: (code: number) => { json: (body: unknown) => void };
        },
      ) => {
        res.setHeader("Cache-Control", "no-store");
        res.status(200).json({
          ok: true,
          service: "phaser-colyseus-tag-booth",
          phase: "spike",
          authMode: authMode(),
          fga: (({ mode, modelId, ready, error }) => ({ mode, modelId, ready, error }))(fgaStatus()),
        });
      },
    );
  },
});

gameServer.define("tag", TagRoom);
void initFga();

await gameServer.listen(port);
console.log(`Tag server listening on http://0.0.0.0:${port}`);
