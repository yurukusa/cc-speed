#!/usr/bin/env node
/**
 * cc-speed — How fast does Claude Code actually work?
 * Measures tool execution rate (tools/hour) per session.
 * Shows pace tiers, median speed, and top burst sessions.
 */

import { readdirSync, statSync } from 'fs';
import { createInterface } from 'readline';
import { createReadStream } from 'fs';
import { join } from 'path';
import { homedir } from 'os';

const args = process.argv.slice(2);
const jsonMode = args.includes('--json');
const showHelp = args.includes('--help') || args.includes('-h');

if (showHelp) {
  process.stdout.write(`cc-speed — How fast does Claude Code actually work?

Usage:
  npx cc-speed          # Tool execution rate analysis
  npx cc-speed --json   # JSON output

Metrics:
  - Tools/hour rate per session (pace)
  - Pace tiers: slow / medium / fast / burst
  - Median, mean, p90 rate across sessions
  - Top-speed session details
`);
  process.exit(0);
}

const C = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m',
  cyan: '\x1b[36m', green: '\x1b[32m', yellow: '\x1b[33m',
  blue: '\x1b[34m', purple: '\x1b[35m', red: '\x1b[31m',
};

function bar(pct, width = 24) {
  const filled = Math.round(pct * width);
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

function humanNum(n) {
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return n.toString();
}

function fmt(n) { return Math.round(n).toLocaleString(); }

const claudeDir = join(homedir(), '.claude', 'projects');

const sessions = [];

async function processFile(filePath) {
  return new Promise((resolve) => {
    const rl = createInterface({
      input: createReadStream(filePath),
      crlfDelay: Infinity,
    });

    const timestamps = [];
    let toolCount = 0;

    rl.on('line', (line) => {
      if (!line) return;
      let d;
      try { d = JSON.parse(line); } catch { return; }

      // Grab timestamps
      if (d.timestamp) {
        const t = new Date(d.timestamp).getTime();
        if (!isNaN(t)) timestamps.push(t);
      }

      // Count tool calls in assistant messages
      const msg = d.message || d;
      if (!msg || msg.role !== 'assistant') return;
      for (const c of (msg.content || [])) {
        if (c && c.type === 'tool_use') toolCount++;
      }
    });

    rl.on('close', () => {
      if (timestamps.length < 2 || toolCount < 3) {
        resolve(null);
        return;
      }
      let minTs = timestamps[0], maxTs = timestamps[0];
      for (const t of timestamps) { if (t < minTs) minTs = t; if (t > maxTs) maxTs = t; }
      const durationMin = (maxTs - minTs) / 60000;
      if (durationMin < 0.5) {
        resolve(null);
        return;
      }
      const rate = toolCount / (durationMin / 60); // tools per hour
      resolve({ rate, toolCount, durationMin });
    });
  });
}

async function main() {
  let projectDirs;
  try {
    projectDirs = readdirSync(claudeDir);
  } catch {
    process.stderr.write(`Cannot read ${claudeDir}\n`);
    process.exit(1);
  }

  const allFiles = [];
  for (const pd of projectDirs) {
    const pdPath = join(claudeDir, pd);
    try {
      const files = readdirSync(pdPath).filter(f => f.endsWith('.jsonl'));
      for (const f of files) allFiles.push(join(pdPath, f));
    } catch {}
  }

  const BATCH = 16;
  for (let i = 0; i < allFiles.length; i += BATCH) {
    const batch = allFiles.slice(i, i + BATCH);
    const results = await Promise.all(batch.map(f => processFile(f)));
    for (const r of results) {
      if (r) sessions.push(r);
    }
  }

  if (sessions.length === 0) {
    process.stderr.write('No sessions with timing data found.\n');
    process.exit(1);
  }

  const rates = sessions.map(s => s.rate).sort((a, b) => a - b);
  const n = rates.length;
  const median = rates[Math.floor(n / 2)];
  const mean = rates.reduce((a, b) => a + b, 0) / n;
  const p90 = rates[Math.floor(n * 0.9)];
  const max = rates[n - 1];

  const slow   = rates.filter(r => r < 50).length;
  const medium = rates.filter(r => r >= 50   && r < 200).length;
  const fast   = rates.filter(r => r >= 200  && r < 600).length;
  const burst  = rates.filter(r => r >= 600).length;

  // Top sessions by rate
  const top = [...sessions].sort((a, b) => b.rate - a.rate).slice(0, 3);

  if (jsonMode) {
    process.stdout.write(JSON.stringify({
      sessionsAnalyzed: n,
      rate: {
        median: Math.round(median),
        mean: Math.round(mean),
        p90: Math.round(p90),
        max: Math.round(max),
      },
      tiers: { slow, medium, fast, burst },
      topSessions: top.map(s => ({
        rate: Math.round(s.rate),
        tools: s.toolCount,
        durationMin: Math.round(s.durationMin),
      })),
    }, null, 2) + '\n');
    return;
  }

  // ── Pretty output ─────────────────────────────────────────────────────────
  process.stdout.write(`\n${C.bold}${C.cyan}cc-speed${C.reset} — How fast does Claude Code actually work?\n\n`);
  process.stdout.write(`${C.bold}Sessions analyzed:${C.reset} ${humanNum(n)}\n\n`);

  // Speed summary
  process.stdout.write(`${C.bold}Execution rate${C.reset}\n`);
  process.stdout.write(`  median  ${C.bold}${C.green}${fmt(median)}${C.reset} tools/hr\n`);
  process.stdout.write(`  mean    ${C.bold}${fmt(mean)}${C.reset} tools/hr\n`);
  process.stdout.write(`  p90     ${C.bold}${fmt(p90)}${C.reset} tools/hr\n`);
  process.stdout.write(`  max     ${C.bold}${C.purple}${fmt(max)}${C.reset} tools/hr\n`);
  process.stdout.write(`\n`);

  // Tier distribution
  process.stdout.write(`${C.bold}Pace tiers${C.reset}\n`);
  const tiers = [
    ['slow  ', slow,   C.dim,    '<50 tools/hr   — careful, deliberate work'],
    ['medium', medium, C.blue,   '50–199 tools/hr — steady pace'],
    ['fast  ', fast,   C.green,  '200–599 tools/hr — moving quickly'],
    ['burst ', burst,  C.purple, '600+ tools/hr   — full sprint'],
  ];
  for (const [label, count, color, desc] of tiers) {
    const pct = count / n;
    process.stdout.write(
      `  ${label}  ${color}${bar(pct, 22)}${C.reset}  ${C.bold}${(pct * 100).toFixed(0).padStart(3)}%${C.reset}  ${C.dim}(${humanNum(count)})  ${desc}${C.reset}\n`
    );
  }
  process.stdout.write(`\n`);

  // Top sessions
  process.stdout.write(`${C.bold}Fastest sessions${C.reset}\n`);
  for (let i = 0; i < top.length; i++) {
    const s = top[i];
    process.stdout.write(
      `  #${i + 1}  ${C.bold}${C.purple}${fmt(s.rate)}${C.reset} tools/hr  — ${s.toolCount} tools in ${Math.round(s.durationMin)} min\n`
    );
  }
  process.stdout.write(`\n`);

  // Insight
  process.stdout.write(`${C.dim}─────────────────────────────────────────────${C.reset}\n`);
  const burstPct = (burst / n * 100).toFixed(0);
  if (burst / n >= 0.4) {
    process.stdout.write(`${C.purple}${C.bold}${burstPct}% of sessions run at 600+ tools/hr.${C.reset}\n`);
    process.stdout.write(`${C.dim}At median ${fmt(median)} tools/hr, that's ~${Math.round(median / 60)} tool calls per minute.${C.reset}\n`);
  } else {
    process.stdout.write(`${C.green}${C.bold}Median pace: ${fmt(median)} tools/hr${C.reset}${C.dim} — ${Math.round(median / 60)} tool calls/min.${C.reset}\n`);
  }
  process.stdout.write(`\n`);

  process.stdout.write(`  ${C.dim}Running Claude Code autonomously? Check your safety score:${C.reset}\n`);
  process.stdout.write(`  ${C.dim}npx cc-health-check${C.reset}\n`);
  process.stdout.write(`  ${C.dim}Full production kit: https://yurukusa.gumroad.com/l/cc-codex-ops-kit?utm_source=npm&utm_medium=cli&utm_campaign=ops-kit${C.reset}\n\n`);
}

main().catch(e => { process.stderr.write(e.message + '\n'); process.exit(1); });
