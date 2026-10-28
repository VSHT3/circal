import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  McpServer,
  type CallToolResult,
  type InputRequiredResult,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { calendar, event } from "./helpers";
import { DEFAULT_SETTINGS } from "@/lib/store";
import { localZone, MIRROR_VERSION, serialiseMirror } from "@/lib/mirror";
import { derive, vaultOf, type Vault } from "@/lib/vault";
import { createDesktopStore } from "../mcp/desktop";
import type { Store } from "../mcp/store";

interface DesktopHarness {
  store: Store;
  call(
    name: string,
    state?: string,
    action?: string,
    code?: string,
  ): Promise<CallToolResult | InputRequiredResult>;
}

const PASSPHRASE = "desktop-only test passphrase";
const EMAIL = "desktop@example.com";
let vault: Vault;
let dir = "";
let env: NodeJS.ProcessEnv;
let payload = "";
let codes = 0;
let verified = 0;
let refreshes = 0;
let patches = 0;

beforeAll(async () => {
  vault = vaultOf(await derive(PASSPHRASE));
  payload = await vault.seal(
    serialiseMirror(
      {
        events: [event({ title: "Private meeting", calendarId: "work" })],
        tasks: [],
        taskLists: [],
        dayNotes: [],
        calendars: [calendar({ id: "work" })],
        settings: DEFAULT_SETTINGS,
        settingsAt: 1,
        graves: [],
      },
      7,
      localZone(),
    ),
  );
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "circal-desktop-"));
  env = {
    CIRCAL_DESKTOP_EMAIL: EMAIL,
    CIRCAL_DESKTOP_PASSPHRASE: PASSPHRASE,
    CIRCAL_DESKTOP_SITE: "https://desktop.test",
    CIRCAL_DESKTOP_DATA: dir,
  };
  codes = verified = refreshes = patches = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://desktop.test/mcp.json") {
        return Response.json({ url: "https://project.supabase.co", key: "sb_publishable_test" });
      }
      if (url.endsWith("/auth/v1/otp")) {
        codes++;
        return Response.json({});
      }
      if (url.includes("/auth/v1/verify") || url.includes("grant_type=refresh_token")) {
        if (url.includes("grant_type")) {
          const body = JSON.parse(String(init?.body)) as { refresh_token: string };
          if (body.refresh_token !== `private-refresh-${refreshes}`)
            return Response.json({ msg: "refresh token already spent" }, { status: 403 });
          refreshes++;
        } else {
          verified++;
          const body = JSON.parse(String(init?.body)) as { token: string };
          if (body.token !== "12345678")
            return Response.json({ msg: "invalid code" }, { status: 403 });
        }
        return Response.json({
          access_token: "private-access-token",
          refresh_token: `private-refresh-${refreshes}`,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: "desktop-user", email: EMAIL },
        });
      }
      if (url.includes("/rest/v1/documents")) {
        if (init?.method === "PATCH") patches++;
        return Response.json([{ rev: 7, version: MIRROR_VERSION, zone: localZone(), payload }]);
      }
      throw new Error(`Unexpected request: ${url}`);
    }),
  );
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

async function desktop(overrides: NodeJS.ProcessEnv = {}): Promise<DesktopHarness> {
  const extension = await createDesktopStore({ ...env, ...overrides });
  const server = new McpServer({ name: "desktop-test", version: "1" });
  const registration = vi.spyOn(server, "registerTool");
  extension.register(server);
  return {
    store: extension.store,
    async call(name: string, state?: string, action = "accept", code = "12345678") {
      const index = registration.mock.calls.findIndex(([registered]) => registered === name);
      const tool = registration.mock.results[index]?.value;
      if (!tool) throw new Error(`Missing tool ${name}`);
      return tool.handler({}, {
        mcpReq: {
          requestState: () => state,
          inputResponses: state ? { code: { action, content: { code } } } : undefined,
          signal: new AbortController().signal,
        },
      } as unknown as ServerContext);
    },
  };
}

async function signIn(extension: DesktopHarness) {
  const first = await extension.call("connect_cloud");
  if (!("requestState" in first) || typeof first.requestState !== "string") {
    throw new Error("Expected OTP elicitation state");
  }
  const result = await extension.call("connect_cloud", first.requestState);
  if ("isError" in result && result.isError) throw new Error(JSON.stringify(result));
  return first.requestState;
}

describe("desktop extension authentication", () => {
  it("does not send email or grant calendar access until explicitly connected", async () => {
    const extension = await desktop();
    await expect(extension.store.load()).rejects.toThrow(/connect_cloud/);
    await expect(
      extension.store.write(() => {
        throw new Error("must not mutate");
      }),
    ).rejects.toThrow(/connect_cloud/);
    expect(codes).toBe(0);
    expect(verified).toBe(0);
    expect(patches).toBe(0);
  });

  it("opens the calendar after OTP and restores only encrypted credentials on restart", async () => {
    const extension = await desktop();
    await signIn(extension);
    expect((await extension.store.load()).contents.events[0].title).toBe("Private meeting");
    const files = await readdir(dir);
    const saved = await Promise.all(files.map((file) => readFile(join(dir, file), "utf8")));
    for (const text of saved) {
      expect(text).not.toContain(PASSPHRASE);
      expect(text).not.toContain("private-access-token");
      expect(text).not.toContain("private-refresh-0");
    }
    const restarted = await desktop();
    expect((await restarted.store.load()).contents.events[0].title).toBe("Private meeting");
    expect(codes).toBe(1);
    expect(verified).toBe(1);
    expect(patches).toBe(0);
  });

  it("persists a rotated refresh token encrypted so restarting does not require another code", async () => {
    const extension = await desktop();
    await signIn(extension);
    const now = Date.now();
    const clock = vi.spyOn(Date, "now");
    clock.mockReturnValue(now + 3600_000);
    expect((await extension.store.load()).contents.events[0].title).toBe("Private meeting");
    expect(refreshes).toBe(1);
    const restarted = await desktop();
    clock.mockReturnValue(now + 7200_000);
    expect((await restarted.store.load()).contents.events[0].title).toBe("Private meeting");
    expect(refreshes).toBe(2);
    expect(codes).toBe(1);
    expect(await readFile(join(dir, "cloud.enc"), "utf8")).not.toContain("private-refresh-2");
  });

  it("does not remember authority when the configured passphrase cannot open the cloud copy", async () => {
    const extension = await desktop({ CIRCAL_DESKTOP_PASSPHRASE: "incorrect passphrase" });
    const first = await extension.call("connect_cloud");
    if (!("requestState" in first) || typeof first.requestState !== "string")
      throw new Error("Expected state");
    const result = await extension.call("connect_cloud", first.requestState);
    expect(result).toMatchObject({ isError: true });
    await expect(extension.store.load()).rejects.toThrow(/connect_cloud/);
    expect(await readdir(dir)).toEqual([]);
    expect(patches).toBe(0);
  });

  it("concurrent sign-in requests share one emailed code and cannot replay a successful form", async () => {
    const extension = await desktop();
    const [first, second] = await Promise.all([
      extension.call("connect_cloud"),
      extension.call("connect_cloud"),
    ]);
    if (!("requestState" in first) || typeof first.requestState !== "string")
      throw new Error("Expected state");
    expect(second).toMatchObject({ requestState: first.requestState });
    expect(codes).toBe(1);
    await Promise.all([
      extension.call("connect_cloud", first.requestState),
      extension.call("connect_cloud", first.requestState),
    ]);
    expect(verified).toBe(1);
    expect((await extension.store.load()).contents.events[0].title).toBe("Private meeting");
    await extension.call("connect_cloud", first.requestState);
    expect(verified).toBe(1);
  });

  it.each([
    { CIRCAL_DESKTOP_EMAIL: "someone-else@example.com" },
    { CIRCAL_DESKTOP_PASSPHRASE: "different secret" },
    { CIRCAL_DESKTOP_SITE: "https://another-deployment.test" },
  ])("does not reuse another configuration's authority: %j", async (changed) => {
    await signIn(await desktop());
    const restarted = await desktop(changed);
    await expect(restarted.store.load()).rejects.toThrow(/connect_cloud/);
    expect(codes).toBe(1);
    expect(verified).toBe(1);
  });

  it("cancelling the OTP cannot authenticate or replay the canceled state", async () => {
    const extension = await desktop();
    const first = await extension.call("connect_cloud");
    if (!("requestState" in first) || typeof first.requestState !== "string")
      throw new Error("Expected state");
    await extension.call("connect_cloud", first.requestState, "cancel");
    await expect(extension.store.load()).rejects.toThrow(/connect_cloud/);
    await extension.call("connect_cloud", first.requestState);
    await expect(extension.store.load()).rejects.toThrow(/connect_cloud/);
    expect(verified).toBe(0);
  });

  it("rejects fabricated sign-in state without verifying a code", async () => {
    const extension = await desktop();
    await extension.call("connect_cloud", "not-issued-by-this-server");
    await expect(extension.store.load()).rejects.toThrow(/connect_cloud/);
    expect(verified).toBe(0);
  });

  it("disconnect removes remembered authority without modifying the cloud calendar", async () => {
    const extension = await desktop();
    await signIn(extension);
    await extension.call("disconnect_cloud");
    await expect(extension.store.load()).rejects.toThrow(/connect_cloud/);
    await expect((await desktop()).store.load()).rejects.toThrow(/connect_cloud/);
    expect(patches).toBe(0);
  });
});
