import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import {
  inputRequired,
  type CallToolResult,
  type InputRequiredResult,
  type McpServer,
  type ServerContext,
} from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import { base64UrlToBytes } from "@/lib/base64";
import { derive, vaultOf, type Vault } from "@/lib/vault";

import {
  cloudStore,
  completeCloudLogin,
  readCloudCredentials,
  requestCode,
  resolveProject,
  verifyCode,
  type CloudCredentials,
  type Project,
} from "./cloud";
import { fileStore, RefusalError } from "./file";
import type { Mutator, Store } from "./store";

const CONNECT =
  "Check your email and cloud passphrase in the circal extension settings, then explicitly request connect_cloud. " +
  "Enter only the emailed sign-in code in its form. Never send your passphrase in chat.";
const SIGNED_OUT = `The circal extension is not connected to a cloud copy. ${CONNECT}`;
const CHALLENGE_MS = 15 * 60 * 1000;
const codeResponse = z.object({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.object({ code: z.string().trim().min(1) }).optional(),
});

export interface DesktopConnection {
  store: Store;
  register(server: McpServer): void;
}

interface Challenge {
  state: string;
  project: Project;
  expiresAt: number;
  generation: number;
}

function text(message: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text: message }], ...(isError ? { isError: true } : {}) };
}

/** Desktop owns configuration and secret storage; calendar operations still use the same Store. */
export async function createDesktopStore(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<DesktopConnection> {
  const env = { ...environment };
  const file = env.CIRCAL_DESKTOP_FILE?.trim();
  if (file) {
    if (!isAbsolute(file))
      throw new Error("Choose an absolute mirror file path in the circal extension settings.");
    return { store: fileStore({ path: file, env }), register() {} };
  }

  const email = (env.CIRCAL_DESKTOP_EMAIL ?? "").trim().toLowerCase();
  const passphrase = env.CIRCAL_DESKTOP_PASSPHRASE ?? "";
  const site = (env.CIRCAL_DESKTOP_SITE?.trim() || "https://circal.day").replace(/\/+$/, "");
  const data = env.CIRCAL_DESKTOP_DATA?.trim() || "";
  const path = join(data, "cloud.enc");
  // The authenticated body binds the saved authority to every identity-affecting setting.
  const binding = JSON.stringify([
    email,
    site,
    env.PUBLIC_SUPABASE_URL ?? "",
    env.PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "",
    env.CIRCAL_CALENDAR ?? "",
  ]);
  const secret = `circal Desktop session v1\0${passphrase}`;

  let active: Store | null = null;
  let generation = 0;
  let restoration: Promise<void> | undefined;
  let pending: Challenge | undefined;
  let starting: Promise<Challenge> | undefined;
  let completing: { state: string; run: Promise<CallToolResult> } | undefined;
  let diskQueue: Promise<void> = Promise.resolve();
  let sessionVault: Promise<Vault> | undefined;

  function configured(): void {
    if (!email || !passphrase)
      throw new RefusalError(
        `The circal extension needs an email and cloud passphrase. ${CONNECT}`,
      );
    if (!isAbsolute(data))
      throw new RefusalError(
        "The circal extension needs an absolute user data directory in CIRCAL_DESKTOP_DATA. " +
          "Check the extension installation and settings, then request connect_cloud.",
      );
  }

  async function project(): Promise<Project> {
    try {
      return await resolveProject(["--site", site], env);
    } catch {
      throw new RefusalError(
        `Could not discover the cloud project at ${site}. Check the site in the circal extension settings, then request connect_cloud.`,
      );
    }
  }

  function persist(credentials: CloudCredentials, epoch: number): Promise<void> {
    const run = diskQueue.then(async () => {
      if (epoch !== generation) return;
      const vault = await (sessionVault ??= derive(secret).then(vaultOf));
      const payload = await vault.seal(JSON.stringify({ version: 1, binding, credentials }));
      if (epoch !== generation) return;
      await mkdir(data, { recursive: true, mode: 0o700 });
      const temporary = join(data, `.cloud-${randomBytes(16).toString("hex")}.tmp`);
      try {
        await writeFile(temporary, payload + "\n", { encoding: "utf8", mode: 0o600, flag: "wx" });
        await chmod(temporary, 0o600);
        if (epoch === generation) await rename(temporary, path);
      } finally {
        await rm(temporary, { force: true });
      }
    });
    diskQueue = run.catch(() => {});
    return run;
  }

  function activate(credentials: CloudCredentials, epoch: number): void {
    if (epoch !== generation) return;
    active = cloudStore({
      credentials,
      path,
      env,
      persist: (next) => persist(next, epoch),
      loginHint: `Request disconnect_cloud, then connect_cloud. ${CONNECT}`,
    });
  }

  async function restore(): Promise<void> {
    configured();
    const epoch = generation;
    let credentials: CloudCredentials | null;
    try {
      const payload = (await readFile(path, "utf8")).trim();
      const vault = vaultOf(await derive(secret, payload));
      const value: unknown = JSON.parse(await vault.open(payload));
      if (typeof value !== "object" || value === null) return;
      const record = value as Record<string, unknown>;
      if (record.version !== 1 || record.binding !== binding) return;
      credentials = readCloudCredentials(record.credentials);
      if (!credentials || credentials.email.toLowerCase() !== email) return;
      if (
        base64UrlToBytes(credentials.salt)?.length !== 16 ||
        base64UrlToBytes(credentials.aesKey)?.length !== 32 ||
        !Number.isFinite(credentials.expiresAt)
      )
        return;
      sessionVault = Promise.resolve(vault);
    } catch {
      // A changed secret or damaged record grants no authority and never overwrites the record.
      return;
    }
    const current = await project();
    if (current.url !== credentials.url || current.key !== credentials.key) return;
    activate(credentials, epoch);
  }

  function restoreOnce(): Promise<void> {
    if (!restoration) {
      const run = restore();
      restoration = run;
      void run.catch(() => {
        if (restoration === run) restoration = undefined;
      });
    }
    return restoration;
  }

  async function connected(): Promise<Store> {
    await restoreOnce();
    if (!active) throw new RefusalError(SIGNED_OUT);
    return active;
  }

  const store: Store = {
    get transport() {
      return active?.transport ?? "cloud (Desktop extension, not connected)";
    },
    async load() {
      return (await connected()).load();
    },
    async write<T>(mutate: Mutator<T>): Promise<T> {
      return (await connected()).write(mutate);
    },
  };

  function form(challenge: Challenge): InputRequiredResult {
    return inputRequired({
      requestState: challenge.state,
      inputRequests: {
        code: inputRequired.elicit({
          mode: "form",
          message: `Enter the sign-in code emailed to ${email}. Do not enter your cloud passphrase.`,
          requestedSchema: {
            type: "object",
            properties: { code: { type: "string", title: "Email sign-in code", minLength: 1 } },
            required: ["code"],
          },
        }),
      },
    });
  }

  async function connect(ctx: ServerContext): Promise<CallToolResult | InputRequiredResult> {
    configured();
    const state = ctx.mcpReq.requestState();
    const responses = ctx.mcpReq.inputResponses;
    if (state !== undefined || responses !== undefined) {
      if (typeof state !== "string")
        return text(`The sign-in request is invalid. ${CONNECT}`, true);
      const answer = responses?.code;
      const parsed = codeResponse.safeParse(answer);
      // Cancellation wins over a duplicate in-flight submission and consumes the capability.
      if (pending?.state === state && (!parsed.success || parsed.data.action !== "accept")) {
        pending = undefined;
        generation++;
        const forgotten = diskQueue.then(() => rm(path, { force: true }));
        diskQueue = forgotten.catch(() => {});
        await forgotten;
        return text("Cloud sign-in canceled. No calendar data was changed.");
      }
      if (completing?.state === state) return completing.run;
      const challenge = pending;
      if (
        !challenge ||
        challenge.state !== state ||
        challenge.expiresAt <= Date.now() ||
        !parsed.success ||
        parsed.data.action !== "accept" ||
        !parsed.data.content ||
        ctx.mcpReq.signal.aborted
      ) {
        if (challenge?.state === state) pending = undefined;
        return text(`This sign-in request expired, was canceled, or is invalid. ${CONNECT}`, true);
      }
      const code = parsed.data.content.code;
      const run = (async (): Promise<CallToolResult> => {
        const session = await verifyCode(challenge.project.url, challenge.project.key, email, code);
        if (session.email && session.email.toLowerCase() !== email)
          throw new RefusalError(`The sign-in answer belongs to another email address. ${CONNECT}`);
        const credentials = await completeCloudLogin(
          challenge.project,
          email,
          session,
          async () => passphrase,
        );
        if (challenge.generation !== generation || ctx.mcpReq.signal.aborted)
          return text("Cloud sign-in canceled. No calendar data was changed.");
        await persist(credentials, challenge.generation);
        if (challenge.generation !== generation || ctx.mcpReq.signal.aborted) {
          if (challenge.generation === generation) {
            generation++;
            const forgotten = diskQueue.then(() => rm(path, { force: true }));
            diskQueue = forgotten.catch(() => {});
            await forgotten;
          }
          return text("Cloud sign-in canceled. No calendar data was changed.");
        }
        activate(credentials, challenge.generation);
        restoration = Promise.resolve();
        return text(`Connected to the cloud copy as ${email}. No calendar data was changed.`);
      })();
      completing = { state, run };
      try {
        return await run;
      } finally {
        if (pending === challenge) pending = undefined;
        if (completing?.run === run) completing = undefined;
      }
    }

    await restoreOnce();
    if (active) return text(`Already connected to the cloud copy as ${email}. No code was sent.`);
    if (ctx.mcpReq.signal.aborted) return text("Cloud sign-in canceled. No code was sent.");
    if (pending && pending.expiresAt > Date.now()) return form(pending);
    if (!starting) {
      const epoch = generation;
      starting = (async () => {
        const current = await project();
        if (epoch !== generation || ctx.mcpReq.signal.aborted)
          throw new RefusalError("Cloud sign-in canceled. No code was sent.");
        await requestCode(current.url, current.key, email);
        const challenge = {
          state: randomBytes(32).toString("base64url"),
          project: current,
          expiresAt: Date.now() + CHALLENGE_MS,
          generation: epoch,
        };
        if (epoch !== generation || ctx.mcpReq.signal.aborted)
          throw new RefusalError("Cloud sign-in canceled. No calendar data was changed.");
        pending = challenge;
        return challenge;
      })();
    }
    const run = starting;
    try {
      return form(await run);
    } finally {
      if (starting === run) starting = undefined;
    }
  }

  return {
    store,
    register(server) {
      server.registerTool(
        "connect_cloud",
        {
          description:
            "Sign this Desktop extension into the encrypted circal cloud copy. Only call when the user explicitly asks to connect. Sends one email code and requests it in a form, never a passphrase. Configure email and passphrase in extension settings first. Does not change calendar data.",
          inputSchema: z.object({}),
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: true,
          },
        },
        async (_args, ctx) => {
          try {
            return await connect(ctx);
          } catch (error) {
            return text(
              `${error instanceof Error ? error.message : "Cloud sign-in failed."} ${CONNECT}`,
              true,
            );
          }
        },
      );
      server.registerTool(
        "disconnect_cloud",
        {
          description:
            "Disconnect this Desktop extension and forget its encrypted local sign-in session. Does not delete the cloud copy or change calendar data.",
          inputSchema: z.object({}),
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
        },
        async () => {
          if (!isAbsolute(data))
            return text(
              "The extension's user data directory is missing or not absolute. Check the extension installation and settings; no files were removed.",
              true,
            );
          generation++;
          active = null;
          pending = undefined;
          starting = undefined;
          completing = undefined;
          restoration = Promise.resolve();
          const run = diskQueue.then(() => rm(path, { force: true }));
          diskQueue = run.catch(() => {});
          try {
            await run;
            return text(
              "Disconnected this extension and forgot its local session. The cloud copy was not deleted.",
            );
          } catch {
            return text(
              "Disconnected, but the encrypted local session could not be removed. Check the extension's user data directory before reconnecting.",
              true,
            );
          }
        },
      );
    },
  };
}
