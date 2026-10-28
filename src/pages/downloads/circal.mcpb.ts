import { readFile } from "node:fs/promises";
import type { APIRoute } from "astro";

// Prerender the bundle as a static asset; the Worker gains no request handler.
export const GET: APIRoute = async () => {
  const bundle = await readFile("mcp/dist/circal.mcpb");
  return new Response(new Uint8Array(bundle), {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": 'attachment; filename="circal.mcpb"',
    },
  });
};
