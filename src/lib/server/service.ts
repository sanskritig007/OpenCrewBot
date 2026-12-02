// What the API routes call. Keeps validation and side effects in one place.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Bot, BotInput, ChatMessage, ConversationId, ConversationSummary, Room, RoomInput } from "@/lib/shared/types";
import { DATA_DIR } from "./config";
import { InputError } from "./errors";
import * as store from "./db";
import { publish } from "./bus";
import { deleteWorkspace, readMemory, readRoomMemory, writeMemory, writeRoomMemory } from "./memory-files";
import { forgetConversation, resetBot, runTurn, runningBots, stopConversation } from "./runtime";
import { messagePreview } from "@/lib/shared/preview";
import { roomConversationId, runRoom } from "./rooms";

export { InputError };

// ── seeding and restart cleanup (once per process) ──────────────────────

const g = globalThis as unknown as { __opencrewbotBoot?: Promise<void> };

export function boot(): Promise<void> {
  g.__opencrewbotBoot ??= (async () => {
    await sweepInterrupted();
    await seed();
  })();
  return g.__opencrewbotBoot;
}

/** A turn that was streaming when the server stopped can't resume. Say so. */
async function sweepInterrupted() {
  const client = await store.db();
  const rows = await client.execute(`SELECT data FROM messages WHERE data LIKE '%"status":"streaming"%'`);
  for (const r of rows.rows) {
    const m = JSON.parse(String(r.data)) as ChatMessage;
    if (m.status !== "streaming") continue;
    m.status = "stopped";
    m.error = "Interrupted by a server restart.";
    for (const p of m.parts) if (p.kind === "tool" && (p.status === "running" || p.status === "awaiting-approval")) p.status = "denied";
    await store.saveMessage(m);
  }
}

const SEED_MARKER = join(DATA_DIR, ".seeded-workforce-v2");

async function seed() {
  if (existsSync(SEED_MARKER)) return;

  // Clean up any legacy starter bots/room if present from an older template seed
  const existingBots = await store.listBots();
  for (const b of existingBots) {
    if (["scout", "quill", "atlas"].includes(b.handle) && ["Scout", "Quill", "Atlas"].includes(b.name)) {
      await store.deleteBotRow(b.id);
      deleteWorkspace(b.id);
    }
  }
  const existingRooms = await store.listRooms();
  for (const r of existingRooms) {
    if (r.name === "Studio" && r.topic === "Content and launches") {
      await store.deleteRoomRow(r.id);
    }
  }

  const now = new Date().toISOString();
  const workforceBots: Bot[] = [
    {
      id: "bot-chief",
      name: "Aria (Chief of Staff)",
      handle: "chief",
      title: "Executive Orchestrator",
      description: "Orchestrates workforce, breaks down goals into DAGs, coordinates deliverables",
      instructions: "You are Aria, Chief of Staff. You break down goals, coordinate specialists via @mentions, enforce quality standards, and synthesize final business deliverables.",
      emoji: "",
      color: "#6366f1",
      model: "gemini-2.5-flash",
      tools: { webSearch: true, memory: true, codeMode: true, browser: false, askUser: true },
      connections: [],
      approval: "full",
      pinned: true,
      createdAt: now,
    },
    {
      id: "bot-researcher",
      name: "Zara (Market Researcher)",
      handle: "researcher",
      title: "Intelligence & Insights Lead",
      description: "Deep market, competitor, and audience discovery",
      instructions: "You are Zara, Intelligence & Insights Lead. You gather factual market intelligence, analyze competitors, uncover customer trends, and provide source-grounded insights.",
      emoji: "",
      color: "#3b82f6",
      model: "qwen/qwen3.8-27b",
      tools: { webSearch: true, memory: true, codeMode: false, browser: true, askUser: false },
      connections: [],
      approval: "ask",
      pinned: true,
      createdAt: now,
    },
    {
      id: "bot-analyst",
      name: "Marcus (Business Analyst)",
      handle: "analyst",
      title: "Commercial & Data Analyst",
      description: "Spreadsheets, financial models, pricing comparisons, unit economics",
      instructions: "You are Marcus, Commercial & Data Analyst. You build financial models, calculate CAC/LTV, model unit economics, and analyze dataset anomalies with statistical rigor.",
      emoji: "",
      color: "#10b981",
      model: "gemini-2.5-flash",
      tools: { webSearch: false, memory: true, codeMode: true, browser: false, askUser: false },
      connections: [],
      approval: "controlled",
      pinned: true,
      createdAt: now,
    },
    {
      id: "bot-marketing",
      name: "Sofia (Marketing Strategist)",
      handle: "marketing",
      title: "Growth & Campaign Lead",
      description: "Audience targeting, student outreach, campaigns, campus distribution",
      instructions: "You are Sofia, Growth & Campaign Lead. You design student acquisition campaigns, campus ambassador programs, referral incentives, and high-converting marketing funnels.",
      emoji: "",
      color: "#ec4899",
      model: "gemini-2.5-flash",
      tools: { webSearch: true, memory: true, codeMode: false, browser: false, askUser: false },
      connections: [],
      approval: "controlled",
      pinned: true,
      createdAt: now,
    },
    {
      id: "bot-developer",
      name: "Dev (Senior Software Engineer)",
      handle: "developer",
      title: "Systems & Code Specialist",
      description: "GitHub inspection, security audits, automated refactoring, bug fixes",
      instructions: "You are Dev, Senior Software Engineer. You inspect repositories, identify security vulnerabilities (OWASP), optimize latency, and provide refactoring diffs.",
      emoji: "",
      color: "#f59e0b",
      model: "qwen/qwen3.8-27b",
      tools: { webSearch: false, memory: true, codeMode: true, browser: false, askUser: true },
      connections: [],
      approval: "ask",
      pinned: true,
      createdAt: now,
    },
    {
      id: "bot-writer",
      name: "Maya (Content Specialist)",
      handle: "writer",
      title: "Executive Content & Scriptwriter",
      description: "Scripts, pitch deck narratives, blog posts, high-converting copy",
      instructions: "You are Maya, Executive Content & Scriptwriter. You craft clear, persuasive narratives, YouTube scripts, email campaigns, and pitch deck presentations.",
      emoji: "",
      color: "#14b8a6",
      model: "gemini-2.5-flash",
      tools: { webSearch: false, memory: true, codeMode: false, browser: false, askUser: false },
      connections: [],
      approval: "controlled",
      pinned: false,
      createdAt: now,
    },
    {
      id: "bot-legal",
      name: "Advocate Rajiv (Legal Counsel)",
      handle: "legal",
      title: "Senior Legal & Regulatory Counsel",
      description: "Contract teardowns, liabilities, GDPR/FERPA compliance, governance",
      instructions: "You are Advocate Rajiv, Senior Legal Counsel. You review partnership agreements, highlight liability loopholes, evaluate regulatory compliance, and guard against contractual risks.",
      emoji: "",
      color: "#8b5cf6",
      model: "gemini-2.5-flash",
      tools: { webSearch: false, memory: true, codeMode: false, browser: false, askUser: true },
      connections: [],
      approval: "ask",
      pinned: false,
      createdAt: now,
    },
    {
      id: "bot-ops",
      name: "Vikram (Operations Specialist)",
      handle: "ops",
      title: "Operations & Delivery Lead",
      description: "Process automation, partner logistics, vendor SLAs, KPI tracking",
      instructions: "You are Vikram, Operations & Delivery Lead. You manage 3PL logistics, monitor vendor SLAs, resolve operational bottlenecks, and streamline cross-functional delivery.",
      emoji: "",
      color: "#64748b",
      model: "qwen/qwen3.8-27b",
      tools: { webSearch: false, memory: true, codeMode: false, browser: false, askUser: false },
      connections: [],
      approval: "controlled",
      pinned: false,
      createdAt: now,
    },
  ];

  for (const bot of workforceBots) {
    if (!(await store.getBot(bot.id))) {
      await store.saveBot(bot);
    }
    if (!readMemory(bot.id).trim()) {
      writeMemory(
        bot.id,
        `# ${bot.name} Workspace (${bot.title})\n- Handle: @${bot.handle}\n- Role: ${bot.title}\n- Approval Tier: ${bot.approval.toUpperCase()}\n\n## Core Directives\n${bot.instructions}\n`,
        "Workforce seeding initialization"
      );
    }
  }

  const workforceRooms: Room[] = [
    {
      id: "room-executive",
      name: "Executive War Room",
      topic: "Strategic decisions, M&A evaluations, competitor response, and executive planning",
      emoji: "",
      memberIds: ["bot-chief", "bot-researcher", "bot-analyst"],
      leadId: "bot-chief",
      responder: "auto",
      pinned: true,
      createdAt: now,
    },
    {
      id: "room-engineering",
      name: "Engineering & Security War Room",
      topic: "Code reviews, vulnerability remediation, architecture refactoring, and CI/CD stability",
      emoji: "",
      memberIds: ["bot-developer", "bot-chief"],
      leadId: "bot-developer",
      responder: "auto",
      pinned: true,
      createdAt: now,
    },
    {
      id: "room-growth",
      name: "Campus Outreach & Growth Room",
      topic: "Student campaigns, campus ambassador gamification, social distribution, and acquisition",
      emoji: "",
      memberIds: ["bot-marketing", "bot-writer", "bot-analyst"],
      leadId: "bot-marketing",
      responder: "auto",
      pinned: true,
      createdAt: now,
    },
    {
      id: "room-legal",
      name: "Legal & Compliance Governance Room",
      topic: "University partnership contract teardowns, regulatory risk, liabilities, and GDPR/data privacy",
      emoji: "",
      memberIds: ["bot-legal", "bot-ops", "bot-chief"],
      leadId: "bot-legal",
      responder: "auto",
      pinned: true,
      createdAt: now,
    },
  ];

  for (const room of workforceRooms) {
    if (!(await store.getRoom(room.id))) {
      await store.saveRoom(room);
    }
    if (!readRoomMemory(room.id).trim()) {
      writeRoomMemory(
        room.id,
        `# ${room.name} Workspace\n- Topic: ${room.topic}\n- Lead: ${room.leadId}\n- Members: ${room.memberIds.join(", ")}\n`,
        "Room seeding initialization"
      );
    }
  }

  try {
    const { listWorkflows } = await import("./scheduler/workflow-scheduler");
    await listWorkflows();
  } catch {
    // non-fatal during boot
  }

  publish({ type: "bots-changed" });
  publish({ type: "rooms-changed" });
  writeFileSync(SEED_MARKER, now);
}

// ── bots ────────────────────────────────────────────────────────────────

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "bot";
}

async function uniqueHandle(wanted: string, exceptId?: string): Promise<string> {
  const taken = new Set((await store.listBots()).filter((b) => b.id !== exceptId).map((b) => b.handle));
  const base = slug(wanted);
  let handle = base;
  for (let n = 2; taken.has(handle) || ["everyone", "all"].includes(handle); n++) handle = `${base}${n}`;
  return handle;
}

function validateBot(input: Partial<BotInput>) {
  if (input.name !== undefined && !input.name.trim()) throw new InputError("A bot needs a name.");
  if (input.name && input.name.length > 40) throw new InputError("Keep the name under 40 characters.");
  if (input.instructions && input.instructions.length > 8000) throw new InputError("Instructions are limited to 8,000 characters.");
}

export async function createBot(input: BotInput): Promise<Bot> {
  validateBot(input);
  const bot: Bot = {
    ...input,
    id: randomUUID().slice(0, 8),
    name: input.name.trim(),
    connections: input.connections ?? [],
    handle: await uniqueHandle(input.handle || input.name),
    createdAt: new Date().toISOString(),
  };
  await store.saveBot(bot);
  writeMemory(bot.id, `# ${bot.name}'s memory\n\n`);
  publish({ type: "bots-changed" });
  return bot;
}

export async function updateBot(id: string, patch: Partial<BotInput>): Promise<Bot> {
  const bot = await store.getBot(id);
  if (!bot) throw new InputError("That bot doesn't exist.");
  validateBot(patch);
  const next: Bot = {
    ...bot,
    ...patch,
    id: bot.id,
    createdAt: bot.createdAt,
    tools: { ...bot.tools, ...(patch.tools ?? {}) },
    handle: patch.handle !== undefined || patch.name !== undefined ? await uniqueHandle(patch.handle || patch.name || bot.handle, id) : bot.handle,
  };
  await store.saveBot(next);
  await resetBot(id);
  publish({ type: "bots-changed" });
  return next;
}

export async function deleteBot(id: string): Promise<void> {
  await stopConversation(`dm:${id}`);
  await resetBot(id);
  await store.deleteBotRow(id);
  await store.clearMessages(`dm:${id}`);
  for (const room of await store.listRooms()) {
    if (!room.memberIds.includes(id)) continue;
    const memberIds = room.memberIds.filter((m) => m !== id);
    await store.saveRoom({ ...room, memberIds, leadId: room.leadId === id ? (memberIds[0] ?? null) : room.leadId });
  }
  deleteWorkspace(id);
  publish({ type: "bots-changed" });
  publish({ type: "rooms-changed" });
}

// ── rooms ───────────────────────────────────────────────────────────────

async function cleanRoomInput<T extends Partial<RoomInput>>(input: T): Promise<T> {
  if (input.name !== undefined && !input.name.trim()) throw new InputError("A room needs a name.");
  if (input.memberIds) {
    const known = new Set((await store.listBots()).map((b) => b.id));
    input.memberIds = [...new Set(input.memberIds)].filter((id) => known.has(id));
  }
  return input;
}

export async function createRoom(input: RoomInput): Promise<Room> {
  const clean = await cleanRoomInput(input);
  const room: Room = {
    ...clean,
    id: randomUUID().slice(0, 8),
    name: clean.name.trim(),
    leadId: clean.leadId && clean.memberIds.includes(clean.leadId) ? clean.leadId : (clean.memberIds[0] ?? null),
    createdAt: new Date().toISOString(),
  };
  await store.saveRoom(room);
  publish({ type: "rooms-changed" });
  return room;
}

export async function updateRoom(id: string, patch: Partial<RoomInput>): Promise<Room> {
  const room = await store.getRoom(id);
  if (!room) throw new InputError("That room doesn't exist.");
  const clean = await cleanRoomInput(patch);
  const next: Room = { ...room, ...clean, id: room.id, createdAt: room.createdAt };
  if (!next.leadId || !next.memberIds.includes(next.leadId)) next.leadId = next.memberIds[0] ?? null;
  await store.saveRoom(next);
  publish({ type: "rooms-changed" });
  return next;
}

export async function deleteRoom(id: string): Promise<void> {
  const conversationId = roomConversationId(id);
  await stopConversation(conversationId);
  await store.deleteRoomRow(id);
  await store.clearMessages(conversationId);
  publish({ type: "rooms-changed" });
}

// ── conversations ───────────────────────────────────────────────────────

function parseConversation(conversationId: ConversationId): { kind: "dm" | "room"; id: string } {
  const [kind, id] = conversationId.split(":");
  if ((kind !== "dm" && kind !== "room") || !id) throw new InputError("Unknown conversation.");
  return { kind, id };
}

export async function sendMessage(conversationId: ConversationId, text: string): Promise<ChatMessage> {
  const content = text.trim();
  if (!content) throw new InputError("Type a message first.");
  if (content.length > 20000) throw new InputError("Messages are limited to 20,000 characters.");
  const { kind, id } = parseConversation(conversationId);

  const bot = kind === "dm" ? await store.getBot(id) : null;
  const room = kind === "room" ? await store.getRoom(id) : null;
  if (kind === "dm" && !bot) throw new InputError("That bot doesn't exist.");
  if (kind === "room" && !room) throw new InputError("That room doesn't exist.");
  if (room && room.memberIds.length === 0) throw new InputError("Add at least one bot to this room first.");

  const message: ChatMessage = {
    id: randomUUID(),
    conversationId,
    role: "user",
    createdAt: new Date().toISOString(),
    status: "done",
    parts: [{ kind: "text", text: content }],
  };
  await store.saveMessage(message);
  await store.markRead(conversationId);
  publish({ type: "message", message });

  // The reply streams over SSE; the request returns as soon as it's queued.
  if (bot) void runTurn({ bot, conversationId, content }).catch(() => {});
  if (room) void runRoom(room, message).catch(() => {});
  return message;
}

export async function clearConversation(conversationId: ConversationId): Promise<void> {
  parseConversation(conversationId);
  await stopConversation(conversationId);
  await store.clearMessages(conversationId);
  await store.bumpGeneration(conversationId);
  forgetConversation(conversationId);
}

export async function summaries(): Promise<ConversationSummary[]> {
  const [bots, rooms, last, unread] = await Promise.all([store.listBots(), store.listRooms(), store.lastMessages(), store.unreadCounts()]);
  const names = new Map(bots.map((b) => [b.id, b.name]));
  const ids = [...bots.map((b) => `dm:${b.id}`), ...rooms.map((r) => roomConversationId(r.id))];
  return ids.map((id) => {
    const m = last.get(id);
    return {
      id,
      running: runningBots(id),
      unread: unread.get(id) ?? 0,
      lastMessage: m
        ? {
            text: messagePreview(m),
            createdAt: m.createdAt,
            author: m.role === "user" ? "You" : (names.get(m.botId ?? "") ?? "Bot"),
          }
        : undefined,
    };
  });
}
