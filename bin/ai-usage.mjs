#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const HOME = homedir();
const TIMEOUT_MS = 12_000;
const USER_AGENT = "ai-usage/0.1.0";
let colorEnabled = false;

const ansi = (code, text) => colorEnabled ? `\x1b[${code}m${text}\x1b[0m` : text;
const style = {
  bold: (text) => ansi(1, text),
  cyan: (text) => ansi(36, text),
  blue: (text) => ansi(34, text),
  dim: (text) => ansi(2, text),
  green: (text) => ansi(32, text),
  yellow: (text) => ansi(33, text),
  red: (text) => ansi(31, text),
};

function usageText(percent, text) {
  if (percent >= 90) return style.red(text);
  if (percent >= 70) return style.yellow(text);
  return style.green(text);
}

const paths = {
  piAuth: process.env.PI_AUTH_FILE || join(HOME, ".pi", "agent", "auth.json"),
  openCodeAuth: process.env.OPENCODE_AUTH_FILE || join(HOME, ".local", "share", "opencode", "auth.json"),
  openCodeSubs: process.env.OPENCODE_SUBS_FILE || join(HOME, ".pi", "agent", "opencode-subs.json"),
};

function usageWindow(raw) {
  if (!raw || typeof raw !== "object") return null;
  const used = Number(raw.usagePercent ?? raw.used_percent);
  if (!Number.isFinite(used)) return null;
  const reset = Number(raw.resetInSec ?? raw.reset_at);
  return {
    used: Math.max(0, Math.min(100, used)),
    resetInSec: Number.isFinite(reset) ? Math.max(0, reset) : null,
    usageDollars: numberOrNull(raw.usageDollars),
    limitDollars: numberOrNull(raw.limitDollars),
  };
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeOpenCode(raw) {
  const data = raw && typeof raw === "object" ? raw : {};
  return {
    kind: "opencode-go",
    windows: {
      "5h": usageWindow(data.rolling5h),
      week: usageWindow(data.weekly),
      month: usageWindow(data.monthly),
    },
  };
}

function normalizeCodex(raw) {
  const data = raw && typeof raw === "object" ? raw : {};
  const windows = [];
  const add = (label, group, value) => {
    if (!value || typeof value !== "object") return;
    const used = numberOrNull(value.used_percent);
    if (used === null) return;
    windows.push({
      label: group ? `${group} ${label}` : label,
      used: Math.max(0, Math.min(100, used)),
      resetAt: numberOrNull(value.reset_at),
      windowSeconds: numberOrNull(value.limit_window_seconds),
    });
  };

  add("5h", "Codex", data.rate_limit?.primary_window);
  add("week", "Codex", data.rate_limit?.secondary_window);
  for (const item of Array.isArray(data.additional_rate_limits) ? data.additional_rate_limits : []) {
    if (!item || typeof item !== "object") continue;
    const name = item.metered_feature || item.limit_name || "additional";
    add("5h", String(name), item.rate_limit?.primary_window);
    add("week", String(name), item.rate_limit?.secondary_window);
  }

  const credits = data.credits && typeof data.credits === "object" ? data.credits : null;
  return {
    kind: "codex",
    plan: typeof data.plan_type === "string" ? data.plan_type : null,
    windows,
    credits: credits?.unlimited === true ? "unlimited" : numberOrNull(credits?.balance),
    resetCredits: numberOrNull(data.rate_limit_reset_credits?.available_count),
  };
}

function normalizeDeepSeek(raw) {
  const balances = Array.isArray(raw?.balance_infos) ? raw.balance_infos : [];
  return {
    kind: "deepseek",
    available: raw?.is_available === true,
    balances: balances
      .filter((item) => item && typeof item === "object")
      .map((item) => ({
        currency: String(item.currency || ""),
        total: item.total_balance,
        granted: item.granted_balance,
        toppedUp: item.topped_up_balance,
      })),
  };
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

function apiKeyFromAuth(auth, provider) {
  const entry = auth?.[provider];
  if (!entry || typeof entry !== "object") return null;
  if (entry.type === "api_key" || entry.type === "api") return entry.key || entry.apiKey || null;
  return null;
}

function codexTokenFromAuth(auth) {
  const entry = auth?.["openai-codex"];
  return entry?.type === "oauth" && typeof entry.access === "string" ? entry.access : null;
}

async function loadCredentials() {
  const [piAuth, openCodeAuth, subs] = await Promise.all([
    readJson(paths.piAuth),
    readJson(paths.openCodeAuth),
    readJson(paths.openCodeSubs),
  ]);

  const getKey = (provider) =>
    process.env[provider === "opencode-go" ? "OPENCODE_API_KEY" : "DEEPSEEK_API_KEY"] ||
    apiKeyFromAuth(piAuth, provider) ||
    apiKeyFromAuth(openCodeAuth, provider);

  const workspaces = [];
  if (subs && typeof subs === "object") {
    for (const [name, value] of Object.entries(subs)) {
      if (name.startsWith("_") || !value || typeof value !== "object" || !value.workspace_api_key) continue;
      workspaces.push({
        name,
        active: subs._active === name,
        key: value.workspace_api_key,
        workspaceId: value.workspace_id,
        authCookie: value.auth_cookie,
      });
    }
  }
  if (workspaces.length === 0) {
    const key = getKey("opencode-go");
    if (key) workspaces.push({ name: "default", active: true, key });
  }

  return {
    workspaces,
    codex: process.env.OPENAI_CODEX_ACCESS_TOKEN || codexTokenFromAuth(piAuth) || codexTokenFromAuth(openCodeAuth),
    deepseek: getKey("deepseek"),
  };
}

async function requestJson(url, headers) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": USER_AGENT, ...headers },
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error("invalid JSON response");
    }
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchOpenCode(workspace) {
  try {
    const raw = await requestJson("https://opencode.ai/zen/go/v1/usage", {
      Authorization: `Bearer ${workspace.key}`,
    });
    return { ...normalizeOpenCode(raw), name: workspace.name, active: workspace.active, source: "api" };
  } catch (apiError) {
    if (!workspace.workspaceId || !workspace.authCookie) {
      throw new Error(`${apiError.message}; no dashboard cookie fallback configured`);
    }
    try {
      const html = await requestText(`https://opencode.ai/workspace/${encodeURIComponent(workspace.workspaceId)}/go`, {
        Cookie: `auth=${workspace.authCookie}`,
      });
      const parsed = normalizeOpenCode(parseOpenCodeDashboard(html));
      return { ...parsed, name: workspace.name, active: workspace.active, source: "dashboard" };
    } catch (scrapeError) {
      throw new Error(`${apiError.message}; dashboard fallback: ${scrapeError.message}`);
    }
  }
}

async function requestText(url, headers) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, { headers: { "User-Agent": USER_AGENT, ...headers }, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.text();
  } finally {
    clearTimeout(timeout);
  }
}

function parseOpenCodeDashboard(html) {
  const read = (name) => {
    const block = new RegExp(`${name}:[^}]*?usagePercent:([-\\d.]+)[^}]*?resetInSec:([-\\d.]+)` , "s").exec(html)
      || new RegExp(`${name}:[^}]*?resetInSec:([-\\d.]+)[^}]*?usagePercent:([-\\d.]+)`, "s").exec(html);
    if (!block) return null;
    const reverse = block[0].indexOf("resetInSec") < block[0].indexOf("usagePercent");
    return { usagePercent: Number(reverse ? block[2] : block[1]), resetInSec: Number(reverse ? block[1] : block[2]) };
  };
  return { rolling5h: read("rollingUsage"), weekly: read("weeklyUsage"), monthly: read("monthlyUsage") };
}

async function fetchCodex(token) {
  const raw = await requestJson("https://chatgpt.com/backend-api/wham/usage", {
    Authorization: `Bearer ${token}`,
  });
  return normalizeCodex(raw);
}

async function fetchDeepSeek(key) {
  const raw = await requestJson("https://api.deepseek.com/user/balance", {
    Authorization: `Bearer ${key}`,
  });
  return normalizeDeepSeek(raw);
}

function formatDuration(seconds) {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function money(value, currency = "$") {
  const number = Number(value);
  return Number.isFinite(number) ? `${currency}${number.toFixed(2)}` : "?";
}

function formatOpenCode(result) {
  const heading = style.bold(style.blue(`OpenCode Go${result.name === "default" ? "" : ` · ${result.name}`}${result.active ? " (active)" : ""}`));
  const lines = [`${heading} ${style.dim(`[${result.source}]`)}`];
  for (const [label, window] of Object.entries(result.windows)) {
    if (!window) lines.push(`  ${label.padEnd(5)} ${style.yellow("unavailable")}`);
    else {
      const dollars = window.usageDollars !== null && window.limitDollars !== null
        ? ` · ${money(window.usageDollars)} / ${money(window.limitDollars)}` : "";
      const used = usageText(window.used, `${window.used.toFixed(0).padStart(3)}% used`);
      lines.push(`  ${label.padEnd(5)} ${used} · ${style.dim(`resets in ${formatDuration(window.resetInSec)}`)}${dollars}`);
    }
  }
  return lines;
}

function formatCodex(result) {
  const lines = [style.bold(style.blue(`OpenAI Codex${result.plan ? ` · ${result.plan}` : ""}`))];
  if (result.windows.length === 0) lines.push(`  ${style.yellow("usage windows unavailable")}`);
  for (const window of result.windows) {
    const reset = window.resetAt === null ? null : Math.max(0, window.resetAt - Math.floor(Date.now() / 1000));
    const used = usageText(window.used, `${window.used.toFixed(0).padStart(3)}% used`);
    lines.push(`  ${window.label.padEnd(18)} ${used} · ${style.dim(`resets in ${formatDuration(reset)}`)}`);
  }
  if (result.credits !== null) lines.push(`  credits: ${style.cyan(result.credits.toString())}`);
  if (result.resetCredits !== null) lines.push(`  usage-limit resets: ${style.cyan(result.resetCredits.toString())}`);
  return lines;
}

function formatDeepSeek(result) {
  const state = result.available ? style.green("yes") : style.red("no");
  const lines = [style.bold(style.blue("DeepSeek API")) + style.dim(" · account balance (no usage/quota endpoint)"), `  available: ${state}`];
  if (result.balances.length === 0) lines.push(`  ${style.yellow("balance unavailable")}`);
  for (const balance of result.balances) {
    lines.push(`  ${style.cyan(balance.currency || "balance")}: ${money(balance.total, "")} total · ${money(balance.granted, "")} granted · ${money(balance.toppedUp, "")} topped up`);
  }
  return lines;
}

function errorResult(name, error) {
  return { name, error: error instanceof Error ? error.message : String(error) };
}

function outputJson(results) {
  console.log(JSON.stringify({ fetchedAt: new Date().toISOString(), results }, null, 2));
}

function outputHuman(results) {
  const forcedColor = process.env.FORCE_COLOR;
  colorEnabled = !process.env.NO_COLOR && (forcedColor !== undefined ? forcedColor !== "0" : process.stdout.isTTY);
  console.log(style.bold(style.cyan(`AI usage · ${new Date().toLocaleString()}`)));
  for (const result of results) {
    console.log("");
    if (result.error) console.log(`${style.bold(style.red(result.name))}: unavailable (${result.error})`);
    else if (result.kind === "opencode-go") console.log(formatOpenCode(result).join("\n"));
    else if (result.kind === "codex") console.log(formatCodex(result).join("\n"));
    else if (result.kind === "deepseek") console.log(formatDeepSeek(result).join("\n"));
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has("--help") || args.has("-h")) {
    console.log("Usage: ai-usage [--json] [--provider opencode-go|codex|deepseek]");
    console.log("Reads credentials from Pi/OpenCode auth files; env vars override them.");
    return;
  }
  if (args.has("--self-test")) {
    const parsed = parseOpenCodeDashboard("rollingUsage:x{usagePercent:12.5,resetInSec:90} weeklyUsage:x{resetInSec:3600,usagePercent:50}");
    console.assert(parsed.rolling5h.usagePercent === 12.5);
    console.assert(parsed.weekly.resetInSec === 3600);
    console.assert(formatDuration(3660) === "1h 1m");
    console.log("self-test passed");
    return;
  }

  const provider = process.argv.slice(2).find((arg, index, list) => arg === "--provider" && list[index + 1])
    ? process.argv[process.argv.indexOf("--provider") + 1]
    : null;
  const credentials = await loadCredentials();
  const results = [];
  const jobs = [];

  if (!provider || provider === "opencode-go") {
    for (const workspace of credentials.workspaces) jobs.push(fetchOpenCode(workspace).catch((error) => errorResult(`OpenCode Go · ${workspace.name}`, error)));
  }
  if ((!provider || provider === "codex") && credentials.codex) jobs.push(fetchCodex(credentials.codex).catch((error) => errorResult("OpenAI Codex", error)));
  if ((!provider || provider === "deepseek") && credentials.deepseek) jobs.push(fetchDeepSeek(credentials.deepseek).catch((error) => errorResult("DeepSeek API", error)));

  if (jobs.length === 0) {
    console.error("No supported credentials found. Expected Pi/OpenCode auth files or provider environment variables.");
    process.exitCode = 1;
    return;
  }
  results.push(...await Promise.all(jobs));
  if (args.has("--json")) outputJson(results);
  else outputHuman(results);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
