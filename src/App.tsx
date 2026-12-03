import { useState, useEffect, useRef, Component } from "react";

// Error boundary to catch crashes
class ErrorBoundary extends Component {
  state = { error: null };
  static getDerivedStateFromError(e) { return { error: e }; }
  render() {
    if (this.state.error) return (
      <div style={{ padding:40, fontFamily:"sans-serif", background:"#fff1f0", minHeight:"100vh" }}>
        <h2 style={{ color:"#c00" }}>⚠️ App Error</h2>
        <pre style={{ fontSize:12, background:"#fff", padding:16, borderRadius:8, overflow:"auto" }}>
          {this.state.error.toString()}
          {this.state.error.stack}
        </pre>
        <button onClick={() => window.location.reload()} style={{ marginTop:16, padding:"10px 20px", fontSize:16, cursor:"pointer" }}>Reload</button>
      </div>
    );
    return this.props.children;
  }
}

// ── Supabase Client ───────────────────────────────────────────────────────────
const SUPABASE_URL = "https://mitzwognijayzgqvexcl.supabase.co";
const SUPABASE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1pdHp3b2duaWpheXpncXZleGNsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzY5NzczNTAsImV4cCI6MjA5MjU1MzM1MH0.ueMDxAzg8kyEK1f67d02I55OPSpL66zmOEGxwxrlZJc";

async function sb(table, method="GET", body=null, query="", prefer="return=representation") {
  const url = `${SUPABASE_URL}/rest/v1/${table}${query}`;
  const headers = {
    "apikey": SUPABASE_KEY,
    "Authorization": `Bearer ${SUPABASE_KEY}`,
    "Content-Type": "application/json",
    "Prefer": prefer,
  };
  const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : null });
  if (!res.ok) { console.error("Supabase error:", await res.text()); return null; }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// Supabase helpers
const SB = {
  // Events
  getEvents:   () => sb("cal_events", "GET", null, "?order=created_at"),
  addEvent:    (ev) => sb("cal_events", "POST", {
    title: ev.title, member_ids: ev.memberIds, start_h: ev.startH, dur: ev.dur,
    recurrence: ev.recurrence || "weekly", dows: ev.dows || [ev.dow||1],
    specific_date: ev.specificDate || null,
  }),
  deleteEvent: (id) => sb(`cal_events?id=eq.${id}`, "DELETE"),

  // Chore assignments
  getChores:   () => sb("chore_assignments", "GET", null, "?order=chore_label"),
  upsertChore: (label, memberIds) => sb("chore_assignments", "POST",
    { chore_label: label, member_ids: memberIds },
    "?on_conflict=chore_label",
    "resolution=merge-duplicates,return=representation"
  ),

  // Tasks (template tasks per member/section)
  getTasks:    () => sb("tasks", "GET", null, "?order=sort_order"),
  addTask:     (memberId, section, label, recurrence="daily", dows=[1,2,3,4,5], specificDate=null, bonusPoints=0) => sb("tasks", "POST", { member_id: memberId, section, label, recurrence, dows: dows||[], specific_date: specificDate||null, bonus_points: parseInt(bonusPoints)||0 }),
  deleteTask:  (id) => sb(`tasks?id=eq.${id}`, "DELETE"),

  // Task completions
  getCompletions: (date) => sb("task_completions", "GET", null, `?completed_date=eq.${date}`),
  getCompletionsRange: (from, to) => sb("task_completions", "GET", null, `?completed_date=gte.${from}&completed_date=lte.${to}`),
  addCompletion:  (label, memberId, date) => sb("task_completions", "POST",
    { task_label: label, member_id: memberId, completed_date: date },
    "?on_conflict=task_label,member_id,completed_date",
    "resolution=merge-duplicates,return=representation"
  ),
  deleteCompletion: (label, memberId, date) => sb(
    `task_completions?task_label=eq.${encodeURIComponent(label)}&member_id=eq.${memberId}&completed_date=eq.${date}`,
    "DELETE"
  ),

  // Goals
  getGoals:    () => sb("goals", "GET", null, "?order=sort_order"),
  addGoal:     (memberId, quadrant, label) => sb("goals", "POST", { member_id: memberId, quadrant, label }),
  deleteGoal:  (id) => sb(`goals?id=eq.${id}`, "DELETE"),

  // Streaks
  getStreaks:  () => sb("streaks", "GET"),
  upsertStreak: (memberId, current, longest, lastDate) => sb("streaks", "POST",
    { member_id: memberId, current_streak: current, longest_streak: longest, last_rainbow_date: lastDate },
    "?on_conflict=member_id",
    "resolution=merge-duplicates,return=representation"
  ),
  // Rainbow days log
  getRainbowDays: () => sb("rainbow_days", "GET", null, "?order=date.desc&limit=60"),
  logRainbowDay: (memberId, date) => sb("rainbow_days", "POST",
    { member_id: memberId, date },
    "?on_conflict=member_id,date",
    "resolution=merge-duplicates,return=representation"
  ),
  // App settings (key/value store)
  getSetting: (key) => sb("app_settings", "GET", null, `?key=eq.${key}`),
  upsertSetting: async (key, value) => {
    // Try PATCH first (update existing), then POST (insert new)
    const existing = await sb("app_settings", "GET", null, `?key=eq.${key}`);
    if (existing && existing.length > 0) {
      return sb("app_settings", "PATCH", { value, updated_at: new Date().toISOString() }, `?key=eq.${key}`);
    } else {
      return sb("app_settings", "POST", { key, value }, "", "return=representation");
    }
  },
};

// Convert DB rows to app format
function dbEventsToApp(rows) {
  return (rows||[]).map(r => ({
    id: r.id, title: r.title, memberIds: r.member_ids,
    startH: r.start_h, dur: r.dur, recurrence: r.recurrence,
    dows: r.dows, specificDate: r.specific_date, dow: (r.dows||[1])[0],
  }));
}
function dbTasksToApp(rows) {
  const result = {};
  (rows||[]).forEach(r => {
    if (!result[r.member_id]) result[r.member_id] = { learn:[], exercise:[], contribute:[], goals:[], bonus:[], open:[] };
    if (result[r.member_id][r.section] !== undefined) result[r.member_id][r.section].push({
      id: r.id, label: r.label, done: false,
      recurrence: r.recurrence || "daily",
      dows: (r.recurrence === "weekly" && r.dows) ? r.dows : null,
      specificDate: r.specific_date || null,
      bonusPoints: r.bonus_points || 0,
    });
  });
  return result;
}
function dbGoalsToApp(rows) {
  // Start with empty structure for all known members
  const result = {
    dad:   { spiritual:[], social:[], physical:[], intellectual:[] },
    mom:   { spiritual:[], social:[], physical:[], intellectual:[] },
    bazel: { spiritual:[], social:[], physical:[], intellectual:[] },
    okrie: { spiritual:[], social:[], physical:[], intellectual:[] },
    saya:  { spiritual:[], social:[], physical:[], intellectual:[] },
  };
  (rows||[]).forEach(r => {
    if (!result[r.member_id]) result[r.member_id] = { spiritual:[], social:[], physical:[], intellectual:[] };
    if (result[r.member_id][r.quadrant] !== undefined) result[r.member_id][r.quadrant].push(r.label);
  });
  return result;
}
function dbChoresToApp(rows) {
  const result = {};
  (rows||[]).forEach(r => { result[r.chore_label] = r.member_ids; });
  return result;
}

const FONT_URL =
  "https://fonts.googleapis.com/css2?family=Fredoka:wght@400;500;600;700&family=Nunito:wght@400;600;700;800;900&family=Playfair+Display:wght@700&display=swap";

const T = {
  bg: "#F7F5F0",
  white: "#FFFFFF",
  stone: "#EDEAE3",
  border: "#DDD9D0",
  text: "#1C1916",
  sub: "#6B6258",
  muted: "#B0A89E",
  navH: 72,
};

const RAINBOW_GRAD = "linear-gradient(135deg, #FF6B6B 0%, #FF9F45 20%, #FFD93D 40%, #6BCB77 60%, #4D96FF 80%, #C77DFF 100%)";
const RAINBOW_SOFT = "linear-gradient(135deg, #FFE5E5 0%, #FFF0E0 20%, #FFFBE0 40%, #E5F7E8 60%, #E0EDFF 80%, #F3E5FF 100%)";

const FAMILY_INIT = [
  { id:"dad",   name:"Dad",   emoji:"👔", color:"#3B6FA0", light:"#D6E8F7", defaultOn:false },
  { id:"mom",   name:"Mom",   emoji:"🌿", color:"#7C5C9E", light:"#EDE5F7", defaultOn:false },
  { id:"bazel", name:"Bazel", emoji:"🌟", color:"#2D7A56", light:"#D5EEE2", defaultOn:true  },
  { id:"okrie", name:"Okrie", emoji:"💛", color:"#C2547A", light:"#F7E0EB", defaultOn:true  },
  { id:"saya",  name:"Saya",  emoji:"🦋", color:"#D4732A", light:"#FDEEDE", defaultOn:true  },
];

// ── Daily Themes ─────────────────────────────────────────────────────────────
const DAY_THEMES = {
  0: { label:"Reset + Spiritual", emoji:"🙏", color:"#7C5C9E", light:"#F3E8FF", grad:"linear-gradient(160deg,#5B3F80,#7C5C9E,#9B7EC8)", img:"https://images.unsplash.com/photo-1506905925346-21bda4d32df4?w=400&q=80&fit=crop" },
  1: { label:"Create Day",        emoji:"🎨", color:"#E85D75", light:"#FFE8ED", grad:"linear-gradient(160deg,#C23B5A,#E85D75,#F2899A)", img:"https://images.unsplash.com/photo-1513364776144-60967b0f800f?w=400&q=80&fit=crop" },
  2: { label:"Business Day",      emoji:"💰", color:"#2D7A56", light:"#D5EEE2", grad:"linear-gradient(160deg,#1A5C3E,#2D7A56,#4A9E76)", img:"https://images.unsplash.com/photo-1507679799987-c73779587ccf?w=400&q=80&fit=crop" },
  3: { label:"Skill + Sport Day", emoji:"🏃", color:"#D4732A", light:"#FDEEDE", grad:"linear-gradient(160deg,#B05A18,#D4732A,#E8954A)", img:"https://images.unsplash.com/photo-1571019613454-1cb2f99b2d8b?w=400&q=80&fit=crop" },
  4: { label:"Adventure Day",     emoji:"🌎", color:"#3B6FA0", light:"#D6E8F7", grad:"linear-gradient(160deg,#1F4F7A,#3B6FA0,#5A8FC0)", img:"https://images.unsplash.com/photo-1551632811-561732d1e306?w=400&q=80&fit=crop" },
  5: { label:"Friends + Fun Day", emoji:"🎉", color:"#F59E0B", light:"#FEF3C7", grad:"linear-gradient(160deg,#C17A08,#F59E0B,#FBBF24)", img:"https://images.unsplash.com/photo-1529156069898-49953e39b3ac?w=400&q=80&fit=crop" },
  6: { label:"Family Day",        emoji:"❤️", color:"#DC2626", light:"#FEE2E2", grad:"linear-gradient(160deg,#B91C1C,#DC2626,#EF4444)", img:"https://images.unsplash.com/photo-1511895426328-dc8714191011?w=400&q=80&fit=crop" },
};

const SECTIONS = [
  { id:"learn",      label:"Learn",      icon:"📖", color:"#4D96FF", light:"#E0EDFF", grad:"linear-gradient(135deg,#4D96FF,#74AFFF)" },
  { id:"exercise",   label:"Exercise",   icon:"💪", color:"#6BCB77", light:"#E5F7E8", grad:"linear-gradient(135deg,#6BCB77,#8FD98A)" },
  { id:"contribute", label:"Chores", icon:"🤝", color:"#FF9F45", light:"#FFF0E0", grad:"linear-gradient(135deg,#FF9F45,#FFB86C)" },
  { id:"goals",      label:"Goals",      icon:"🎯", color:"#C77DFF", light:"#F3E5FF", grad:"linear-gradient(135deg,#C77DFF,#D99FFF)" },
  { id:"bonus",      label:"Bonus",      icon:"⭐", color:"#FFD700", light:"#FFFBE6", grad:"linear-gradient(135deg,#FFD700,#FFE97A)" },
  { id:"open",       label:"Open Tasks", icon:"📋", color:"#6B8CFF", light:"#E8ECFF", grad:"linear-gradient(135deg,#6B8CFF,#8DA3FF)" },
];

// Sections that count toward Rainbow Day (not bonus/open)
const CORE_SECTIONS = ["learn","exercise","contribute","goals"];

// Quadrant colors matching the image: blue top-left, orange top-right, pink/red bottom-left, green bottom-right
const QUAD = [
  { id:"spiritual",    label:"Spiritual",    icon:"✝️",  color:"#4D96FF", pos:"top-left"     },
  { id:"social",       label:"Social",       icon:"🤝",  color:"#FF9F45", pos:"top-right"    },
  { id:"physical",     label:"Physical",     icon:"💪",  color:"#FF6B6B", pos:"bottom-left"  },
  { id:"intellectual", label:"Intellectual", icon:"🧠",  color:"#6BCB77", pos:"bottom-right" },
];

const EMPTY_MEMBER_TASKS = () => ({
  learn: [], exercise: [], contribute: [], goals: [], bonus: [], open: []
});
const INIT_TASKS = {
  dad:   EMPTY_MEMBER_TASKS(),
  mom:   EMPTY_MEMBER_TASKS(),
  bazel: EMPTY_MEMBER_TASKS(),
  okrie: EMPTY_MEMBER_TASKS(),
  saya:  EMPTY_MEMBER_TASKS(),
};

const INIT_GOALS = {
  dad:   { spiritual:[], social:[], physical:[], intellectual:[] },
  mom:   { spiritual:[], social:[], physical:[], intellectual:[] },
  bazel: { spiritual:[], social:[], physical:[], intellectual:[] },
  okrie: { spiritual:[], social:[], physical:[], intellectual:[] },
  saya:  { spiritual:[], social:[], physical:[], intellectual:[] },
};

const INIT_STREAKS  = { dad:0, mom:0, bazel:0, okrie:0, saya:0 };
const INIT_WEEK_PTS = { dad:0, mom:0, bazel:0, okrie:0, saya:0 };

// ── Chore Schedule Data ───────────────────────────────────────────────────────
// Daily chores: auto-assigned to ALL family members every day
const DAILY_CHORES_ALL = [
  "Make bed",
  "Pick up bedroom",
  "Clean bathroom counters",
];

// Daily chores: individually assigned (stored in CHORE_ASSIGNMENTS)
const DAILY_CHORES_INDIVIDUAL = [
  "Wash dishes",
  "Unload dishwasher",
  "Clean kitchen countertop",
  "Clean kitchen tabletop",
  "Clean kitchen stovetop",
  "Pick up family room",
];

// Weekly chores by day of week (0=Sun, 1=Mon, ... 6=Sat)
const WEEKLY_CHORES = {
  0: ["Wash bedsheets","Wash towels","Do laundry","Dust bedroom","Vacuum bedroom","Meal prep"],
  1: ["Clean tub","Clean bathroom sink","Clean mirror","Clean toilet","Sweep bathroom","Mop bathroom","Empty trash"],
  2: ["Wipe appliances","Clean cupboard","Clean stove","Clean sink","Vacuum kitchen","Mop kitchen","Empty trash"],
  3: ["Take out trash","Clean desks","Dust workspace","Vacuum workspace","Push in chairs","Organize supplies"],
  4: ["Tidy pantry","Vacuum family room","Vacuum couches","De-clutter closet","Clean under couch","Do laundry"],
  5: ["Pick up mud room","Vacuum hallway","Mop hallway","Clean fridge","De-clutter laundry","Vacuum laundry","Mop laundry"],
  6: ["De-clutter car","Vacuum car","Pick up media room","Vacuum media room","Vacuum couch","Clean under couch","De-clutter closet"],
};

const MONTHLY_CHORES = [
  "Deep clean fridge","Clean out pantry","Replace air filters","Clean walls",
  "Wipe doors, knobs, lightswitches","Dust fans & vents","De-clutter mudroom",
];

const QUARTERLY_CHORES = [
  "Dust blinds","Deep clean oven","Deep clean dishwasher","Deep clean washer/dryer","Clean outdoor vents",
];

const SEMI_ANNUAL_CHORES = [
  "Wash windows","Clean carpet","Refresh & de-clutter decor","Inspect & clean vents","Clean porch","Clean baseboards",
];

const ANNUAL_CHORES = [
  "Clear out storage","Reassess belongings","Replace bulbs","Test smoke alarms",
  "Scrub walls","Clean out freezer","Clean out gutter","Wash curtains",
];

// CHORE_ASSIGNMENTS: { choreLabel: [memberId, ...] }
// Stored in state, edited in Admin
const INIT_CHORE_ASSIGNMENTS = {};

// ── Chore Zones ───────────────────────────────────────────────────────────────
// 6 zones in 3 pairs. Each Sunday the pairs rotate between the girls (3-week cycle).
// A zone's chores keep their usual weekday; the zone OWNER for that week gets them.
const ZONES = [
  { id:"bathroom", name:"Bathroom",                                    short:"Bathroom",          emoji:"🛁", floor:"Upstairs",   pair:0 },
  { id:"kitchen",  name:"Kitchen & Pantry",                            short:"Kitchen & Pantry",  emoji:"🍳", floor:"Downstairs", pair:0 },
  { id:"bedrooms", name:"Bedrooms & Stairs",                           short:"Bedrooms & Stairs", emoji:"🛏️", floor:"Upstairs",   pair:1 },
  { id:"family",   name:"Family & Creative Room",                      short:"Family & Creative", emoji:"🛋️", floor:"Downstairs", pair:1 },
  { id:"media",    name:"Media Room",                                  short:"Media Room",        emoji:"🎬", floor:"Upstairs",   pair:2 },
  { id:"entry",    name:"Entry, Mudroom, Laundry, Porch & Guest Bath", short:"Entry & Laundry",   emoji:"🚪", floor:"Downstairs", pair:2 },
];
const ZONE_GIRLS_DEFAULT = ["bazel", "okrie", "saya"];
const ZONE_EPOCH_UTC_DAYS = Date.UTC(2026, 0, 4) / 86400000; // a Sunday

// Default chore → zone links (matched on the chore name as shown in the app)
const DEFAULT_ZONE_CHORES = {
  bathroom: ["Bath - clean mirror","Bath - clean toilet","Bath - vacuum / mop","Bath - clean counter/sink","Bath - clean tub","Bath - clean baseboards"],
  kitchen:  ["Kitchen - wipe appliances","Kitchen - clean stove","Kitchen - clean sink","Kitchen - vacuum / mop","Kitchen - clean cupboards","Kitchen - wipe backsplash","Kitchen - clean butler countertop","Pantry - Tidy/Wipe","Pantry - tidy","Fridge - empty / wipe down"],
  bedrooms: ["Stairs & Landing - baseboards","Stairs & Landing - vacuum","Bedrooms / Closet - vacuum","Bedrooms / Closet - tidy","Bedrooms - baseboards","Bedrooms - windows","Bedrooms - dust"],
  family:   ["Family Room - vacuum (floor, couch)","Family Room - windows","Family Room - dust","Game Closet - Tidy","Dining Room - windows","Dining Room - baseboards","Office - Vaccum","Office - Dust","Office - baseboards"],
  media:    ["Media room - de-clutter closet","Media room - vacuum (floor, couch)","Media room - tidy"],
  entry:    ["Hallways & Entry - vacuum / mop","Hallways & Entry - wipe down (door, baseboards, dust)","Mud Room - vacuum / mop","Mud Room - tidy / wipe down","Back porch - tidy","Back porch - blow","Guest bath - mirror","Guest bath - toilet","Guest bath - counter / sink","Guest bath - vacuum / mop","Guest bath - baseboards","Laundry - vacuum / mop","Laundry - tidy"],
};
const ZONE_ALIASES = { "Office - Vacuum":"family" }; // in case the "Vaccum" typo gets fixed
// Daily reset chores (Daily (Assign) tab) that follow a zone's owner
const DEFAULT_ZONE_DAILY = { "ZONE - Kitchen":"kitchen", "ZONE - Family":"family", "ZONE - Dining":"family" };
// mode "anyday": a girl's whole zone list shows in her Chores section every day until each chore is done that week.
// mode "scheduled": each zone chore only shows on its usual weekday.
// rainbow true: zone chores must be done to earn a Rainbow Day. false: they show up but don't block it.
// freq: { "chore name": "daily" | "weekly" } — how often each zone chore is done. Weekly chores come from the weekly lists
// and daily ones from the Daily (Assign) list unless overridden here.
const DEFAULT_ZONE_CFG = { enabled:true, offset:0, girls:ZONE_GIRLS_DEFAULT, map:{}, daily:{}, freq:{}, mode:"anyday", rainbow:true };
function buildWeekDone(rows) {
  const m = {};
  (rows || []).forEach(r => { const k = r.task_label + "|" + r.member_id; (m[k] = m[k] || []).push(r.completed_date); });
  return m;
}
// Zone settings to save after a zone chore is renamed (keeps its zone link and its daily/weekly choice)
function zoneCfgAfterRename(cfg, kind, newLabel, zoneId, freq) {
  const f = { ...(cfg.freq || {}), [newLabel]: freq };
  return kind === "daily"
    ? { daily: { ...(cfg.daily || {}), [newLabel]: zoneId }, freq: f }
    : { map:   { ...(cfg.map   || {}), [newLabel]: zoneId }, freq: f };
}
// Valid zone id for a chore name, or null
function zoneIdFor(zl, kind, label) {
  if (!zl) return null;
  const z = (kind === "daily" ? zl.daily : zl.weekly).get(normChore(label));
  return ZONES.some(zz => zz.id === z) ? z : null;
}
// Edit the stored chore list (same rename / hide / custom scheme the Chores tab uses)
function ccRename(cc, key, base, oldLabel, newLabel) {
  const trimmed = (newLabel || "").trim();
  if (!trimmed || trimmed === oldLabel) return cc;
  const custom = cc[key] || [];
  const renames = cc._renames || {};
  const idx = custom.indexOf(oldLabel);
  if (idx >= 0) return { ...cc, [key]: custom.map((c, i) => i === idx ? trimmed : c) };
  const ent = Object.entries(renames).find(([k, v]) => k.startsWith(key + "|") && v === oldLabel);
  if (ent) return { ...cc, _renames: { ...renames, [ent[0]]: trimmed } };
  return { ...cc, _renames: { ...renames, [key + "|" + oldLabel]: trimmed } };
}
function ccDelete(cc, key, base, label) {
  const custom = cc[key] || [];
  const renames = cc._renames || {};
  const next = { ...cc };
  if (custom.includes(label)) next[key] = custom.filter(c => c !== label);
  const ent = Object.entries(renames).find(([k, v]) => k.startsWith(key + "|") && v === label);
  if (ent) {
    const nr = { ...renames }; delete nr[ent[0]];
    next._renames = nr;
    next._hidden = [...(cc._hidden || []), ent[0]];
  } else if (base.includes(label)) {
    next._hidden = [...(cc._hidden || []), key + "|" + label];
  }
  return next;
}
function ccAdd(cc, key, label) {
  const trimmed = (label || "").trim();
  if (!trimmed) return cc;
  const custom = cc[key] || [];
  const next = { ...cc, _hidden: (cc._hidden || []).filter(h => h !== key + "|" + trimmed) };
  if (!custom.includes(trimmed)) next[key] = [...custom, trimmed];
  return next;
}
function ymd(d) { return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; }

function normChore(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }

// Same rename/hide/custom logic the Chores tab uses, as a reusable function
function resolveChoreList(base, key, cc) {
  cc = cc || {};
  const renames = cc._renames || {};
  const hidden  = new Set(cc._hidden || []);
  const custom  = cc[key] || [];
  const renamedOrig = Object.keys(renames).filter(k => k.startsWith(key+"|")).map(k => k.slice((key+"|").length));
  const resolved = base
    .filter(c => !renamedOrig.includes(c) && !hidden.has(key+"|"+c))
    .concat(renamedOrig.filter(c => !hidden.has(key+"|"+c)).map(c => renames[key+"|"+c]));
  const seen = new Set(resolved);
  return [...resolved, ...custom.filter(c => !hidden.has(key+"|"+c) && !seen.has(c))];
}

const _zoneLookupCache = new WeakMap();
function getZoneLookup(cfg) {
  let hit = _zoneLookupCache.get(cfg);
  if (hit) return hit;
  const weekly = new Map(), daily = new Map(), freq = new Map();
  Object.entries(DEFAULT_ZONE_CHORES).forEach(([z, list]) => list.forEach(l => weekly.set(normChore(l), z)));
  Object.entries(ZONE_ALIASES).forEach(([l, z]) => weekly.set(normChore(l), z));
  Object.entries(DEFAULT_ZONE_DAILY).forEach(([l, z]) => daily.set(normChore(l), z));
  Object.entries(cfg.map   || {}).forEach(([l, z]) => { const n = normChore(l); if (!z || z === "none") weekly.delete(n); else weekly.set(n, z); });
  Object.entries(cfg.daily || {}).forEach(([l, z]) => { const n = normChore(l); if (!z || z === "none") daily.delete(n);  else daily.set(n, z);  });
  Object.entries(cfg.freq || {}).forEach(([l, f]) => { if (f === "daily" || f === "weekly") freq.set(normChore(l), f); });
  hit = { weekly, daily, freq };
  _zoneLookupCache.set(cfg, hit);
  return hit;
}

// Weeks run Sunday → Saturday. Index counts weeks since a fixed Sunday.
function zoneWeekIndex(date) {
  const sun = new Date(date.getFullYear(), date.getMonth(), date.getDate() - date.getDay());
  const utcDays = Date.UTC(sun.getFullYear(), sun.getMonth(), sun.getDate()) / 86400000;
  return Math.round((utcDays - ZONE_EPOCH_UTC_DAYS) / 7);
}
function zonePairForGirl(girlIdx, date, cfg) {
  const n = zoneWeekIndex(date) + girlIdx + ((cfg && cfg.offset) || 0);
  return ((n % 3) + 3) % 3;
}
function zoneOwner(zoneId, date, cfg) {
  const zone = ZONES.find(z => z.id === zoneId);
  if (!zone) return null;
  const girls = (cfg && cfg.girls && cfg.girls.length === 3) ? cfg.girls : ZONE_GIRLS_DEFAULT;
  for (let gi = 0; gi < girls.length; gi++) {
    if (zonePairForGirl(gi, date, cfg) === zone.pair) return girls[gi];
  }
  return null;
}

// Helper: get chores for a specific date
function getChoresForDate(date, choreAssignments, customChores, zoneCfg, weekDone) {
  const dow = date.getDay();
  const cc = customChores || {};
  const renames = cc._renames || {};
  const hidden  = new Set(cc._hidden  || []);

  function resolveList(base, key) {
    const custom = cc[key] || [];
    const renamedOrig = Object.keys(renames).filter(k => k.startsWith(key+"|")).map(k => k.slice((key+"|").length));
    const resolved = base
      .filter(c => !renamedOrig.includes(c) && !hidden.has(key+"|"+c))
      .concat(renamedOrig.filter(c => !hidden.has(key+"|"+c)).map(c => renames[key+"|"+c]));
    const seen = new Set(resolved);
    return [...resolved, ...custom.filter(c => !hidden.has(key+"|"+c) && !seen.has(c))];
  }

  // Is it the 1st Thursday of the month?
  function isFirstThursday(d) {
    return d.getDay() === 4 && d.getDate() <= 7;
  }
  // Is it the 1st Thursday of a quarter? (Jan, Apr, Jul, Oct)
  function isFirstThursdayOfQuarter(d) {
    return isFirstThursday(d) && [0,3,6,9].includes(d.getMonth());
  }
  // Is it the 1st Thursday of semi-annual? (Jan, Jul)
  function isFirstThursdayOfSemiAnnual(d) {
    return isFirstThursday(d) && [0,6].includes(d.getMonth());
  }
  // Is it Jan 1st Thursday (annual)?
  function isFirstThursdayOfYear(d) {
    return isFirstThursday(d) && d.getMonth() === 0;
  }

  let allChores = [];

  // Always add daily-all chores
  DAILY_CHORES_ALL.forEach(c => allChores.push({ label:c, assignedTo:"all", freq:"daily" }));

  // Zone chores go to this week's zone owner; everything else uses the manual assignment
  const zcfg = zoneCfg || DEFAULT_ZONE_CFG;
  const zl = zcfg.enabled === false ? null : getZoneLookup(zcfg);
  const anyDay = !!zl && zcfg.mode !== "scheduled";

  // Every chore that belongs to a zone (from both stored lists). Each one is either "daily" or "weekly".
  const zoneList = [];
  if (zl) {
    const seenZ = new Set();
    for (let d = 0; d < 7; d++) {
      resolveList(WEEKLY_CHORES[d] || [], `weekly_${d}`).forEach(c => {
        const z = zoneIdFor(zl, "weekly", c);
        if (!z || seenZ.has(c)) return;
        seenZ.add(c);
        zoneList.push({ label:c, z, d, f: zl.freq.get(normChore(c)) || "weekly" });
      });
    }
    resolveList(DAILY_CHORES_INDIVIDUAL, "daily_ind").forEach(c => {
      const z = zoneIdFor(zl, "daily", c);
      if (!z || seenZ.has(c)) return;
      seenZ.add(c);
      zoneList.push({ label:c, z, d:null, f: zl.freq.get(normChore(c)) || "daily" });
    });
  }
  const inZone = new Set(zoneList.map(x => x.label));

  // Chores outside the zones: manual assignment, exactly as before
  resolveList(WEEKLY_CHORES[dow] || [], `weekly_${dow}`).forEach(c => {
    if (inZone.has(c)) return;
    allChores.push({ label:c, assignedTo: choreAssignments[c] || [], freq:"weekly" });
  });
  resolveList(DAILY_CHORES_INDIVIDUAL, "daily_ind").forEach(c => {
    if (inZone.has(c)) return;
    allChores.push({ label:c, assignedTo: choreAssignments[c] || [], freq:"daily" });
  });

  // Zone chores go to the zone owner:
  //   daily  → every day, resets each day
  //   weekly → "usual day" mode: only on its usual weekday
  //            "any day" mode:   every day until it's been done that week (weekDone = { "label|memberId": [dates done this week] })
  //            (a weekly chore with no usual day, e.g. one moved over from the Daily list, always works any-day)
  if (zoneList.length) {
    const dStr = ymd(date);
    const todayStr = ymd(getMountainToday());
    const wStr = ymd(new Date(date.getFullYear(), date.getMonth(), date.getDate() - date.getDay()));
    const dayRank = x => x.d == null ? 7 : (x.d + 6) % 7;
    const zoneRank = x => ZONES.findIndex(zz => zz.id === x.z);
    zoneList.slice().sort((p, q) => (zoneRank(p) - zoneRank(q)) || (dayRank(p) - dayRank(q))).forEach(({ label, z, d, f }) => {
      const owner = zoneOwner(z, date, zcfg);
      if (!owner) return;
      if (f === "daily") { allChores.push({ label, assignedTo:[owner], freq:"daily", zoneTag:z }); return; }
      if (!anyDay && d != null) {
        if (d === dow) allChores.push({ label, assignedTo:[owner], freq:"weekly", zoneTag:z });
        return;
      }
      const dates = ((weekDone || {})[label + "|" + owner] || []).filter(x => x >= wStr);
      // Past days: only what was actually done that day. Today/future: hide once done on an earlier day.
      const visible = dStr < todayStr ? dates.includes(dStr) : !dates.some(x => x < dStr);
      if (visible) allChores.push({ label, assignedTo:[owner], zone:z, zoneTag:z, freq:"weekly", rainbowExempt: zcfg.rainbow === false });
    });
  }

  if (isFirstThursday(date))           resolveList(MONTHLY_CHORES,     "monthly"    ).forEach(c => allChores.push({ label:c, assignedTo: choreAssignments[c] || [], freq:"monthly"     }));
  if (isFirstThursdayOfQuarter(date))  resolveList(QUARTERLY_CHORES,   "quarterly"  ).forEach(c => allChores.push({ label:c, assignedTo: choreAssignments[c] || [], freq:"quarterly"   }));
  if (isFirstThursdayOfSemiAnnual(date)) resolveList(SEMI_ANNUAL_CHORES,"semi_annual").forEach(c => allChores.push({ label:c, assignedTo: choreAssignments[c] || [], freq:"semi-annual" }));
  if (isFirstThursdayOfYear(date))     resolveList(ANNUAL_CHORES,      "annual"     ).forEach(c => allChores.push({ label:c, assignedTo: choreAssignments[c] || [], freq:"annual"      }));

  return allChores;
}

// Build contribute tasks for each member on a given date
function getContributeTasksForMember(memberId, date, choreAssignments, customChores, zoneCfg, weekDone) {
  const allChores = getChoresForDate(date, choreAssignments, customChores, zoneCfg, weekDone);
  return allChores
    .filter(c => c.assignedTo === "all" || (Array.isArray(c.assignedTo) && c.assignedTo.includes(memberId)))
    .map((c, i) => ({ id: i+1, label: c.label, done: false, freq: c.freq || "daily", zone: c.zone, zoneTag: c.zoneTag, rainbowExempt: c.rainbowExempt }));
}



// Use real current date in Mountain Time
function getMountainToday() {
  const now = new Date();
  const mt = new Date(now.toLocaleString('en-US', { timeZone: 'America/Denver' }));
  return new Date(mt.getFullYear(), mt.getMonth(), mt.getDate());
}
const TODAY_DATE = getMountainToday();
const DAYS_SHORT  = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
const MONTHS      = ["January","February","March","April","May","June","July","August","September","October","November","December"];

function getWeekDates(anchor) {
  const d = new Date(anchor);
  const monday = new Date(d);
  monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return Array.from({ length:7 }, (_, i) => { const dd=new Date(monday); dd.setDate(monday.getDate()+i); return dd; });
}

function sectionDone(tasks, secId) {
  const items = tasks[secId] || [];
  return items.length > 0 && items.every(t => t.done);
}
function allSectionsDone(tasks) {
  const coreItems = CORE_SECTIONS.map(id => tasks[id] || []);
  const hasAny = coreItems.some(items => items.length > 0);
  return hasAny && CORE_SECTIONS.every(id => {
    const items = tasks[id] || [];
    return items.length === 0 || sectionDone(tasks, id);
  });
}

function stripeStyle(colors) {
  if (colors.length < 2) return { background: colors[0] + "DD" };
  const size = 12;
  const sw = size / colors.length;
  const stops = colors.map((c,i) => `${c} ${(i*sw/size*100).toFixed(1)}%, ${c} ${((i+1)*sw/size*100).toFixed(1)}%`).join(", ");
  return { background: `repeating-linear-gradient(45deg, ${stops})` };
}


// ── Admin editor for the weekend profile ──────────────────────────────────────
function WeekendProfileAdmin({ days, setDays }) {
  const [draft, setDraft] = useState(() => JSON.parse(JSON.stringify(days)));
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  useEffect(() => { setDraft(JSON.parse(JSON.stringify(days))); }, [days]);
  if (!weekendProfileActive()) return null;
  const dayLabel = (d) => { const [y, m, da] = d.date.split("-").map(Number); const dt = new Date(y, m-1, da); return `${DAY_NAMES[dt.getDay()]} ${MONTHS[m-1]} ${da}`; };
  const upd = (di, ei, patch) => setDraft(dr => dr.map((d, i) => i !== di ? d : { ...d, events: d.events.map((e, j) => j !== ei ? e : { ...e, ...patch }) }));
  const del = (di, ei) => setDraft(dr => dr.map((d, i) => i !== di ? d : { ...d, events: d.events.filter((_, j) => j !== ei) }));
  const add = (di) => setDraft(dr => dr.map((d, i) => i !== di ? d : { ...d, events: [...d.events, { title: "New event", startH: 12, dur: 1 }] }));
  async function save() {
    setSaving(true); setMsg("");
    try {
      await SB.upsertSetting("weekend_profile", JSON.stringify(draft));
      setDays(draft); setMsg("✓ Saved");
      setTimeout(() => setMsg(""), 3000);
    } catch (e) { setMsg("Couldn't save: " + (e && e.message ? e.message : e)); }
    setSaving(false);
  }
  const sel = { padding:"8px 6px", borderRadius:8, border:`2px solid ${T.border}`, fontFamily:"'Fredoka',sans-serif", fontSize:13, background:T.white };
  return (
    <div style={{ background:T.white, borderRadius:16, border:`2px solid ${T.border}`, padding:"18px 20px", marginBottom:24 }}>
      <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:12 }}>
        <span style={{ fontSize:20 }}>{WEEKEND_PROFILE.emoji}</span>
        <div>
          <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:16, fontWeight:700, color:T.text }}>{WEEKEND_PROFILE.name}</div>
          <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:12, color:T.muted }}>Edit names and times, add or remove events, then tap Save. Shows on the Calendar tab until Sunday.</div>
        </div>
      </div>
      {draft.map((d, di) => (
        <div key={d.date} style={{ marginBottom:14 }}>
          <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:14, fontWeight:700, color:WEEKEND_PROFILE.color, marginBottom:6 }}>{dayLabel(d)}</div>
          {d.events.map((e, ei) => (
            <div key={ei} style={{ display:"flex", flexWrap:"wrap", gap:6, alignItems:"center", marginBottom:6 }}>
              <input value={e.title} onChange={ev => upd(di, ei, { title: ev.target.value })} style={{ ...sel, flex:"1 1 160px", minWidth:140 }} />
              <select value={e.startH} onChange={ev => upd(di, ei, { startH: parseFloat(ev.target.value) })} style={sel}>
                {(TIME_SLOTS.includes(e.startH) ? TIME_SLOTS : [...TIME_SLOTS, e.startH].sort((a, b) => a - b)).map(h => <option key={h} value={h}>{fmtClock(h)}</option>)}
              </select>
              <select value={e.dur} onChange={ev => upd(di, ei, { dur: parseFloat(ev.target.value) })} style={sel}>
                {(DUR_OPTIONS.includes(e.dur) ? DUR_OPTIONS : [...DUR_OPTIONS, e.dur].sort((a, b) => a - b)).map(x => <option key={x} value={x}>{fmtDur(x)}</option>)}
              </select>
              <button onClick={() => del(di, ei)} style={{ width:34, height:34, borderRadius:17, border:"none", background:"#F3D9D9", color:"#C0392B", fontSize:16, cursor:"pointer" }}>×</button>
            </div>
          ))}
          <button onClick={() => add(di)} style={{ padding:"6px 12px", borderRadius:99, border:`2px dashed ${T.border}`, background:"transparent", fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:600, color:T.sub, cursor:"pointer" }}>＋ Add event</button>
        </div>
      ))}
      <div style={{ display:"flex", alignItems:"center", gap:12 }}>
        <button onClick={save} disabled={saving} style={{ padding:"12px 24px", borderRadius:12, background:"#1A2F4B", color:"#fff", border:"none", fontFamily:"'Fredoka',sans-serif", fontSize:14, fontWeight:700, cursor:"pointer" }}>{saving ? "Saving…" : "Save weekend schedule"}</button>
        {msg && <span style={{ fontFamily:"'Nunito',sans-serif", fontSize:13, color: msg.startsWith("✓") ? "#2D7A56" : "#C0392B" }}>{msg}</span>}
      </div>
    </div>
  );
}

// ── Screensaver photo admin ───────────────────────────────────────────────────
const MAX_SS_PHOTOS = 6;
function resizeImageFile(file, maxDim = 1280, quality = 0.72) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read file"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Not a valid image"));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL("image/jpeg", quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function ScreensaverPhotosAdmin({ photos, setPhotos }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function persist(list) {
    setPhotos(list);
    try { await SB.upsertSetting("screensaver_photos", JSON.stringify(list)); setErr(""); }
    catch (e) { setErr("Couldn't save: " + (e && e.message ? e.message : e)); }
  }
  async function onPick(e) {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    setBusy(true); setErr("");
    try {
      const room = MAX_SS_PHOTOS - photos.length;
      const out = [];
      for (const f of files.slice(0, Math.max(0, room))) out.push(await resizeImageFile(f));
      if (files.length > room) setErr(`Only ${MAX_SS_PHOTOS} photos allowed — extra ones were skipped.`);
      if (out.length) await persist([...photos, ...out]);
    } catch (x) { setErr(x.message); }
    setBusy(false);
  }
  return (
    <div style={{ background:T.white, borderRadius:16, border:`2px solid ${T.border}`, padding:"18px 20px", marginBottom:24 }}>
      <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:12 }}>
        <span style={{ fontSize:20 }}>🖼️</span>
        <div>
          <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:16, fontWeight:700, color:T.text }}>Screensaver Photos</div>
          <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:12, color:T.muted }}>Up to {MAX_SS_PHOTOS} photos. One photo stays put; more than one rotates every 30 seconds. The message shows on top.</div>
        </div>
      </div>
      <div style={{ display:"flex", flexWrap:"wrap", gap:10, marginBottom:12 }}>
        {photos.map((p, i) => (
          <div key={i} style={{ position:"relative", width:110, height:80, borderRadius:10, overflow:"hidden", border:`2px solid ${T.border}` }}>
            <img src={p} alt="" style={{ width:"100%", height:"100%", objectFit:"cover" }} />
            <button onClick={() => persist(photos.filter((_, j) => j !== i))}
              style={{ position:"absolute", top:3, right:3, width:24, height:24, borderRadius:12, border:"none", background:"rgba(0,0,0,0.65)", color:"#fff", fontSize:14, cursor:"pointer", lineHeight:"24px", padding:0 }}>×</button>
          </div>
        ))}
        {photos.length === 0 && <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:13, color:T.muted }}>No photos yet — the starry night background is used.</div>}
      </div>
      {photos.length < MAX_SS_PHOTOS && (
        <label style={{ display:"inline-block", padding:"12px 20px", borderRadius:12, background:"#1A2F4B", color:"#fff", fontFamily:"'Fredoka',sans-serif", fontSize:14, fontWeight:700, cursor:"pointer" }}>
          {busy ? "Adding…" : "＋ Add photos"}
          <input type="file" accept="image/*" multiple onChange={onPick} disabled={busy} style={{ display:"none" }} />
        </label>
      )}
      {err && <div style={{ marginTop:10, fontFamily:"'Nunito',sans-serif", fontSize:13, color:"#C0392B" }}>{err}</div>}
    </div>
  );
}

// ── Screensaver ───────────────────────────────────────────────────────────────
// Replace this URL with your family photo. Upload to any public image host
// (Google Photos shared link, Dropbox, Imgur, etc.) and paste the direct image URL here.
const FAMILY_PHOTO_URL = ""; // <-- paste your photo URL here
const SCREENSAVER_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes

function Screensaver({ onDismiss, message, photos }) {
  const [time, setTime] = useState(new Date());
  const [photoIdx, setPhotoIdx] = useState(0);
  const photoList = (photos && photos.length) ? photos : (FAMILY_PHOTO_URL ? [FAMILY_PHOTO_URL] : []);
  const photoCount = photoList.length;
  useEffect(() => {
    if (photoCount < 2) return;
    const id = setInterval(() => setPhotoIdx(i => (i + 1) % photoCount), 30000);
    return () => clearInterval(id);
  }, [photoCount]);
  const curPhoto = photoCount ? photoList[photoIdx % photoCount] : "";

  useEffect(() => {
    const interval = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(interval);
  }, []);

  const timeStr = time.toLocaleTimeString("en-US", {
    hour: "numeric", minute: "2-digit", timeZone: "America/Denver"
  });
  const dateStr = time.toLocaleDateString("en-US", {
    weekday: "long", month: "long", day: "numeric", timeZone: "America/Denver"
  });

  return (
    <div
      onClick={onDismiss}
      onTouchStart={onDismiss}
      style={{
        position: "fixed", inset: 0, zIndex: 9999,
        background: "#000",
        display: "flex", flexDirection: "column",
        alignItems: "center", justifyContent: "space-between",
        cursor: "pointer", userSelect: "none",
        padding: "60px 40px 50px",
      }}
    >
      {/* Background */}
      {curPhoto ? (
        <div style={{
          position: "absolute", inset: 0,
          backgroundImage: `url("${curPhoto}")`, transition: "background-image 1s",
          backgroundSize: "cover", backgroundPosition: "center",
          filter: "brightness(0.45)",
        }} />
      ) : (
        <div style={{ position: "absolute", inset: 0, background: "linear-gradient(160deg, #0F1E30 0%, #1A2F4B 100%)" }}>
          {Array.from({length: 50}).map((_, i) => (
            <div key={i} style={{
              position: "absolute",
              top: `${Math.sin(i * 37.5) * 50 + 50}%`,
              left: `${Math.sin(i * 23.7) * 50 + 50}%`,
              width: i % 5 === 0 ? 3 : 1.5, height: i % 5 === 0 ? 3 : 1.5,
              background: "#fff", borderRadius: "50%",
              opacity: 0.2 + (i % 4) * 0.12,
            }} />
          ))}
        </div>
      )}

      {/* TOP — Family name */}
      <div style={{ position: "relative", zIndex: 1, textAlign: "center" }}>
        <div style={{
          fontFamily: "'Fredoka',sans-serif", fontSize: 26, fontWeight: 600,
          color: "rgba(255,255,255,0.65)", letterSpacing: 5, textTransform: "uppercase",
        }}>
          The Erickson Family
        </div>
      </div>

      {/* MIDDLE — Dynamic daily message */}
      <div style={{ position: "relative", zIndex: 1, textAlign: "center", maxWidth: 800, padding: "0 20px" }}>
        {message ? (
          <div style={{
            fontFamily: "'Fredoka',sans-serif", fontSize: 48, fontWeight: 600,
            color: "#fff", lineHeight: 1.3,
            textShadow: "0 2px 20px rgba(0,0,0,0.6)",
          }}>
            {message}
          </div>
        ) : (
          <div style={{ height: 60 }} />
        )}
      </div>

      {/* BOTTOM — Clock + Date + tap hint */}
      <div style={{ position: "relative", zIndex: 1, textAlign: "center" }}>
        <div style={{
          fontFamily: "'Fredoka',sans-serif", fontSize: 80, fontWeight: 700,
          color: "#fff", lineHeight: 1, letterSpacing: -1,
          textShadow: "0 4px 30px rgba(0,0,0,0.5)",
        }}>
          {timeStr}
        </div>
        <div style={{
          fontFamily: "'Fredoka',sans-serif", fontSize: 24, fontWeight: 500,
          color: "rgba(255,255,255,0.7)", marginTop: 8, letterSpacing: 1,
        }}>
          {dateStr}
        </div>
        <div style={{
          marginTop: 24, fontFamily: "'Nunito',sans-serif", fontSize: 13,
          color: "rgba(255,255,255,0.3)", letterSpacing: 1,
        }}>
          Tap anywhere to continue
        </div>
      </div>
    </div>
  );
}


function WeekPage({ family, tasks: dbTasks, choreAssignments, customChores, allCompletions, zoneCfg }) {
  const today = getMountainToday();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`;
  const kids = family.filter(m => m.defaultOn);
  const [activeMemberId, setActiveMemberId] = useState(kids[0]?.id || family[0]?.id);
  const activeMember = family.find(m => m.id === activeMemberId) || family[0];

  const weekDays = (() => {
    const days = [];
    const mon = new Date(today);
    mon.setDate(today.getDate() - ((today.getDay() + 6) % 7));
    for (let i = 0; i < 7; i++) { const d = new Date(mon); d.setDate(mon.getDate() + i); days.push(d); }
    return days;
  })();

  const [completionsByDate, setCompletionsByDate] = useState({});
  const weekDone = {};
  Object.entries(completionsByDate).forEach(([dStr, m]) => Object.keys(m).forEach(k => { (weekDone[k] = weekDone[k] || []).push(dStr); }));

  useEffect(() => {
    async function loadWeek() {
      const map = {};
      await Promise.all(weekDays.map(async d => {
        const dStr = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
        const rows = await SB.getCompletions(dStr).catch(() => []);
        map[dStr] = {};
        (rows||[]).forEach(r => { map[dStr][r.task_label + "|" + r.member_id] = true; });
      }));
      setCompletionsByDate(map);
    }
    loadWeek();
  }, [activeMemberId]);

  async function toggleTask(label, dateStr) {
    const key = label + "|" + activeMemberId;
    const isDone = !!(completionsByDate[dateStr] && completionsByDate[dateStr][key]);
    if (isDone) {
      await SB.deleteCompletion(label, activeMemberId, dateStr);
      setCompletionsByDate(prev => { const next={...prev,[dateStr]:{...prev[dateStr]}}; delete next[dateStr][key]; return next; });
    } else {
      await SB.addCompletion(label, activeMemberId, dateStr);
      setCompletionsByDate(prev => ({ ...prev, [dateStr]: { ...(prev[dateStr]||{}), [key]: true } }));
    }
  }

  function getTasksForDate(date) {
    const dateStr = `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
    const dbMemberTasks = dbTasks[activeMemberId] || {};
    // Zone chores live in "today" until they're done; keep the other days' columns uncluttered
    const choreTasks = getContributeTasksForMember(activeMemberId, date, choreAssignments, customChores, zoneCfg, weekDone)
      .filter(t => !t.zone || dateStr === todayStr);
    function filterByDate(list) {
      return (list||[]).filter(t => {
        if (!t.recurrence || t.recurrence === "daily") return true;
        if (t.recurrence === "weekly") return (t.dows||[]).includes(date.getDay());
        if (t.recurrence === "once") return t.specificDate === dateStr;
        return true;
      });
    }
    return {
      learn:      filterByDate(dbMemberTasks.learn),
      exercise:   filterByDate(dbMemberTasks.exercise),
      contribute: choreTasks.length > 0 ? choreTasks : filterByDate(dbMemberTasks.contribute),
      goals:      filterByDate(dbMemberTasks.goals),
      bonus:      filterByDate(dbMemberTasks.bonus),
      open:       dbMemberTasks.open || [],
    };
  }

  const DAY_LABELS = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
  const MONTH_LABELS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

  return (
    <div style={{ display:"flex", flexDirection:"column", height:`calc(100vh - ${T.navH}px - 50px)`, marginTop:"50px", overflow:"hidden", fontFamily:"'Fredoka',sans-serif" }}>
      <div style={{ borderBottom:`2px solid ${T.border}`, padding:"10px 14px 10px", flexShrink:0, background:T.white }}>
        <div style={{ fontSize:22, fontWeight:700, color:T.text, marginBottom:8 }}>📋 Week View</div>
        <div style={{ display:"flex", gap:6, overflowX:"auto" }}>
          {kids.map(m => {
            const on = m.id === activeMemberId;
            return (
              <button key={m.id} onClick={() => setActiveMemberId(m.id)}
                style={{ display:"flex", alignItems:"center", gap:5, padding:"6px 14px", borderRadius:99, flexShrink:0, cursor:"pointer", transition:"all 0.15s",
                  background: on ? m.color : T.stone, border: on ? `2px solid ${m.color}` : "2px solid transparent", color: on ? "#fff" : T.muted }}>
                <span style={{ fontSize:14 }}>{m.emoji}</span>
                <span style={{ fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:700 }}>{m.name}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div style={{ flex:1, display:"flex", overflowX:"auto", overflowY:"hidden", WebkitOverflowScrolling:"touch", touchAction:"pan-x", alignItems:"stretch" }}>
        {weekDays.map(date => {
          const dStr = `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
          const isToday = dStr === todayStr;
          const isPast  = dStr < todayStr;
          const dayTasks = getTasksForDate(date);
          const dayCompletions = completionsByDate[dStr] || {};
          const allSections = SECTIONS.filter(sec => (dayTasks[sec.id]||[]).length > 0);
          const outstandingCount = allSections.reduce((sum, sec) => sum + (dayTasks[sec.id]||[]).filter(t => !dayCompletions[t.label+"|"+activeMemberId]).length, 0);
          const allDone = allSections.length > 0 && outstandingCount === 0;
          return (
            <div key={dStr} style={{ minWidth:200, maxWidth:240, flex:"0 0 200px", display:"flex", flexDirection:"column", borderRight:`2px solid ${T.border}`, background: isToday ? `${activeMember.color}0A` : isPast ? "#FAFAF8" : T.bg }}>
              <div style={{ padding:"10px 10px 8px", flexShrink:0, position:"sticky", top:0, zIndex:5, background: isToday ? activeMember.color : isPast ? T.stone : T.white, borderBottom:`2px solid ${isToday ? activeMember.color : T.border}` }}>
                <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:16, fontWeight:700, color: isToday ? "#fff" : isPast ? T.muted : T.text }}>{DAY_LABELS[date.getDay()]}</div>
                <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:11, color: isToday ? "rgba(255,255,255,0.8)" : T.muted }}>{MONTH_LABELS[date.getMonth()]} {date.getDate()}</div>
                {allSections.length > 0 && (
                  <div style={{ marginTop:5, fontFamily:"'Nunito',sans-serif", fontSize:10, fontWeight:700, color: isToday ? "rgba(255,255,255,0.85)" : allDone ? "#2D7A56" : T.muted }}>
                    {allDone ? "✅ All done!" : `${outstandingCount} left`}
                  </div>
                )}
              </div>
              <div style={{ flex:1, overflowY:"auto", padding:"8px 8px 12px", WebkitOverflowScrolling:"touch" }}>
                {allSections.length === 0 && <div style={{ padding:"20px 8px", textAlign:"center", color:T.muted, fontFamily:"'Nunito',sans-serif", fontSize:11 }}>No tasks</div>}
                {SECTIONS.map(sec => {
                  const allItems = dayTasks[sec.id] || [];
                  if (allItems.length === 0) return null;
                  const outstanding = allItems.filter(t => !dayCompletions[t.label+"|"+activeMemberId]);
                  if (outstanding.length === 0) return null;
                  return (
                    <div key={sec.id} style={{ marginBottom:8 }}>
                      <div style={{ borderRadius:"10px 10px 0 0", padding:"6px 8px 4px", background:T.white, border:`2px solid ${T.border}`, borderBottom:"none", display:"flex", alignItems:"center", gap:5 }}>
                        <span style={{ fontSize:14 }}>{sec.icon}</span>
                        <span style={{ fontFamily:"'Fredoka',sans-serif", fontWeight:700, fontSize:12, color:T.text, flex:1 }}>{sec.label}</span>
                        <span style={{ fontFamily:"'Nunito',sans-serif", fontSize:9, fontWeight:700, color:sec.color }}>{outstanding.length} left</span>
                      </div>
                      <div style={{ background:T.white, border:`2px solid ${T.border}`, borderTop:"none", borderRadius:"0 0 10px 10px", padding:"4px 6px 6px" }}>
                        {outstanding.map(task => (
                          <div key={task.label} onClick={() => toggleTask(task.label, dStr)}
                            style={{ display:"flex", alignItems:"center", gap:6, padding:"6px 6px", borderRadius:8, marginTop:3, cursor:"pointer" }}>
                            <div style={{ width:18, height:18, borderRadius:"50%", flexShrink:0, border:`2px solid ${sec.color}`, background:"transparent", display:"flex", alignItems:"center", justifyContent:"center" }} />
                            <span style={{ flex:1, fontFamily:"'Nunito',sans-serif", fontSize:11, fontWeight:600, color:T.text, lineHeight:1.3 }}>{task.label}</span>
                            {task.bonusPoints > 0 && <span style={{ fontFamily:"'Fredoka',sans-serif", fontSize:10, fontWeight:700, color:"#92700A", background:"#FFFBE6", borderRadius:99, padding:"1px 5px", flexShrink:0 }}>+{task.bonusPoints}pt</span>}
                          </div>
                        ))}
                        {isPast && <div style={{ textAlign:"center", padding:"3px 0 1px", fontFamily:"'Nunito',sans-serif", fontSize:9, color:T.muted, fontStyle:"italic" }}>No points for late tasks</div>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}


function ChecklistAlert({ type, family, tasks, choreAssignments, customChores, completions, onDismiss, zoneCfg }) {
  const [pulse, setPulse] = useState(true);
  const [liveComp, setLiveComp] = useState(null);
  const [liveWeek, setLiveWeek] = useState({});
  useEffect(() => {
    if (type !== "2pm") return;
    const t = getMountainToday();
    const s = `${t.getFullYear()}-${String(t.getMonth()+1).padStart(2,"0")}-${String(t.getDate()).padStart(2,"0")}`;
    SB.getCompletions(s).then(rows => {
      const m = {};
      (rows || []).forEach(r => { m[r.task_label + "|" + r.member_id] = true; });
      setLiveComp(m);
    }).catch(() => {});
    const sun = new Date(t.getFullYear(), t.getMonth(), t.getDate() - t.getDay());
    SB.getCompletionsRange(ymd(sun), s).then(rows => setLiveWeek(buildWeekDone(rows))).catch(() => {});
  }, [type]);
  const comp = completions || liveComp;
  useEffect(() => { const i=setInterval(()=>setPulse(p=>!p),type==="2pm"?800:1200); return ()=>clearInterval(i); }, [type]);
  useEffect(() => {
    if (type==="130pm"){const t=setTimeout(onDismiss,300000);return ()=>clearTimeout(t);}
    if (type==="150pm"){const t=setTimeout(onDismiss,60000);return ()=>clearTimeout(t);}
  }, [type,onDismiss]);
  const config = {
    "130pm":{ bg:"linear-gradient(160deg,#1a3a5c 0%,#0f2240 100%)", accent:"#FFB347", emoji:"⏰", headline:"It's 1:30 PM", sub:"Time to wrap up School, Chores, Exercise, and Goals.", detail:"Everything gets checked off at 2:00 PM." },
    "150pm":{ bg:"linear-gradient(160deg,#7c2d12 0%,#431407 100%)", accent:"#FCA5A5", emoji:"🔔", headline:"10 Minutes!", sub:"Last chance to finish up!", detail:"Check-off time is at 2:00 PM." },
    "2pm":  { bg:"linear-gradient(160deg,#1a0a2e 0%,#2d1254 100%)", accent:"#C084FC", emoji:"✅", headline:"Check-Off Time!", sub:"2:00 PM — time to check everything off.", detail:"Tap anywhere to dismiss." },
    "payday":{ bg:"linear-gradient(160deg,#14532d 0%,#065f46 100%)", accent:"#4ade80", emoji:"💰", headline:"Pay Day! 💸", sub:"Time to pay the girls for the week!", detail:"Tap anywhere to dismiss." },
  }[type]||{};
  function getMemberStatus(member) {
    const today=getMountainToday();
    const memberTasks=tasks[member.id]||{};
    const choreTasks=getContributeTasksForMember(member.id,today,choreAssignments,customChores,zoneCfg,liveWeek);
    return [{label:"School",items:memberTasks.learn||[]},{label:"Exercise",items:memberTasks.exercise||[]},{label:"Chores",items:choreTasks},{label:"Goals",items:memberTasks.goals||[]}]
      .map(sec=>{if(!sec.items.length)return null;const allDone=sec.items.filter(t=>!t.rainbowExempt).every(t=>comp&&comp[t.label+"|"+member.id]);return {...sec,allDone};}).filter(Boolean);
  }
  const kids=family.filter(m=>m.defaultOn);
  return (
    <div onClick={onDismiss} onTouchStart={onDismiss} style={{position:"fixed",inset:0,zIndex:9998,background:config.bg,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",cursor:"pointer",userSelect:"none",padding:"40px 32px"}}>
      <div style={{position:"absolute",inset:0,zIndex:0,pointerEvents:"none",boxShadow:pulse?`inset 0 0 0 6px ${config.accent}88`:`inset 0 0 0 2px ${config.accent}33`,transition:"box-shadow 0.4s ease"}}/>
      <div style={{position:"relative",zIndex:1,textAlign:"center",marginBottom:type==="payday"?0:24}}>
        <div style={{fontSize:type==="payday"?120:72,lineHeight:1,marginBottom:16,filter:`drop-shadow(0 0 32px ${config.accent})`,transform:pulse?"scale(1.05)":"scale(1)",transition:"transform 0.6s ease"}}>{config.emoji}</div>
        <div style={{fontFamily:"'Fredoka',sans-serif",fontSize:type==="payday"?80:64,fontWeight:700,color:config.accent,lineHeight:1,letterSpacing:-1,textShadow:`0 0 40px ${config.accent}88`}}>{config.headline}</div>
        <div style={{fontFamily:"'Nunito',sans-serif",fontSize:type==="payday"?28:22,fontWeight:700,color:"rgba(255,255,255,0.9)",marginTop:16}}>{config.sub}</div>
        <div style={{fontFamily:"'Nunito',sans-serif",fontSize:15,color:"rgba(255,255,255,0.45)",marginTop:8}}>{config.detail}</div>
      </div>
      {type==="2pm"&&(<div style={{position:"relative",zIndex:1,display:"flex",gap:16,flexWrap:"wrap",justifyContent:"center",width:"100%",maxWidth:900,marginTop:24}}>
        {kids.map(member=>{const sections=getMemberStatus(member);const allDone=sections.every(s=>s.allDone);return(
          <div key={member.id} style={{background:allDone?"rgba(45,122,86,0.35)":"rgba(255,255,255,0.08)",border:`2px solid ${allDone?"#4ade80":"rgba(255,255,255,0.15)"}`,borderRadius:20,padding:"18px 22px",minWidth:180,flex:"1 1 160px"}}>
            <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:12}}><span style={{fontSize:28}}>{member.emoji}</span><div><div style={{fontFamily:"'Fredoka',sans-serif",fontSize:20,fontWeight:700,color:"#fff"}}>{member.name}</div><div style={{fontFamily:"'Nunito',sans-serif",fontSize:12,color:allDone?"#4ade80":"rgba(255,255,255,0.5)"}}>{allDone?"✅ All done!":`${sections.filter(s=>s.allDone).length}/${sections.length} sections`}</div></div></div>
            {sections.map(sec=>(<div key={sec.label} style={{display:"flex",alignItems:"center",gap:8,marginBottom:6}}><div style={{width:20,height:20,borderRadius:"50%",flexShrink:0,background:sec.allDone?"#4ade80":"rgba(255,255,255,0.15)",border:`2px solid ${sec.allDone?"#4ade80":"rgba(255,255,255,0.3)"}`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:11}}>{sec.allDone?"✓":""}</div><span style={{fontFamily:"'Nunito',sans-serif",fontSize:13,fontWeight:600,color:sec.allDone?"rgba(255,255,255,0.6)":"#fff",textDecoration:sec.allDone?"line-through":"none"}}>{sec.label}</span></div>))}
          </div>
        );})}
      </div>)}
      <div style={{position:"relative",zIndex:1,fontFamily:"'Nunito',sans-serif",fontSize:13,color:"rgba(255,255,255,0.3)",marginTop:32}}>Tap anywhere to dismiss{type==="130pm"&&" · auto-dismisses in 5 minutes"}{type==="150pm"&&" · auto-dismisses in 1 minute"}</div>
    </div>
  );
}

function tripDaysAway(dateStr){if(!dateStr)return null;return Math.ceil((new Date(dateStr+"T00:00:00")-getMountainToday())/(1000*60*60*24));}
function formatTripDates(s,e){if(!s)return "";const o={month:"short",day:"numeric"};const start=new Date(s+"T00:00:00").toLocaleDateString("en-US",o);return e?`${start} – ${new Date(e+"T00:00:00").toLocaleDateString("en-US",o)}`:start;}
function tripNights(s,e){if(!s||!e)return 0;return Math.round((new Date(e+"T00:00:00")-new Date(s+"T00:00:00"))/(1000*60*60*24));}
function tripImageUrl(trip){if(trip.photoUrl)return trip.photoUrl;return `https://source.unsplash.com/featured/800x600?${encodeURIComponent(trip.imageKeyword||trip.destination||"travel")}`;}
function TripsPage({trips,family}){
  const memberMap=Object.fromEntries(family.map(m=>[m.id,m]));const today=getMountainToday();
  const sorted=[...(trips||[])].sort((a,b)=>(a.startDate||"").localeCompare(b.startDate||""));
  const upcoming=sorted.filter(t=>!t.startDate||new Date(t.startDate+"T00:00:00")>=today);
  const past=sorted.filter(t=>t.startDate&&new Date(t.startDate+"T00:00:00")<today);
  if(!sorted.length)return(<div style={{padding:"80px 24px",textAlign:"center",fontFamily:"'Fredoka',sans-serif"}}><div style={{fontSize:64,marginBottom:16}}>✈️</div><div style={{fontSize:22,fontWeight:700,color:T.text,marginBottom:8}}>No trips yet!</div><div style={{fontSize:15,color:T.muted}}>Go to Admin → Trips to add your first adventure.</div></div>);
  const [next,...rest]=upcoming;
  return(<div style={{paddingBottom:T.navH+16,background:T.bg,minHeight:"100vh"}}>
    <div style={{padding:"14px 12px 10px"}}><div style={{fontFamily:"'Fredoka',sans-serif",fontSize:24,fontWeight:700,color:T.text}}>✈️ Family Trips</div><div style={{fontFamily:"'Nunito',sans-serif",fontSize:12,color:T.muted}}>{upcoming.length} upcoming · {past.length} completed</div></div>
    {next&&(()=>{const days=tripDaysAway(next.startDate),nights=tripNights(next.startDate,next.endDate);const members=(next.memberIds||[]).map(id=>memberMap[id]).filter(Boolean);return(<div style={{margin:"0 10px 12px",borderRadius:22,overflow:"hidden",position:"relative",height:300,boxShadow:"0 8px 32px rgba(0,0,0,0.18)"}}><div style={{position:"absolute",inset:0,backgroundImage:`url(${tripImageUrl(next)})`,backgroundSize:"cover",backgroundPosition:"center"}}/><div style={{position:"absolute",inset:0,background:"linear-gradient(to bottom,rgba(0,0,0,0.08) 0%,rgba(0,0,0,0.45) 55%,rgba(0,0,0,0.85) 100%)"}}/><div style={{position:"absolute",top:0,left:0,right:0,zIndex:2,padding:"14px 16px",display:"flex",justifyContent:"space-between",alignItems:"flex-start"}}><div style={{background:"rgba(255,255,255,0.22)",backdropFilter:"blur(6px)",borderRadius:99,padding:"4px 12px",fontFamily:"'Fredoka',sans-serif",fontSize:11,fontWeight:700,color:"#fff",letterSpacing:1}}>NEXT UP</div>{days!==null&&days>=0&&<div style={{textAlign:"center",background:"rgba(0,0,0,0.35)",backdropFilter:"blur(8px)",borderRadius:14,padding:"8px 14px",border:"1px solid rgba(255,255,255,0.2)"}}><div style={{fontFamily:"'Fredoka',sans-serif",fontSize:44,fontWeight:700,color:"#fff",lineHeight:1}}>{days}</div><div style={{fontFamily:"'Nunito',sans-serif",fontSize:9,fontWeight:700,color:"rgba(255,255,255,0.9)",letterSpacing:1.2,textTransform:"uppercase"}}>days away</div></div>}{days!==null&&days<0&&<div style={{background:"#2D7A56",borderRadius:14,padding:"7px 12px",fontFamily:"'Fredoka',sans-serif",fontSize:12,fontWeight:700,color:"#fff"}}>Happening now! 🎉</div>}</div><div style={{position:"absolute",bottom:0,left:0,right:0,zIndex:2,padding:"16px"}}><div style={{fontFamily:"'Fredoka',sans-serif",fontSize:28,fontWeight:700,color:"#fff",lineHeight:1.15,textShadow:"0 2px 12px rgba(0,0,0,0.5)"}}>{next.destination}</div><div style={{fontFamily:"'Nunito',sans-serif",fontSize:13,color:"rgba(255,255,255,0.9)",marginTop:3,marginBottom:10}}>{formatTripDates(next.startDate,next.endDate)}{nights>0?` · ${nights} night${nights!==1?"s":""}`:""}</div><div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center"}}>{next.location&&<div style={{background:"rgba(255,255,255,0.18)",backdropFilter:"blur(4px)",borderRadius:99,padding:"3px 10px",fontFamily:"'Nunito',sans-serif",fontSize:11,fontWeight:700,color:"#fff"}}>📍 {next.location}</div>}{next.tripType&&<div style={{background:"rgba(255,255,255,0.18)",backdropFilter:"blur(4px)",borderRadius:99,padding:"3px 10px",fontFamily:"'Nunito',sans-serif",fontSize:11,fontWeight:700,color:"#fff"}}>{next.tripType}</div>}{members.length>0&&<div style={{display:"flex",gap:3,marginLeft:"auto"}}>{members.map(m=><div key={m.id} style={{width:26,height:26,borderRadius:"50%",background:"rgba(255,255,255,0.2)",border:"2px solid rgba(255,255,255,0.65)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:14}}>{m.emoji}</div>)}</div>}</div></div></div>);})()}
    {rest.length>0&&(<div style={{padding:"0 10px"}}><div style={{fontFamily:"'Fredoka',sans-serif",fontSize:12,fontWeight:700,color:T.sub,marginBottom:8,letterSpacing:.6}}>COMING UP</div><div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr 1fr",gap:6,marginBottom:12}}>{rest.map(trip=>{const days=tripDaysAway(trip.startDate);const members=(trip.memberIds||[]).map(id=>memberMap[id]).filter(Boolean);return(<div key={trip.id} style={{borderRadius:12,overflow:"hidden",position:"relative",aspectRatio:"1/1",boxShadow:"0 2px 8px rgba(0,0,0,0.14)"}}><div style={{position:"absolute",inset:0,backgroundImage:`url(${tripImageUrl(trip)})`,backgroundSize:"cover",backgroundPosition:"center"}}/><div style={{position:"absolute",inset:0,background:"linear-gradient(to bottom,rgba(0,0,0,0.0) 0%,rgba(0,0,0,0.72) 100%)"}}/><div style={{position:"absolute",inset:0,zIndex:2,padding:"5px",display:"flex",flexDirection:"column",justifyContent:"space-between"}}>{days!==null&&days>=0&&<div style={{alignSelf:"flex-end",background:"rgba(0,0,0,0.45)",backdropFilter:"blur(3px)",borderRadius:7,padding:"2px 5px",textAlign:"center",border:"1px solid rgba(255,255,255,0.15)"}}><div style={{fontFamily:"'Fredoka',sans-serif",fontSize:14,fontWeight:700,color:"#fff",lineHeight:1}}>{days}</div><div style={{fontFamily:"'Nunito',sans-serif",fontSize:7,fontWeight:700,color:"rgba(255,255,255,0.85)",letterSpacing:.6,textTransform:"uppercase"}}>days</div></div>}<div><div style={{fontFamily:"'Fredoka',sans-serif",fontSize:12,fontWeight:700,color:"#fff",lineHeight:1.2,textShadow:"0 1px 4px rgba(0,0,0,0.7)"}}>{trip.destination}</div><div style={{fontFamily:"'Nunito',sans-serif",fontSize:9,color:"rgba(255,255,255,0.85)",marginTop:1}}>{formatTripDates(trip.startDate,trip.endDate)}</div>{members.length>0&&<div style={{display:"flex",gap:2,marginTop:3}}>{members.map(m=><div key={m.id} style={{width:14,height:14,borderRadius:"50%",background:"rgba(255,255,255,0.2)",border:"1px solid rgba(255,255,255,0.6)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:8}}>{m.emoji}</div>)}</div>}</div></div></div>);})}</div></div>)}
    {past.length>0&&(<div style={{padding:"0 10px"}}><div style={{fontFamily:"'Fredoka',sans-serif",fontSize:12,fontWeight:700,color:T.muted,marginBottom:8,letterSpacing:.6}}>MEMORIES</div>{[...past].reverse().map(trip=>{const nights=tripNights(trip.startDate,trip.endDate);const members=(trip.memberIds||[]).map(id=>memberMap[id]).filter(Boolean);return(<div key={trip.id} style={{display:"flex",background:T.white,borderRadius:12,overflow:"hidden",marginBottom:7,border:`1.5px solid ${T.border}`}}><div style={{width:64,flexShrink:0,backgroundImage:`url(${tripImageUrl(trip)})`,backgroundSize:"cover",backgroundPosition:"center",filter:"grayscale(35%)"}}/><div style={{padding:"9px 10px",flex:1}}><div style={{fontFamily:"'Fredoka',sans-serif",fontSize:14,fontWeight:700,color:T.text}}>{trip.destination}</div><div style={{fontFamily:"'Nunito',sans-serif",fontSize:11,color:T.muted}}>{formatTripDates(trip.startDate,trip.endDate)}{nights>0?` · ${nights} nights`:""}</div>{members.length>0&&<div style={{display:"flex",gap:3,marginTop:4}}>{members.map(m=><span key={m.id} style={{fontSize:13}}>{m.emoji}</span>)}</div>}</div></div>);})}</div>)}
  </div>);
}
function AdminTrips({family,trips,saveTrips}){
  const ET={destination:"",startDate:"",endDate:"",location:"",tripType:"",imageKeyword:"",photoUrl:"",memberIds:[]};
  const [form,setForm]=useState(ET);const [editingId,setEditingId]=useState(null);const [showForm,setShowForm]=useState(false);const [saving,setSaving]=useState(false);
  function startEdit(trip){setForm({...ET,...trip});setEditingId(trip.id);setShowForm(true);window.scrollTo({top:0,behavior:"smooth"});}
  function cancelForm(){setForm(ET);setEditingId(null);setShowForm(false);}
  async function saveTripForm(){if(!form.destination||!form.startDate){alert("Please enter a destination and start date.");return;}setSaving(true);const next=editingId?(trips||[]).map(t=>t.id===editingId?{...form,id:editingId}:t):[...(trips||[]),{...form,id:Date.now().toString()}];await saveTrips(next);setSaving(false);cancelForm();}
  async function deleteTrip(id){if(!window.confirm("Remove this trip?"))return;await saveTrips((trips||[]).filter(t=>t.id!==id));}
  const TYPES=["🏖️ Beach","🏔️ Mountains","🏙️ City","🎿 Ski","🌲 National Park","🚢 Cruise","🌍 International","🎡 Theme Park","🏕️ Camping","👨‍👩‍👧‍👦 Family Visit"];
  const sorted=[...(trips||[])].sort((a,b)=>(a.startDate||"").localeCompare(b.startDate||""));
  const inp=(field,ph,type="text")=><input type={type} value={form[field]} onChange={e=>setForm(f=>({...f,[field]:e.target.value}))} placeholder={ph} style={{width:"100%",padding:"10px 12px",borderRadius:10,border:`2px solid ${T.border}`,fontFamily:"'Fredoka',sans-serif",fontSize:14,boxSizing:"border-box",background:T.white}}/>;
  return(<div>
    <h2 style={{fontSize:22,fontWeight:700,color:T.text,margin:"0 0 6px"}}>✈️ Trips</h2>
    <p style={{fontSize:13,color:T.muted,margin:"0 0 18px",fontFamily:"'Nunito',sans-serif"}}>Add your family trips. Each shows on the Trips page with a photo, countdown, and who's going.</p>
    {showForm&&(<div style={{background:T.white,borderRadius:16,border:`2px solid ${editingId?"#3B6FA0":T.border}`,padding:"18px 20px",marginBottom:20}}>
      <h3 style={{fontSize:17,fontWeight:700,color:editingId?"#3B6FA0":T.text,margin:"0 0 16px"}}>{editingId?"✏️ Edit Trip":"✈️ New Trip"}</h3>
      <div style={{marginBottom:12}}><label style={{fontSize:12,fontWeight:700,color:T.sub,display:"block",marginBottom:5}}>Destination *</label>{inp("destination","e.g. Outer Banks, Yellowstone")}</div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginBottom:12}}>
        <div><label style={{fontSize:12,fontWeight:700,color:T.sub,display:"block",marginBottom:5}}>Start Date *</label>{inp("startDate","","date")}</div>
        <div><label style={{fontSize:12,fontWeight:700,color:T.sub,display:"block",marginBottom:5}}>End Date</label>{inp("endDate","","date")}</div>
        <div><label style={{fontSize:12,fontWeight:700,color:T.sub,display:"block",marginBottom:5}}>Location / State</label>{inp("location","e.g. North Carolina")}</div>
        <div><label style={{fontSize:12,fontWeight:700,color:T.sub,display:"block",marginBottom:5}}>Trip Type</label><select value={form.tripType} onChange={e=>setForm(f=>({...f,tripType:e.target.value}))} style={{width:"100%",padding:"10px 12px",borderRadius:10,border:`2px solid ${T.border}`,fontFamily:"'Fredoka',sans-serif",fontSize:14,boxSizing:"border-box",background:T.white}}><option value="">Select type…</option>{TYPES.map(t=><option key={t} value={t}>{t}</option>)}</select></div>
      </div>
      <div style={{marginBottom:12}}><label style={{fontSize:12,fontWeight:700,color:T.sub,display:"block",marginBottom:5}}>Photo Keyword</label>{inp("imageKeyword","e.g. outer banks beach, yellowstone bison")}</div>
      <div style={{marginBottom:16}}><label style={{fontSize:12,fontWeight:700,color:T.sub,display:"block",marginBottom:5}}>Custom Photo URL <span style={{fontWeight:400,color:T.muted}}>(optional)</span></label>{inp("photoUrl","https://your-photo.jpg")}</div>
      <div style={{marginBottom:16}}><label style={{fontSize:12,fontWeight:700,color:T.sub,display:"block",marginBottom:8}}>Who's Going?</label><div style={{display:"flex",gap:8,flexWrap:"wrap"}}>{family.map(m=>{const on=(form.memberIds||[]).includes(m.id);return <button key={m.id} onClick={()=>setForm(f=>({...f,memberIds:on?f.memberIds.filter(id=>id!==m.id):[...(f.memberIds||[]),m.id]}))} style={{display:"flex",alignItems:"center",gap:6,padding:"7px 14px",borderRadius:99,border:`2px solid ${on?m.color:T.border}`,background:on?m.color:"transparent",cursor:"pointer",fontFamily:"'Fredoka',sans-serif",fontSize:13,fontWeight:700,color:on?"#fff":T.sub}}>{m.emoji} {m.name}</button>;})}</div></div>
      <div style={{display:"flex",gap:10}}>
        <button onClick={saveTripForm} disabled={saving} style={{flex:1,padding:"12px",borderRadius:12,background:editingId?"#3B6FA0":T.text,color:"#fff",border:"none",fontFamily:"'Fredoka',sans-serif",fontSize:15,fontWeight:700,cursor:"pointer"}}>{saving?"Saving…":editingId?"Save Changes":"Add Trip"}</button>
        <button onClick={cancelForm} style={{padding:"12px 20px",borderRadius:12,background:T.stone,color:T.sub,border:"none",cursor:"pointer",fontFamily:"'Fredoka',sans-serif",fontSize:14}}>Cancel</button>
      </div>
    </div>)}
    {!showForm&&<button onClick={()=>{setEditingId(null);setForm(ET);setShowForm(true);}} style={{display:"flex",alignItems:"center",gap:8,padding:"12px 20px",borderRadius:14,background:T.stone,border:`2px dashed ${T.border}`,cursor:"pointer",width:"100%",marginBottom:20,boxSizing:"border-box"}}><span style={{fontSize:20,color:T.muted}}>+</span><span style={{fontFamily:"'Fredoka',sans-serif",fontSize:15,fontWeight:600,color:T.sub}}>Add a trip</span></button>}
    {!sorted.length&&!showForm&&<div style={{textAlign:"center",padding:"32px",color:T.muted,fontFamily:"'Nunito',sans-serif"}}>No trips yet. Tap above to plan your first adventure!</div>}
    {sorted.map(trip=>{const days=tripDaysAway(trip.startDate),nights=tripNights(trip.startDate,trip.endDate);return(<div key={trip.id} style={{background:T.white,borderRadius:16,border:`1.5px solid ${T.border}`,marginBottom:10,overflow:"hidden"}}><div style={{display:"flex",alignItems:"center",gap:12,padding:"14px 16px"}}><div style={{flex:1}}><div style={{fontFamily:"'Fredoka',sans-serif",fontSize:17,fontWeight:700,color:T.text}}>{trip.destination}</div><div style={{fontFamily:"'Nunito',sans-serif",fontSize:12,color:T.muted,marginTop:2}}>{formatTripDates(trip.startDate,trip.endDate)}{nights>0?` · ${nights} nights`:""}</div>{trip.location&&<div style={{fontFamily:"'Nunito',sans-serif",fontSize:12,color:T.sub,marginTop:2}}>📍 {trip.location}</div>}<div style={{display:"flex",gap:4,marginTop:6}}>{(trip.memberIds||[]).map(id=>{const m=family.find(x=>x.id===id);return m?<span key={id} style={{fontSize:16}}>{m.emoji}</span>:null;})}</div></div><div style={{textAlign:"center",minWidth:44}}>{days===null?null:days<0?<div style={{fontFamily:"'Fredoka',sans-serif",fontSize:12,color:T.muted}}>Past</div>:days===0?<div style={{fontFamily:"'Fredoka',sans-serif",fontSize:12,color:"#2D7A56",fontWeight:700}}>Today!</div>:<><div style={{fontFamily:"'Fredoka',sans-serif",fontSize:22,fontWeight:700,color:T.text,lineHeight:1}}>{days}</div><div style={{fontFamily:"'Nunito',sans-serif",fontSize:10,color:T.muted}}>days</div></>}</div><div style={{display:"flex",flexDirection:"column",gap:6}}><button onClick={()=>startEdit(trip)} style={{padding:"6px 12px",borderRadius:8,background:"#D6E8F7",color:"#3B6FA0",border:"none",fontFamily:"'Fredoka',sans-serif",fontSize:12,fontWeight:600,cursor:"pointer"}}>Edit</button><button onClick={()=>deleteTrip(trip.id)} style={{padding:"6px 12px",borderRadius:8,background:"#FEE2E2",color:"#DC2626",border:"none",fontFamily:"'Fredoka',sans-serif",fontSize:12,fontWeight:600,cursor:"pointer"}}>Remove</button></div></div></div>);})}
  </div>);
}

// ════════════════════════════════════════════════════════════════════════════
// ADMIN — ZONES
// ════════════════════════════════════════════════════════════════════════════
function AdminZones({ family, zoneCfg, saveZoneCfg, customChores, saveCustomChores }) {
  const cfg = zoneCfg || DEFAULT_ZONE_CFG;
  const lookup = getZoneLookup(cfg);
  const girls = (cfg.girls && cfg.girls.length === 3) ? cfg.girls : ZONE_GIRLS_DEFAULT;
  const [openZones, setOpenZones] = useState({});               // which zone cards are expanded
  const [editing, setEditing] = useState(null);                  // which chore name is being renamed
  const [newChore, setNewChore] = useState({ zone:null, name:"", dow:1, freq:"weekly" });
  const DOWN = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
  const memberOf = id => family.find(m => m.id === id);
  const today = getMountainToday();
  const sunday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - today.getDay());
  const fmtD = d => d.toLocaleDateString("en-US", { month:"short", day:"numeric" });
  const pairName = p => ZONES.filter(z => z.pair === p).map(z => z.short).join(" + ");

  // Every weekly chore as it's currently named in the Chores tab
  const weeklyAll = [];
  for (let d = 0; d < 7; d++) {
    resolveChoreList(WEEKLY_CHORES[d] || [], `weekly_${d}`, customChores).forEach(label => weeklyAll.push({ label, dow:d, kind:"weekly" }));
  }
  weeklyAll.sort((a, b) => ((a.dow + 6) % 7) - ((b.dow + 6) % 7));
  const dailyAll = resolveChoreList(DAILY_CHORES_INDIVIDUAL, "daily_ind", customChores);

  const byZone = {};
  ZONES.forEach(z => { byZone[z.id] = []; });
  const noZone = [];
  weeklyAll.forEach(item => {
    const z = lookup.weekly.get(normChore(item.label));
    if (z && byZone[z]) byZone[z].push(item); else noZone.push(item);
  });
  // Daily (Assign) chores that belong to a zone are listed inside that zone too
  dailyAll.forEach(label => { const z = zoneIdFor(lookup, "daily", label); if (z) byZone[z].push({ label, dow:null, kind:"daily" }); });

  function save(patch) { saveZoneCfg({ ...cfg, ...patch }); }
  function setWeekly(label, z) { save({ map:   { ...(cfg.map   || {}), [label]: z } }); }
  function setDaily(label, z)  { save({ daily: { ...(cfg.daily || {}), [label]: z } }); }
  function shift(delta) { save({ offset: ((((cfg.offset || 0) + delta) % 3) + 3) % 3 }); }

  // Zone chores are added, renamed and deleted here (the Chores tab doesn't list them)
  const keyOf  = (kind, dow) => kind === "daily" ? "daily_ind" : `weekly_${dow}`;
  const baseOf = (kind, dow) => kind === "daily" ? DAILY_CHORES_INDIVIDUAL : (WEEKLY_CHORES[dow] || []);
  function renameZoneChore(kind, dow, oldLabel, newName, zoneId) {
    const trimmed = (newName || "").trim();
    setEditing(null);
    if (!trimmed || trimmed === oldLabel) return;
    saveCustomChores(ccRename(customChores || {}, keyOf(kind, dow), baseOf(kind, dow), oldLabel, trimmed));
    // keep the zone link and the daily/weekly choice on the new name
    save(zoneCfgAfterRename(cfg, kind, trimmed, zoneId, lookup.freq.get(normChore(oldLabel)) || (kind === "daily" ? "daily" : "weekly")));
  }
  function deleteZoneChore(kind, dow, label) {
    if (!window.confirm(`Delete "${label}"?`)) return;
    saveCustomChores(ccDelete(customChores || {}, keyOf(kind, dow), baseOf(kind, dow), label));
  }
  function addZoneChore(zoneId) {
    const name = (newChore.name || "").trim();
    if (!name) return;
    saveCustomChores(ccAdd(customChores || {}, `weekly_${newChore.dow}`, name));
    save({ map: { ...(cfg.map || {}), [name]: zoneId }, freq: { ...(cfg.freq || {}), [name]: newChore.freq || "weekly" } });
    setNewChore({ zone: zoneId, name:"", dow:newChore.dow, freq:newChore.freq || "weekly" });
  }
  // Daily vs weekly for each zone chore
  const freqOf = item => lookup.freq.get(normChore(item.label)) || (item.kind === "daily" ? "daily" : "weekly");
  const setFreq = (label, f) => save({ freq: { ...(cfg.freq || {}), [label]: f } });
  const setAllFreq = (items, f) => { const nf = { ...(cfg.freq || {}) }; items.forEach(it => { nf[it.label] = f; }); save({ freq: nf }); };
  const freqToggle = (label, f) => (
    <div style={{ display:"inline-flex", borderRadius:8, overflow:"hidden", border:"2px solid #7C5C9E", flexShrink:0 }}>
      {["daily", "weekly"].map(opt => (
        <button key={opt} onClick={() => setFreq(label, opt)}
          style={{ padding:"5px 12px", border:"none", cursor:"pointer", fontFamily:"'Fredoka',sans-serif", fontSize:12, fontWeight:700,
            background: f === opt ? (opt === "daily" ? "#2D6A4F" : "#5B4A8A") : "#fff", color: f === opt ? "#fff" : "#7C5C9E" }}>
          {opt === "daily" ? "Daily" : "Weekly"}
        </button>
      ))}
    </div>
  );
  const smallBtn = { padding:"6px 12px", borderRadius:8, border:`2px solid ${T.border}`, background:T.stone, cursor:"pointer", fontFamily:"'Fredoka',sans-serif", fontSize:12, fontWeight:700, color:T.sub };
  const pill = kind => ({ fontFamily:"'Nunito',sans-serif", fontSize:9, fontWeight:800, letterSpacing:0.3, textTransform:"uppercase", borderRadius:99, padding:"2px 7px", flexShrink:0,
    background: kind === "daily" ? "#E6F0EA" : "#EDE7F8", color: kind === "daily" ? "#2D6A4F" : "#5B4A8A" });
  const delBtn = { width:24, height:24, borderRadius:8, background:"#FEE2E2", color:"#DC2626", border:"none", fontSize:14, cursor:"pointer", flexShrink:0, lineHeight:1 };
  const editInput = { flex:1, minWidth:0, padding:"4px 8px", borderRadius:8, border:"2px solid #7C5C9E", fontFamily:"'Nunito',sans-serif", fontSize:12, fontWeight:600, boxSizing:"border-box" };
  const editable = (id, label, kind, dow, zoneId) => editing === id ? (
    <input autoFocus defaultValue={label} style={editInput}
      onBlur={e => renameZoneChore(kind, dow, label, e.target.value, zoneId)}
      onKeyDown={e => { if (e.key === "Enter") e.target.blur(); if (e.key === "Escape") { e.target.value = label; e.target.blur(); } }} />
  ) : (
    <span onClick={() => setEditing(id)} style={{ flex:1, fontFamily:"'Nunito',sans-serif", fontSize:12, fontWeight:600, color:T.text, lineHeight:1.3, cursor:"pointer" }}>
      {label} <span style={{ fontSize:10, opacity:0.45 }}>✏️</span>
    </span>
  );

  const selStyle = { padding:"6px 8px", borderRadius:8, border:`2px solid ${T.border}`, fontFamily:"'Nunito',sans-serif", fontSize:11, fontWeight:700, background:T.white, color:T.text, maxWidth:150, flexShrink:0 };
  const zoneSelect = (value, onChange, noneLabel) => (
    <select value={value} onChange={e => onChange(e.target.value)} style={selStyle}>
      <option value="none">{noneLabel}</option>
      {ZONES.map(z => <option key={z.id} value={z.id}>{z.emoji} {z.short}</option>)}
    </select>
  );
  const rowStyle = { display:"flex", alignItems:"center", gap:8, padding:"7px 0", borderTop:`1px solid ${T.border}` };
  const dayTag = { fontFamily:"'Nunito',sans-serif", fontSize:10, fontWeight:800, color:T.muted, background:T.stone, borderRadius:6, padding:"2px 6px", flexShrink:0 };
  const labelStyle = { flex:1, fontFamily:"'Nunito',sans-serif", fontSize:12, fontWeight:600, color:T.text, lineHeight:1.3 };
  const card = { background:T.white, border:`2px solid ${T.border}`, borderRadius:16, marginBottom:10, overflow:"hidden" };
  const ownerChip = (m) => m && (
    <div style={{ display:"flex", alignItems:"center", gap:5, background:m.light || T.stone, border:`2px solid ${m.color}`, borderRadius:99, padding:"3px 10px", flexShrink:0 }}>
      <span style={{ fontSize:13 }}>{m.emoji}</span>
      <span style={{ fontFamily:"'Fredoka',sans-serif", fontSize:12, fontWeight:700, color:m.color }}>{m.name}</span>
    </div>
  );

  return (
    <div>
      <h2 style={{ fontSize:22, fontWeight:700, color:T.text, margin:"0 0 6px" }}>🧭 Chore Zones</h2>
      <p style={{ fontSize:13, color:T.muted, margin:"0 0 14px", fontFamily:"'Nunito',sans-serif", lineHeight:1.45 }}>
        Each girl owns two zones per week and the pairs rotate every Sunday. The zone owner gets those chores automatically on Today. Add, rename or delete zone chores on this tab — the Chores tab only lists chores that aren't in a zone.
      </p>

      <button onClick={() => save({ enabled: cfg.enabled === false })}
        style={{ width:"100%", padding:"12px", borderRadius:12, border:"none", cursor:"pointer", marginBottom:16, fontFamily:"'Fredoka',sans-serif", fontSize:14, fontWeight:700,
          background: cfg.enabled === false ? "#FEE2E2" : "#D1FAE5", color: cfg.enabled === false ? "#B91C1C" : "#065F46" }}>
        {cfg.enabled === false ? "⏸ Zones are OFF — chores use the Chores tab assignments (tap to turn on)" : "✅ Zones are ON — chores rotate automatically (tap to turn off)"}
      </button>

      {/* How zone chores show up */}
      <div style={{ ...card, padding:"14px" }}>
        <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:16, fontWeight:700, color:T.text, marginBottom:8 }}>When weekly zone chores show up</div>
        {(() => {
          const seg = (active, label, onClick) => (
            <button onClick={onClick} style={{ flex:1, padding:"10px 8px", borderRadius:10, cursor:"pointer", fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:700,
              border:`2px solid ${active ? "#7C5C9E" : T.border}`, background: active ? "#7C5C9E" : T.stone, color: active ? "#fff" : T.sub }}>{label}</button>
          );
          const anyDay = cfg.mode !== "scheduled";
          return (
            <>
              <div style={{ display:"flex", gap:8 }}>
                {seg(anyDay, "Any day this week", () => save({ mode:"anyday" }))}
                {seg(!anyDay, "On their usual day", () => save({ mode:"scheduled" }))}
              </div>
              <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:11, color:T.muted, margin:"6px 0 12px", lineHeight:1.4 }}>
                {anyDay
                  ? "Her weekly zone chores show in the Chores section every day. Each one disappears the day after it's checked off, so she can knock them all out in one day or spread them out. Daily zone chores show every day."
                  : "Each weekly zone chore only shows on its usual weekday (Bath on Monday, Kitchen on Tuesday, and so on). Daily zone chores show every day."}
              </div>
              <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:14, fontWeight:700, color:T.text, marginBottom:6 }}>Rainbow Day</div>
              <div style={{ display:"flex", gap:8 }}>
                {seg(cfg.rainbow !== false, "Weekly zone chores required", () => save({ rainbow:true }))}
                {seg(cfg.rainbow === false, "Don't block it", () => save({ rainbow:false }))}
              </div>
              <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:11, color:T.muted, marginTop:6, lineHeight:1.4 }}>
                {cfg.rainbow !== false
                  ? "A Rainbow Day needs every chore done, including her weekly zone chores. In 'Any day' mode that means no Rainbow Day until her zone list is finished for the week. Daily zone chores always count, like any other daily chore."
                  : "Weekly zone chores still show up and can be checked off, but a Rainbow Day only needs the daily chores (including daily zone chores) plus School, Exercise and Goals."}
              </div>
            </>
          );
        })()}
      </div>

      {/* Rotation schedule */}
      <div style={{ ...card, padding:"14px" }}>
        <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:16, fontWeight:700, color:T.text, marginBottom:10 }}>Rotation</div>
        {[0, 1, 2].map(k => {
          const d = new Date(sunday); d.setDate(sunday.getDate() + 7 * k);
          const end = new Date(d); end.setDate(d.getDate() + 6);
          return (
            <div key={k} style={{ marginBottom: k < 2 ? 12 : 0, paddingTop: k > 0 ? 10 : 0, borderTop: k > 0 ? `1px solid ${T.border}` : "none" }}>
              <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:11, fontWeight:800, color: k === 0 ? "#2D7A56" : T.muted, letterSpacing:0.5, textTransform:"uppercase", marginBottom:6 }}>
                {k === 0 ? "This week" : k === 1 ? "Next week" : "In 2 weeks"} · {fmtD(d)} – {fmtD(end)}
              </div>
              {girls.map((gid, gi) => {
                const m = memberOf(gid);
                return (
                  <div key={gid} style={{ display:"flex", alignItems:"center", gap:8, padding:"4px 0" }}>
                    {ownerChip(m)}
                    <span style={{ fontFamily:"'Nunito',sans-serif", fontSize:12, fontWeight:600, color:T.text }}>{pairName(zonePairForGirl(gi, d, cfg))}</span>
                  </div>
                );
              })}
            </div>
          );
        })}
        <div style={{ display:"flex", gap:8, marginTop:14 }}>
          <button onClick={() => shift(-1)} style={{ flex:1, padding:"10px", borderRadius:10, border:`2px solid ${T.border}`, background:T.stone, cursor:"pointer", fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:700, color:T.sub }}>◀ Shift back</button>
          <button onClick={() => shift(1)}  style={{ flex:1, padding:"10px", borderRadius:10, border:`2px solid ${T.border}`, background:T.stone, cursor:"pointer", fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:700, color:T.sub }}>Shift forward ▶</button>
        </div>
        <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:11, color:T.muted, marginTop:6 }}>Use these if the wrong girl has a zone this week. Everything after it shifts too.</div>
      </div>

      {/* Zones */}
      <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:11, color:T.muted, margin:"4px 2px 8px", lineHeight:1.4 }}>
        Choose <b>Daily</b> or <b>Weekly</b> for every chore. Daily chores show up for the zone's owner every day. Weekly chores are done once a week.
      </div>
      <div style={{ display:"flex", gap:8, marginBottom:10 }}>
        <button onClick={() => setOpenZones(Object.fromEntries(ZONES.map(zz => [zz.id, true])))} style={smallBtn}>Expand all</button>
        <button onClick={() => setOpenZones({})} style={smallBtn}>Collapse all</button>
      </div>
      {ZONES.map(z => {
        const items = byZone[z.id];
        const open = !!openZones[z.id];
        const nDaily = items.filter(it => freqOf(it) === "daily").length;
        const nWeekly = items.length - nDaily;
        return (
          <div key={z.id} style={card}>
            <div onClick={() => setOpenZones({ ...openZones, [z.id]: !open })} style={{ display:"flex", alignItems:"center", gap:10, padding:"12px 14px", cursor:"pointer" }}>
              <span style={{ fontSize:24 }}>{z.emoji}</span>
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ fontFamily:"'Fredoka',sans-serif", fontWeight:700, fontSize:15, color:T.text, lineHeight:1.2 }}>{z.name}</div>
                <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:11, color:T.muted }}>{z.floor} · {nDaily} daily · {nWeekly} weekly</div>
              </div>
              {ownerChip(memberOf(zoneOwner(z.id, today, cfg)))}
              <span style={{ color:T.muted, fontSize:12 }}>{open ? "▲" : "▼"}</span>
            </div>
            {open && (
              <div style={{ padding:"0 14px 10px" }}>
                <div style={{ display:"flex", alignItems:"center", gap:6, padding:"2px 0 8px" }}>
                  <span style={{ fontFamily:"'Nunito',sans-serif", fontSize:11, fontWeight:700, color:T.muted }}>Set all to:</span>
                  <button onClick={() => setAllFreq(items, "daily")} style={smallBtn}>Daily</button>
                  <button onClick={() => setAllFreq(items, "weekly")} style={smallBtn}>Weekly</button>
                </div>
                {items.length === 0 && <div style={{ padding:"8px 0", fontFamily:"'Nunito',sans-serif", fontSize:12, color:T.muted }}>No chores in this zone yet.</div>}
                {items.map(item => {
                  const f = freqOf(item);
                  const id = item.kind === "daily" ? "d|" + item.label : "w|" + item.dow + "|" + item.label;
                  return (
                    <div key={item.kind + "|" + item.dow + "|" + item.label} style={{ padding:"8px 0", borderTop:`1px solid ${T.border}` }}>
                      <div style={{ display:"flex", alignItems:"center", gap:8 }}>
                        {editable(id, item.label, item.kind, item.dow, z.id)}
                        <button onClick={() => deleteZoneChore(item.kind, item.dow, item.label)} style={delBtn} title="Delete chore">×</button>
                      </div>
                      <div style={{ display:"flex", alignItems:"center", gap:8, marginTop:6 }}>
                        {freqToggle(item.label, f)}
                        {cfg.mode === "scheduled" && f === "weekly" && item.kind === "weekly" && (
                          <span style={{ fontFamily:"'Nunito',sans-serif", fontSize:10, fontWeight:700, color:T.muted }}>usual day: {DOWN[item.dow]}</span>
                        )}
                        <span style={{ flex:1 }} />
                        {zoneSelect(z.id, v => item.kind === "daily" ? setDaily(item.label, v) : setWeekly(item.label, v), "No zone")}
                      </div>
                    </div>
                  );
                })}
                <div style={{ display:"flex", gap:6, alignItems:"center", paddingTop:10, marginTop:4, borderTop:`1px solid ${T.border}`, flexWrap:"wrap" }}>
                  <input value={newChore.zone === z.id ? newChore.name : ""} placeholder="Add a chore to this zone…"
                    onChange={e => setNewChore({ ...newChore, zone:z.id, name:e.target.value })}
                    onKeyDown={e => { if (e.key === "Enter") addZoneChore(z.id); }}
                    style={{ ...editInput, border:`2px solid ${T.border}`, minWidth:140 }} />
                  <select value={newChore.freq || "weekly"} onChange={e => setNewChore({ ...newChore, freq:e.target.value })} style={selStyle} title="How often">
                    <option value="weekly">Weekly</option>
                    <option value="daily">Daily</option>
                  </select>
                  {cfg.mode === "scheduled" && (
                    <select value={newChore.dow} onChange={e => setNewChore({ ...newChore, dow:+e.target.value })} style={selStyle} title="Usual day">
                      {[1,2,3,4,5,6,0].map(d => <option key={d} value={d}>{DOWN[d]}</option>)}
                    </select>
                  )}
                  <button onClick={() => addZoneChore(z.id)} style={{ padding:"6px 12px", borderRadius:8, border:"none", background:"#7C5C9E", color:"#fff", fontFamily:"'Fredoka',sans-serif", fontSize:12, fontWeight:700, cursor:"pointer", flexShrink:0 }}>Add</button>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {/* Weekly chores not in a zone */}
      <div style={{ ...card, padding:"12px 14px" }}>
        <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:15, fontWeight:700, color:T.text }}>Not in a zone</div>
        <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:11, color:T.muted, marginBottom:4 }}>
          These are managed on the Chores tab. Pick a zone to move one into a zone.
        </div>
        {noZone.length === 0 && <div style={{ padding:"8px 0", fontFamily:"'Nunito',sans-serif", fontSize:12, color:T.muted }}>Every weekly chore is in a zone.</div>}
        {noZone.map(item => (
          <div key={item.label + "|" + item.dow} style={rowStyle}>
            <span style={pill("weekly")}>weekly · {DOWN[item.dow]}</span>
            <span style={labelStyle}>{item.label}</span>
            {zoneSelect("none", v => setWeekly(item.label, v), "No zone")}
          </div>
        ))}
      </div>

      {/* Daily chores not in a zone */}
      <div style={{ ...card, padding:"12px 14px" }}>
        <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:15, fontWeight:700, color:T.text }}>Daily chores not in a zone</div>
        <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:11, color:T.muted, marginBottom:4 }}>
          These Daily (Assign) chores are managed on the Chores tab. Pick a zone to move one into a zone — it starts as a daily zone chore.
        </div>
        {dailyAll.filter(label => !zoneIdFor(lookup, "daily", label)).length === 0 && (
          <div style={{ padding:"8px 0", fontFamily:"'Nunito',sans-serif", fontSize:12, color:T.muted }}>Every daily chore is in a zone.</div>
        )}
        {dailyAll.filter(label => !zoneIdFor(lookup, "daily", label)).map(label => (
          <div key={label} style={rowStyle}>
            <span style={pill("daily")}>daily</span>
            <span style={labelStyle}>{label}</span>
            {zoneSelect("none", v => setDaily(label, v), "Manual")}
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Top Bar ───────────────────────────────────────────────────────────────────
function TopBar({ onAdmin }) {
  return (
    <div style={{
      position:"fixed", top:0, left:0, right:0, width:"100vw", zIndex:300,
      height:50, background:T.white, borderBottom:`2px solid ${T.border}`, boxSizing:"border-box",
      display:"flex", alignItems:"center", justifyContent:"space-between",
      padding:"0 16px",
    }}>
      <div style={{ display:"flex", alignItems:"center", gap:8 }}>
        <span style={{ fontSize:22 }}>🏡</span>
        <span style={{ fontFamily:"'Fredoka',sans-serif", fontSize:18, fontWeight:700, color:T.text }}>Family OS</span>
      </div>
      <div style={{ display:"flex", gap:8, alignItems:"center" }}>
        <button onClick={() => window.location.reload()} style={{
          display:"flex", alignItems:"center", gap:6,
          background:T.stone, border:`2px solid ${T.border}`,
          borderRadius:99, padding:"6px 14px", cursor:"pointer",
          fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:600, color:T.sub,
          transition:"all 0.15s",
        }}
        onMouseEnter={e => { e.currentTarget.style.background="#2D7A56"; e.currentTarget.style.color="#fff"; e.currentTarget.style.borderColor="#2D7A56"; }}
        onMouseLeave={e => { e.currentTarget.style.background=T.stone; e.currentTarget.style.color=T.sub; e.currentTarget.style.borderColor=T.border; }}
        title="Refresh page">
          <span style={{ fontSize:15 }}>🔄</span> Refresh
        </button>
        <button onClick={onAdmin} style={{
          display:"flex", alignItems:"center", gap:6,
          background:T.stone, border:`2px solid ${T.border}`,
          borderRadius:99, padding:"6px 14px", cursor:"pointer",
          fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:600, color:T.sub,
        }}>
          <span style={{ fontSize:15 }}>⚙️</span> Admin
        </button>
      </div>
    </div>
  );
}

// ── Bottom Nav ────────────────────────────────────────────────────────────────
function BottomNav({ page, onPage }) {
  const tabs = [
    { id:"trips",    label:"Trips",     icon:"✈️" },
    { id:"calendar", label:"Calendar",  icon:"📅" },
    { id:"week",     label:"Week",      icon:"📋" },
    { id:"today",    label:"Today",     icon:"⚡" },
    { id:"progress", label:"Progress",  icon:"🌈" },
  ];
  return (
    <nav style={{ position:"fixed", bottom:0, left:0, right:0, width:"100vw", zIndex:200, background:T.white, borderTop:`2px solid ${T.border}`, display:"flex", height:T.navH, boxSizing:"border-box" }}>
      {tabs.map(tab => {
        const active = page===tab.id;
        return (
          <button key={tab.id} onClick={() => onPage(tab.id)} style={{
            flex:1, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", gap:3,
            background: active ? T.text : "none", border:"none", cursor:"pointer", transition:"all 0.2s",
          }}>
            <span style={{ fontSize:24 }}>{tab.icon}</span>
            <span style={{ fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:600, color: active ? T.white : T.muted }}>{tab.label}</span>
          </button>
        );
      })}
    </nav>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// PAGE 1 — CALENDAR
// ════════════════════════════════════════════════════════════════════════════
const CAL_HOURS = Array.from({ length:20 }, (_, i) => i + 5); // 5am to 12am
// Start-time choices for the event form: every 15 minutes, 5:00 AM – 11:45 PM
const TIME_SLOTS = Array.from({ length:76 }, (_, i) => 5 + i * 0.25);
const DUR_OPTIONS = [0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6];
function fmtDur(d) {
  if (d < 1) return `${Math.round(d * 60)} min`;
  const h = Math.floor(d), m = Math.round((d - h) * 60);
  return m === 0 ? `${h} hr` : `${h} hr ${m} min`;
}
const CELL_H = 52;

const INIT_CAL_EVENTS = [];

// ── Calendar: Day view ────────────────────────────────────────────────────────
const DAY_NAMES = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const DAY_HDR_H = 58;
function mtNowH() {
  const n = new Date(new Date().toLocaleString("en-US", { timeZone:"America/Denver" }));
  return n.getHours() + n.getMinutes() / 60;
}
function fmtClock(h) {
  const hr = Math.floor(h + 1e-9);
  const m = Math.round((h - hr) * 60);
  const h12 = hr % 12 === 0 ? 12 : hr % 12;
  return `${h12}:${String(m).padStart(2, "0")}${hr >= 12 && hr < 24 ? "pm" : "am"}`;
}
// Overlapping events in one column share the width side by side
function layoutDayEvents(evs) {
  const items = evs.slice()
    .sort((a, b) => (a.startH - b.startH) || (b.dur - a.dur))
    .map(ev => ({ ev, s:ev.startH, e:ev.startH + Math.max(ev.dur, 0.25) }));
  const out = [];
  let cluster = [], clusterEnd = 0;
  const flush = () => {
    const lanes = [];
    cluster.forEach(it => {
      let li = lanes.findIndex(end => end <= it.s + 1e-9);
      if (li < 0) { li = lanes.length; lanes.push(0); }
      lanes[li] = it.e;
      it.lane = li;
    });
    cluster.forEach(it => { it.lanes = lanes.length; out.push(it); });
    cluster = [];
  };
  items.forEach(it => {
    if (cluster.length && it.s >= clusterEnd - 1e-9) flush();
    clusterEnd = cluster.length ? Math.max(clusterEnd, it.e) : it.e;
    cluster.push(it);
  });
  if (cluster.length) flush();
  return out;
}

// One column per person, side by side, for a single day.  cols = [{ m: member, evs: [events that day] }]
function CalendarDayView({ cols, isToday, nowH, scrollH = 8 }) {
  const scrollRef = useRef(null);
  useEffect(() => {
    if (!scrollRef.current) return;
    const startH = isToday ? Math.min(Math.max(Math.floor(nowH) - 1, CAL_HOURS[0]), 16) : scrollH;
    scrollRef.current.scrollTop = (startH - CAL_HOURS[0]) * CELL_H;
  }, []);
  const gridH = CAL_HOURS.length * CELL_H;
  const nowTop = (nowH - CAL_HOURS[0]) * CELL_H;
  return (
    <div ref={scrollRef} style={{ flex:1, overflowY:"auto", overflowX:"auto", WebkitOverflowScrolling:"touch" }}>
      {cols.length === 0 ? (
        <div style={{ padding:"48px 24px", textAlign:"center", color:T.muted, fontFamily:"'Nunito',sans-serif", fontSize:15 }}>
          Tap a name above to show their calendar
        </div>
      ) : (
        <div style={{ display:"flex", minWidth: 46 + cols.length * 96 }}>
          {/* Time labels */}
          <div style={{ width:46, flexShrink:0, borderRight:`1px solid ${T.border}` }}>
            <div style={{ height:DAY_HDR_H, borderBottom:`2px solid ${T.border}`, background:T.bg, position:"sticky", top:0, zIndex:10 }} />
            {CAL_HOURS.map(h => (
              <div key={h} style={{ height:CELL_H, display:"flex", alignItems:"flex-start", justifyContent:"flex-end", paddingRight:7, paddingTop:5 }}>
                <span style={{ fontSize:10, color:T.muted, fontWeight:600 }}>{h===0?"12a":h>12?`${h-12}p`:h===12?"12p":`${h}a`}</span>
              </div>
            ))}
          </div>
          {/* One column per person */}
          <div style={{ flex:1, display:"flex", minWidth:0 }}>
            {cols.map(({ m, evs }, ci) => (
              <div key={m.id} style={{ flex:"1 1 0%", minWidth:96, borderRight: ci < cols.length - 1 ? `1px solid ${T.border}` : "none", position:"relative" }}>
                <div style={{ position:"sticky", top:0, zIndex:9, height:DAY_HDR_H, background:m.color, display:"flex", alignItems:"center", justifyContent:"center", gap:6, padding:"0 4px" }}>
                  <span style={{ fontSize:22 }}>{m.emoji}</span>
                  <span style={{ fontFamily:"'Fredoka',sans-serif", fontSize:17, fontWeight:700, color:"#fff" }}>{m.name}</span>
                </div>
                <div style={{ position:"relative", height:gridH, background: ci % 2 ? "transparent" : "rgba(0,0,0,0.015)" }}>
                  {CAL_HOURS.map((_, i) => <div key={i} style={{ position:"absolute", top:i*CELL_H, left:0, right:0, borderTop:`1px solid ${T.border}`, height:CELL_H }} />)}
                  {isToday && nowTop >= 0 && nowTop <= gridH && (
                    <div style={{ position:"absolute", top:nowTop, left:0, right:0, height:2, background:"#E5484D", zIndex:5, pointerEvents:"none" }}>
                      <div style={{ position:"absolute", left:-1, top:-4, width:10, height:10, borderRadius:"50%", background:"#E5484D" }} />
                    </div>
                  )}
                  {evs.length === 0 && (
                    <div style={{ position:"absolute", top:(8 - CAL_HOURS[0]) * CELL_H + 6, left:0, right:0, textAlign:"center", fontFamily:"'Nunito',sans-serif", fontSize:11, color:T.muted }}>Nothing scheduled</div>
                  )}
                  {layoutDayEvents(evs).map(({ ev, lane, lanes }) => {
                    const evTop = (ev.startH - CAL_HOURS[0]) * CELL_H + 2;
                    const evH = Math.max(ev.dur * CELL_H - 4, 20);
                    return (
                      <div key={ev.id} style={{ position:"absolute", top:evTop, left:`calc(${(lane / lanes) * 100}% + 3px)`, width:`calc(${100 / lanes}% - 6px)`, height:evH, borderRadius:8, background:m.color + "EE", overflow:"hidden", zIndex:2, boxShadow:"0 1px 4px rgba(0,0,0,0.18)" }}>
                        <div style={{ padding:"3px 6px", height:"100%", display:"flex", flexDirection:"column", justifyContent:"center" }}>
                          <div style={{ fontSize:12, fontWeight:700, color:"#fff", lineHeight:1.2, textShadow:"0 1px 2px rgba(0,0,0,0.35)", overflow:"hidden", display:"-webkit-box", WebkitLineClamp: evH > 44 ? 3 : 1, WebkitBoxOrient:"vertical" }}>{ev.title}</div>
                          {evH > 34 && <div style={{ fontSize:10, color:"rgba(255,255,255,0.9)", marginTop:1 }}>{fmtClock(ev.startH)} – {fmtClock(ev.startH + ev.dur)}</div>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Temporary calendar profile: Saya Baptism Weekend ─────────────────────────
// Shows Thu–Sun as four side-by-side day columns. Times are Mountain time.
// Automatically disappears after the last day (the app goes back to normal).
const WEEKEND_PROFILE = {
  id: "weekend", name: "Saya Baptism Weekend", emoji: "💧", color: "#2F7FB8", light: "#DCEEFA",
  banner: "🧩 Puzzle Out · all weekend",
  days: [
    { date: "2026-12-03", events: [
      { title: "Smash burgers", startH: 16.75, dur: 1 },
      { title: "Saya game", startH: 17.75, dur: 1 },
      { title: "Bazel game", startH: 18.75, dur: 1 },
    ]},
    { date: "2026-12-04", events: [
      { title: "Camelback + Playground", startH: 10, dur: 3 },
      { title: "Hibachi", startH: 17, dur: 1 },
      { title: "Decorating Nutcrackers", startH: 18, dur: 3 },
      { title: "Football game", startH: 18, dur: 3 },
      { title: "Acai Bowls", startH: 20, dur: 1 },
    ]},
    { date: "2026-12-05", events: [
      { title: "Breakfast – Breakfast burritos", startH: 7.5, dur: 1 },
      { title: "Okrie Soccer", startH: 8.5, dur: 1 },
      { title: "Saya Baptism", startH: 11, dur: 1 },
      { title: "Lunch & Gathering", startH: 12, dur: 3 },
      { title: "Dinner & Movie – The Village", startH: 16, dur: 4 },
    ]},
    { date: "2026-12-06", events: [
      { title: "Waffle & Yoghurt Parfait Bar", startH: 8, dur: 1 },
      { title: "Church", startH: 13, dur: 2 },
      { title: "Giving machine performance", startH: 16, dur: 2 },
      { title: "Pizza Bar + Christmas Devotional", startH: 18, dur: 1.5 },
    ]},
  ],
};
function weekendProfileActive() {
  const d = getMountainToday();
  const t = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
  return t <= WEEKEND_PROFILE.days[WEEKEND_PROFILE.days.length - 1].date;
}

function CalendarPage({ family, events, weekendDays }) {
  const memberMap = Object.fromEntries(family.map(m => [m.id, m]));
  const [view, setView] = useState("day");                                  // the Calendar tab opens on the Day view
  const [weekAnchor, setWeekAnchor] = useState(() => getMountainToday());     // the day shown (Day) / the week it falls in (Week)
  // Bazel, Okrie and Saya are on by default; Mom and Dad can be switched on with their name buttons
  const [visibleIds, setVisibleIds] = useState(() => { const on = family.filter(m => m.defaultOn).map(m => m.id); return new Set(on.length ? on : family.map(m => m.id)); });
  const step = view === "day" ? 1 : 7;
  const profileAvail = weekendProfileActive();
  const [profileOn, setProfileOn] = useState(profileAvail);                 // opens on the weekend profile while it's active
  const profileCols = (weekendDays || WEEKEND_PROFILE.days).map(d => {
    const [y, mo, da] = d.date.split("-").map(Number);
    const dt = new Date(y, mo - 1, da);
    const th = DAY_THEMES[dt.getDay()];
    return { m: { id: d.date, name: `${DAYS_SHORT[dt.getDay()]} ${da}`, emoji: th.emoji, color: th.color },
             evs: d.events.map((e, i) => ({ ...e, id: d.date + i })) };
  });
  const [nowH, setNowH] = useState(mtNowH);
  useEffect(() => { const t = setInterval(() => setNowH(mtNowH()), 60000); return () => clearInterval(t); }, []);
  const weekDates = getWeekDates(weekAnchor);
  const todayStr = getMountainToday().toDateString();
  const calScrollRef = useState(null);
  useEffect(() => {
    if (calScrollRef[0]) calScrollRef[0].scrollTop = 2 * 48;
  }, [calScrollRef[0]]);
  function eventMatchesDate(ev, date) {
    const dow = date.getDay();
    // Support both old single dow and new dows array
    const matchesDow = ev.dows ? ev.dows.includes(dow) : ev.dow === dow;
    if (ev.recurrence === "daily") return true;
    if (ev.recurrence === "weekly") return matchesDow;
    if (ev.recurrence === "monthly") { if (!matchesDow) return false; const rn=ev.dows?ev.dows.find(d=>d<0):null; const wn=rn?Math.abs(rn):1; if (wn===5){const nw=new Date(date);nw.setDate(date.getDate()+7);return nw.getMonth()!==date.getMonth();} return Math.ceil(date.getDate()/7)===wn; }
    if (ev.recurrence === "once" && ev.specificDate) {
      // Compare date strings directly to avoid timezone issues
      const dateStr = `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
      return ev.specificDate === dateStr;
    }
    // Legacy events default to weekly by dow
    return matchesDow;
  }
  const visibleEvents = events.filter(ev => ev.memberIds.some(id => visibleIds.has(id)));
  // Day view: one column per visible person, with that person's events for the day
  const dayCols = family.filter(m => visibleIds.has(m.id)).map(m => ({ m, evs: events.filter(ev => ev.memberIds.includes(m.id) && eventMatchesDate(ev, weekAnchor)) }));

  return (
    <div style={{ display:"flex", flexDirection:"column", height:`calc(100vh - ${T.navH}px - 50px)`, marginTop:"50px", overflow:"hidden", touchAction:"pan-y", fontFamily:"'Fredoka',sans-serif", width:"100vw", marginLeft:0, marginRight:0 }}>
      <div style={{ background:T.white, borderBottom:`2px solid ${T.border}`, padding:"12px 16px 0", flexShrink:0, width:"100%" }}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:10 }}>
          <div style={{ minWidth:0, flex:1 }}>
            <h1 style={{ fontSize: view === "day" ? 21 : 24, fontWeight:700, color:T.text, margin:0, lineHeight:1.15 }}>
              {profileOn ? `${WEEKEND_PROFILE.emoji} ${WEEKEND_PROFILE.name}` : view === "day"
                ? `${DAY_NAMES[weekAnchor.getDay()]}, ${MONTHS[weekAnchor.getMonth()]} ${weekAnchor.getDate()}`
                : `${MONTHS[weekDates[0].getMonth()]} ${weekDates[0].getFullYear()}`}
            </h1>
            {profileOn && <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:12, fontWeight:700, color:WEEKEND_PROFILE.color, marginTop:2 }}>Thu Dec 3 – Sun Dec 6 · {WEEKEND_PROFILE.banner}</div>}
            {!profileOn && view === "day" && (() => {
              const th = DAY_THEMES[weekAnchor.getDay()];
              return <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:12, fontWeight:700, color:th.color, marginTop:2 }}>{th.emoji} {th.label}{weekAnchor.toDateString() === todayStr ? " · Today" : ""}</div>;
            })()}
          </div>
          <div style={{ display:"flex", alignItems:"center", gap:8, flexShrink:0 }}>
            <button onClick={() => { setProfileOn(false); setWeekAnchor(getMountainToday()); }}
              style={{ padding:"7px 14px", borderRadius:99, border:`2px solid ${T.border}`, background:T.white, cursor:"pointer", fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:700, color:T.sub }}>Today</button>
            {!profileOn && <div style={{ display:"inline-flex", borderRadius:99, overflow:"hidden", border:`2px solid ${T.border}`, background:T.stone }}>
              {[["day","Day"],["week","Week"]].map(([v, label]) => (
                <button key={v} onClick={() => setView(v)}
                  style={{ padding:"7px 16px", border:"none", cursor:"pointer", fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:700, background: view === v ? T.text : "transparent", color: view === v ? "#fff" : T.sub }}>{label}</button>
              ))}
            </div>}
          </div>
        </div>
        <div style={{ display:"flex", gap:6, overflowX:"auto", paddingBottom:10 }}>
          {profileAvail && (
            <button onClick={() => setProfileOn(true)}
              style={{ display:"flex", alignItems:"center", gap:6, padding:"6px 14px", borderRadius:99, flexShrink:0, cursor:"pointer", background: profileOn?WEEKEND_PROFILE.light:T.stone, border: profileOn?`2px solid ${WEEKEND_PROFILE.color}`:"2px solid transparent", fontFamily:"'Fredoka',sans-serif" }}>
              <span style={{fontSize:15}}>{WEEKEND_PROFILE.emoji}</span>
              <span style={{ fontSize:14, fontWeight:600, color: profileOn?WEEKEND_PROFILE.color:T.muted, whiteSpace:"nowrap" }}>{WEEKEND_PROFILE.name}</span>
            </button>
          )}
          {family.map(m => {
            const on = !profileOn && visibleIds.has(m.id);
            return (
              <button key={m.id} onClick={() => { if (profileOn) { setProfileOn(false); setVisibleIds(new Set([m.id])); return; } setVisibleIds(s => { const n=new Set(s); n.has(m.id)?n.delete(m.id):n.add(m.id); return n; }); }}
                style={{ display:"flex", alignItems:"center", gap:6, padding:"6px 14px", borderRadius:99, flexShrink:0, cursor:"pointer", background: on?m.light:T.stone, border: on?`2px solid ${m.color}`:"2px solid transparent", fontFamily:"'Fredoka',sans-serif" }}>
                <span style={{fontSize:15}}>{m.emoji}</span>
                <span style={{ fontSize:14, fontWeight:600, color: on?m.color:T.muted }}>{m.name}</span>
              </button>
            );
          })}
        </div>
      </div>
      {/* Left/Right week nav arrows */}
      {!profileOn && <button onClick={() => { const d=new Date(weekAnchor); d.setDate(d.getDate()-step); setWeekAnchor(d); }} style={{
        position:"fixed", left:0, top:"50%", transform:"translateY(-50%)",
        zIndex:50, width:44, height:80, background:T.white,
        border:`2px solid ${T.border}`, borderLeft:"none",
        borderRadius:"0 16px 16px 0",
        display:"flex", alignItems:"center", justifyContent:"center",
        cursor:"pointer", boxShadow:"2px 0 12px rgba(0,0,0,0.08)",
        fontSize:22, color:T.sub, fontWeight:700,
      }}>‹</button>}
      {!profileOn && <button onClick={() => { const d=new Date(weekAnchor); d.setDate(d.getDate()+step); setWeekAnchor(d); }} style={{
        position:"fixed", right:0, top:"50%", transform:"translateY(-50%)",
        zIndex:50, width:44, height:80, background:T.white,
        border:`2px solid ${T.border}`, borderRight:"none",
        borderRadius:"16px 0 0 16px",
        display:"flex", alignItems:"center", justifyContent:"center",
        cursor:"pointer", boxShadow:"-2px 0 12px rgba(0,0,0,0.08)",
        fontSize:22, color:T.sub, fontWeight:700,
      }}>›</button>}
      {profileOn ? (
        <CalendarDayView cols={profileCols} isToday={false} nowH={nowH} scrollH={7} />
      ) : view === "day" ? (
        <CalendarDayView cols={dayCols} isToday={weekAnchor.toDateString() === todayStr} nowH={nowH} />
      ) : (
      <div ref={el => { if(el && calScrollRef[0]!==el) { calScrollRef[0]=el; el.scrollTop=(8-CAL_HOURS[0])*CELL_H; }}} style={{ flex:1, overflowY:"auto", overflowX:"auto", WebkitOverflowScrolling:"touch" }}>
        <div style={{ display:"flex", minWidth:0 }}>
          {/* Time labels column - scrolls with content */}
          <div style={{ width:46, flexShrink:0, borderRight:`1px solid ${T.border}` }}>
            <div style={{ height:90, borderBottom:`2px solid ${T.border}`, background:T.bg, position:"sticky", top:0, zIndex:10, display:"flex", alignItems:"flex-end", justifyContent:"flex-end", paddingRight:6, paddingBottom:6 }}><span style={{ fontSize:9, color:T.muted, fontWeight:600 }}>TIME</span></div>
            {CAL_HOURS.map(h => (
              <div key={h} style={{ height:CELL_H, display:"flex", alignItems:"flex-start", justifyContent:"flex-end", paddingRight:7, paddingTop:5 }}>
                <span style={{ fontSize:10, color:T.muted, fontWeight:600 }}>{h===0?"12a":h>12?`${h-12}p`:h===12?"12p":`${h}a`}</span>
              </div>
            ))}
          </div>

          {/* Day columns */}
          <div style={{ flex:1, display:"flex", minWidth:0 }}>
            {weekDates.map((date, dowIdx) => {
              const isToday = date.toDateString()===todayStr;
              const dayEvs = visibleEvents.filter(ev => eventMatchesDate(ev, date));
              return (
                <div key={dowIdx} style={{ flex:"1 1 0%", minWidth:0, borderRight: dowIdx<6?`1px solid ${T.border}`:"none", position:"relative" }}>
                  {/* Sticky themed day header */}
                  {(() => {
                    const theme = DAY_THEMES[date.getDay()];
                    return (
                      <div style={{
                        position:"sticky", top:0, zIndex:9,
                        borderBottom:`2px solid ${theme.color}44`,
                        overflow:"hidden",
                        minHeight: 90,
                      }}>
                        {/* Background image */}
                        <div style={{
                          position:"absolute", inset:0,
                          backgroundImage:`url(${theme.img})`,
                          backgroundSize:"cover", backgroundPosition:"center",
                          filter:"brightness(0.35)",
                        }} />
                        {/* Gradient overlay */}
                        <div style={{
                          position:"absolute", inset:0,
                          background: theme.grad,
                          opacity:0.7,
                        }} />
                        {/* Content */}
                        <div style={{
                          position:"relative", zIndex:1,
                          display:"flex", flexDirection:"column",
                          alignItems:"center", justifyContent:"center",
                          height:"100%", padding:"8px 4px",
                          minHeight:90,
                        }}>
                          <div style={{ fontSize:22, lineHeight:1, marginBottom:3 }}>{theme.emoji}</div>
                          <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:700, color:"#fff", letterSpacing:0.3, textAlign:"center", lineHeight:1.1 }}>
                            {theme.label}
                          </div>
                          <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:11, color:"rgba(255,255,255,0.75)", marginTop:3, fontWeight:500 }}>
                            {DAYS_SHORT[date.getDay()]} {date.getDate()}
                            {isToday && <span style={{ marginLeft:4, background:"rgba(255,255,255,0.3)", borderRadius:99, padding:"1px 6px", fontSize:9, fontWeight:700 }}>TODAY</span>}
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                  {/* Hour grid */}
                  <div style={{ position:"relative", height:CAL_HOURS.length*CELL_H }}>
                    {CAL_HOURS.map((_,i) => <div key={i} style={{ position:"absolute", top:i*CELL_H, left:0, right:0, borderTop:`1px solid ${T.border}`, height:CELL_H }} />)}
                    {dayEvs.map(ev => {
                      const mColors = ev.memberIds.map(id => memberMap[id]?.color).filter(Boolean);
                      const isMulti = mColors.length > 1;
                      const sStyle = isMulti ? stripeStyle(mColors) : { background: mColors[0]+"DD" };
                      const evTop = (ev.startH - CAL_HOURS[0]) * CELL_H + 2;
                      const evH = Math.max(ev.dur * CELL_H - 4, 18);
                      return (
                        <div key={ev.id} style={{ position:"absolute", top:evTop, left:3, right:3, height:evH, borderRadius:6, ...sStyle, overflow:"hidden", zIndex:2, boxShadow:"0 1px 4px rgba(0,0,0,0.15)" }}>
                          <div style={{ padding:"2px 5px", height:"100%", display:"flex", flexDirection:"column", justifyContent:"center" }}>
                            <div style={{ fontSize:10, fontWeight:700, color:"#fff", lineHeight:1.2, textShadow:"0 1px 2px rgba(0,0,0,0.4)", overflow:"hidden", display:"-webkit-box", WebkitLineClamp:evH>30?3:1, WebkitBoxOrient:"vertical" }}>{ev.title}</div>
                            {evH > 28 && <div style={{ fontSize:9, color:"rgba(255,255,255,0.85)", marginTop:1 }}>{(() => {
                              const h = Math.floor(ev.startH);
                              const m = Math.round((ev.startH - h) * 60);
                              const h12 = h % 12 === 0 ? 12 : h % 12;
                              const ampm = h >= 12 ? "pm" : "am";
                              return `${h12}:${m.toString().padStart(2,'0')}${ampm}`;
                            })()}</div>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      )}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// PAGE 2 — TODAY
// ════════════════════════════════════════════════════════════════════════════
function PersonColumn({ member, tasks, onToggle, points, completions, onRainbowDay, viewDate }) {
  // Rainbow day: earned when all sections that HAVE tasks are fully completed
  // Sections with no tasks are skipped (e.g. empty Learn still allows rainbow)
  // Zone chores can be set to "show but don't block Rainbow Day" (rainbowExempt) in Admin → Zones
  const reqTasks = sec => (tasks[sec] || []).filter(t => !t.rainbowExempt);
  const sectionsWithTasks = CORE_SECTIONS.filter(sec => reqTasks(sec).length > 0);
  const hasAnyCoreTasks = sectionsWithTasks.length > 0;
  const allSectionsWithTasksDone = sectionsWithTasks.every(sec =>
    reqTasks(sec).every(t => !!(completions && completions[t.label + "|" + member.id]))
  );
  const isRainbow = hasAnyCoreTasks && allSectionsWithTasksDone;

  // Fire rainbow day callback when all tasks complete
  const prevRainbow = useState(false);
  useEffect(() => {
    if (isRainbow && !prevRainbow[0] && onRainbowDay && viewDate) {
      const dateStr = `${viewDate.getFullYear()}-${String(viewDate.getMonth()+1).padStart(2,'0')}-${String(viewDate.getDate()).padStart(2,'0')}`;
      onRainbowDay(member.id, dateStr);
    }
    prevRainbow[1](isRainbow);
  }, [isRainbow]);
  const allTaskItems = Object.values(tasks).flat();
  const totalItems = allTaskItems.length;
  const doneItems = allTaskItems.filter(t => !!(completions && completions[t.label + "|" + member.id])).length;

  return (
    <div style={{ minWidth:0, flex:"1 1 0%", display:"flex", flexDirection:"column", borderRight:`2px solid ${T.border}`, background: isRainbow ? RAINBOW_SOFT : T.bg, transition:"background 0.8s ease" }}>
      <div style={{ padding:"10px 10px 8px", flexShrink:0, position:"sticky", top:0, zIndex:5, backgroundImage: isRainbow?RAINBOW_GRAD:"none", background: isRainbow?undefined:T.white, borderBottom:`2px solid ${isRainbow?"transparent":T.border}` }}>
        <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:6 }}>
          <div style={{ width:36, height:36, borderRadius:"50%", background: isRainbow?"rgba(255,255,255,0.35)":member.light, border:`2.5px solid ${isRainbow?"rgba(255,255,255,0.8)":member.color}`, display:"flex", alignItems:"center", justifyContent:"center", fontSize:18, flexShrink:0 }}>{member.emoji}</div>
          <div style={{ flex:1 }}>
            <div style={{ fontFamily:"'Fredoka',sans-serif", fontWeight:700, fontSize:16, color: isRainbow?T.white:T.text, lineHeight:1 }}>{member.name}</div>
            <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:10, color: isRainbow?"rgba(255,255,255,0.85)":T.muted, marginTop:1 }}>{doneItems}/{totalItems} done · ⭐ {points} pts</div>
          </div>
          {isRainbow && <span style={{ fontSize:22 }}>🌈</span>}
        </div>
        <div style={{ background: isRainbow?"rgba(255,255,255,0.3)":T.stone, borderRadius:99, height:10, overflow:"hidden", boxShadow:"inset 0 1px 3px rgba(0,0,0,0.1)" }}>
          <div style={{ width:`${totalItems?(doneItems/totalItems)*100:0}%`, height:"100%", borderRadius:99, background: isRainbow?"#fff":member.color, transition:"width 0.4s ease", boxShadow:`0 1px 4px ${member.color}88` }} />
        </div>
        <div style={{ display:"flex", gap:4, marginTop:6 }}>
          {SECTIONS.map(sec => {
            const done = sectionDone(tasks, sec.id);
            return <div key={sec.id} style={{ flex:1, height:5, borderRadius:99, background: done?sec.color:T.stone, transition:"background 0.3s", boxShadow: done?`0 1px 4px ${sec.color}88`:"none" }} />;
          })}
        </div>
      </div>
      <div style={{ flex:1, overflowY:"scroll", padding:"8px 8px 12px", WebkitOverflowScrolling:"touch", touchAction:"pan-y", userSelect:"none", WebkitUserSelect:"none", cursor:"grab" }}>
        {SECTIONS.map(sec => {
          const isBonus = sec.id === "bonus";
          const isOpen  = sec.id === "open";
          const secTasks = tasks[sec.id] || [];
          if (secTasks.length === 0 && (isBonus || isOpen)) return null; // hide empty bonus/open
          const secTasksWithDone = secTasks.map(t => ({
            ...t,
            done: !!(completions && completions[t.label + "|" + member.id])
          }));
          const doneCnt = secTasksWithDone.filter(t => t.done).length;
          const reqT = secTasksWithDone.filter(t => !t.rainbowExempt);
          const done = !isBonus && !isOpen && reqT.length > 0 && reqT.every(t => t.done);
          // Chores section: separate "every day" chores from "once a week" ones and label each row
          const fOf = t => t.freq || "daily";
          const taskGroups = sec.id === "contribute" ? [
            { key:"daily",  icon:"🔁", title:"Every day",                 items: secTasksWithDone.filter(t => fOf(t) === "daily") },
            { key:"anyday", icon:"📅", title:"Once this week · any day",  items: secTasksWithDone.filter(t => fOf(t) === "weekly" && t.zone) },
            { key:"today",  icon:"📌", title:"Once a week · today",       items: secTasksWithDone.filter(t => fOf(t) === "weekly" && !t.zone) },
            { key:"less",   icon:"🗓️", title:"Monthly & seasonal",        items: secTasksWithDone.filter(t => fOf(t) !== "daily" && fOf(t) !== "weekly") },
          ].filter(g => g.items.length > 0) : [{ key:"all", icon:"", title:"", items: secTasksWithDone }];
          const showGroupHeads = sec.id === "contribute" && taskGroups.length > 1;
          const FREQ_PILL = { daily:"daily", weekly:"weekly", monthly:"monthly", quarterly:"quarterly", "semi-annual":"2× a year", annual:"yearly" };
          return (
            <div key={sec.id} style={{ marginBottom:10 }}>
              <div style={{ borderRadius:"12px 12px 0 0", padding:"8px 10px 6px", background: done?sec.grad:T.white, border:`2px solid ${done?"transparent":T.border}`, borderBottom:"none", display:"flex", alignItems:"center", gap:7 }}>
                <span style={{ fontSize:18 }}>{sec.icon}</span>
                <div style={{ flex:1 }}>
                  <div style={{ fontFamily:"'Fredoka',sans-serif", fontWeight:700, fontSize:14, color: done?"#fff":T.text }}>{sec.label}</div>
                  <div style={{ marginTop:4, background: done?"rgba(255,255,255,0.3)":T.stone, borderRadius:99, height:8, overflow:"hidden" }}>
                    <div style={{ width:`${secTasks.length?(doneCnt/secTasks.length)*100:0}%`, height:"100%", borderRadius:99, background: done?"rgba(255,255,255,0.9)":sec.color, transition:"width 0.4s ease", boxShadow:`0 1px 4px ${sec.color}66` }} />
                  </div>
                </div>
                {done
                  ? <div style={{ background:"rgba(255,255,255,0.3)", color:"#fff", fontFamily:"'Fredoka',sans-serif", fontSize:11, fontWeight:700, padding:"3px 8px", borderRadius:99 }}>🌈 Done!</div>
                  : <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:10, fontWeight:800, color:T.muted }}>{doneCnt}/{secTasks.length}</div>
                }
              </div>
              <div style={{ background: done?`${sec.color}15`:T.white, border:`2px solid ${done?sec.color+"55":T.border}`, borderTop:"none", borderRadius:"0 0 12px 12px", padding:"6px 8px 8px" }}>
                {taskGroups.map(g => (
                  <div key={g.key}>
                    {showGroupHeads && (
                      <div style={{ display:"flex", alignItems:"center", gap:5, margin:"10px 4px 2px", fontFamily:"'Fredoka',sans-serif", fontSize:11, fontWeight:700, color:sec.color, letterSpacing:0.4, textTransform:"uppercase" }}>
                        <span>{g.icon}</span><span>{g.title}</span><span style={{ flex:1, height:1, background:`${sec.color}44` }} />
                      </div>
                    )}
                    {g.items.map(task => (
                      <div key={task.id} onClick={() => onToggle(member.id, sec.id, task.label, task.done)}
                        style={{ display:"flex", alignItems:"center", gap:8, padding:"8px 8px", borderRadius:10, marginTop:4, cursor:"pointer", transition:"all 0.15s", background: task.done?`${sec.color}20`:"transparent" }}>
                        <div style={{ width:22, height:22, borderRadius:"50%", flexShrink:0, border:`2.5px solid ${task.done?sec.color:T.border}`, background: task.done?sec.color:"transparent", display:"flex", alignItems:"center", justifyContent:"center", transition:"all 0.15s" }}>
                          {task.done && <span style={{ color:"#fff", fontSize:11 }}>✓</span>}
                        </div>
                        <span style={{ flex:1, fontFamily:"'Nunito',sans-serif", fontSize:12, fontWeight:600, color: task.done?sec.color:T.text, textDecoration: task.done?"line-through":"none", lineHeight:1.35 }}>{task.label}</span>
                        {sec.id === "contribute" && (
                          <span style={{ fontFamily:"'Nunito',sans-serif", fontSize:9, fontWeight:800, letterSpacing:0.3, textTransform:"uppercase", borderRadius:99, padding:"2px 7px", flexShrink:0, opacity: task.done ? 0.5 : 1,
                            background: fOf(task) === "daily" ? "#E6F0EA" : fOf(task) === "weekly" ? "#EDE7F8" : "#FFF1D6",
                            color:      fOf(task) === "daily" ? "#2D6A4F" : fOf(task) === "weekly" ? "#5B4A8A" : "#92700A" }}>
                            {task.zoneTag ? ((ZONES.find(z => z.id === task.zoneTag) || {}).emoji || "") + " " : ""}{FREQ_PILL[fOf(task)] || fOf(task)}
                          </span>
                        )}
                        {task.bonusPoints > 0 && !task.done && <span style={{ fontFamily:"'Fredoka',sans-serif", fontSize:11, fontWeight:700, color:"#92700A", background:"#FFFBE6", borderRadius:99, padding:"1px 7px", flexShrink:0 }}>+{task.bonusPoints}pt</span>}
                      </div>
                    ))}
                  </div>
                ))}
                {!done && <div style={{ textAlign:"center", marginTop:6, fontFamily:"'Nunito',sans-serif", fontSize:10, color:T.muted }}>Complete all to earn <span style={{ fontWeight:800, color:sec.color }}>+1 pt</span></div>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TodayPage({ family, tasks: dbTasks, choreAssignments, onRainbowDay, customChores, zoneCfg }) {
  const defaultVisible = Object.fromEntries(family.map(m => [m.id, m.defaultOn]));
  const [visible, setVisible] = useState(defaultVisible);
  // Task completions loaded from Supabase per day (moved after viewDate)
  const [taskState, setTaskStateRaw] = useState({});
  const [completions, setCompletions] = useState({});
  // Completions for the zone-rotation week (Sun–Sat) of the day being viewed
  const [weekDone, setWeekDone] = useState({});
  function loadWeekDone() {
    const sun = new Date(viewDate.getFullYear(), viewDate.getMonth(), viewDate.getDate() - viewDate.getDay());
    const sat = new Date(sun.getFullYear(), sun.getMonth(), sun.getDate() + 6);
    SB.getCompletionsRange(ymd(sun), ymd(sat)).then(rows => setWeekDone(buildWeekDone(rows))).catch(() => {});
  }

  function setTaskState(next) {
    const resolved = typeof next === "function" ? next(taskState) : next;
    setTaskStateRaw(resolved);
  }

  async function toggleCompletion(label, memberId, currentlyDone) {
    const dateStr = viewDate.toISOString().slice(0,10);
    const key = label + "|" + memberId;
    if (currentlyDone) {
      await SB.deleteCompletion(label, memberId, dateStr);
      setCompletions(prev => { const n={...prev}; delete n[key]; return n; });
    } else {
      await SB.addCompletion(label, memberId, dateStr);
      setCompletions(prev => ({ ...prev, [key]: true }));
    }
    loadWeekDone();
  }
  const [viewDate, setViewDate] = useState(getMountainToday());

  function prevDay() { setViewDate(d => { const n=new Date(d); n.setDate(n.getDate()-1); return n; }); }
  function nextDay() { setViewDate(d => { const n=new Date(d); n.setDate(n.getDate()+1); return n; }); }
  const isToday = viewDate.toDateString() === getMountainToday().toDateString();

  // Reload the week's completions when the viewed day moves into a different Sun–Sat week
  useEffect(() => { loadWeekDone(); }, [ymd(new Date(viewDate.getFullYear(), viewDate.getMonth(), viewDate.getDate() - viewDate.getDay()))]);

  // Load completions from Supabase when date changes
  useEffect(() => {
    const dateStr = viewDate.toISOString().slice(0,10);
    SB.getCompletions(dateStr).then(rows => {
      const map = {};
      (rows||[]).forEach(r => { map[r.task_label + "|" + r.member_id] = true; });
      setCompletions(map);
    });
  }, [viewDate]);

  async function toggleTask(memberId, secId, taskLabel, currentlyDone) {
    await toggleCompletion(taskLabel, memberId, currentlyDone);
  }

  const activeMembers = family.filter(m => visible[m.id]);
  const allKidsRainbow = family.filter(m => m.defaultOn).every(m => allSectionsDone(taskState[m.id]||{}));

  return (
    <div style={{ display:"flex", flexDirection:"column", height:`calc(100vh - ${T.navH}px - 50px)`, marginTop:"50px", overflow:"hidden", touchAction:"pan-y", fontFamily:"'Fredoka',sans-serif", width:"100vw", marginLeft:0, marginRight:0 }}>
      <div style={{ borderBottom:`2px solid ${T.border}`, padding:"10px 14px", flexShrink:0, background: allKidsRainbow?"none":T.white, backgroundImage: allKidsRainbow?RAINBOW_GRAD:"none", transition:"all 0.8s ease" }}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:8 }}>
          <div>
            <div style={{ fontSize:11, fontWeight:600, color: allKidsRainbow?"rgba(255,255,255,0.75)":T.muted, letterSpacing:0.5 }}>{viewDate.toLocaleDateString("en-US",{weekday:"long",month:"long",day:"numeric"})}</div>
            <div style={{ fontSize:22, fontWeight:700, color: allKidsRainbow?T.white:T.text, marginTop:1 }}>{allKidsRainbow?"🌈 Everyone earned a Rainbow Day!":"Today's Tasks"}</div>
          </div>
        </div>
        <div style={{ display:"flex", gap:6, overflowX:"auto" }}>
          {family.map(m => {
            const on = visible[m.id];
            const rainbow = allSectionsDone(taskState[m.id]||{});
            return (
              <button key={m.id} onClick={() => setVisible(v => ({...v,[m.id]:!v[m.id]}))}
                style={{ display:"flex", alignItems:"center", gap:5, padding:"6px 12px", borderRadius:99, flexShrink:0, cursor:"pointer", transition:"all 0.15s", background: on?m.light:T.stone, border: on?`2px solid ${m.color}`:"2px solid transparent" }}>
                <span style={{fontSize:14}}>{m.emoji}</span>
                <span style={{ fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:600, color: on?m.color:T.muted }}>{m.name}</span>
                {rainbow && <span style={{fontSize:12}}>🌈</span>}
              </button>
            );
          })}
        </div>
      </div>
      {/* Left/Right day nav arrows */}
      <button onClick={prevDay} style={{
        position:"fixed", left:0, top:"50%", transform:"translateY(-50%)",
        zIndex:50, width:44, height:80, background:T.white,
        border:`2px solid ${T.border}`, borderLeft:"none",
        borderRadius:"0 16px 16px 0",
        display:"flex", alignItems:"center", justifyContent:"center",
        cursor:"pointer", boxShadow:"2px 0 12px rgba(0,0,0,0.08)",
        fontSize:22, color:T.sub, fontWeight:700,
      }}>‹</button>
      <button onClick={nextDay} style={{
        position:"fixed", right:0, top:"50%", transform:"translateY(-50%)",
        zIndex:50, width:44, height:80, background:T.white,
        border:`2px solid ${T.border}`, borderRight:"none",
        borderRadius:"16px 0 0 16px",
        display:"flex", alignItems:"center", justifyContent:"center",
        cursor:"pointer", boxShadow:"-2px 0 12px rgba(0,0,0,0.08)",
        fontSize:22, color:T.sub, fontWeight:700,
      }}>›</button>
      {activeMembers.length === 0 ? (
        <div style={{ flex:1, display:"flex", alignItems:"center", justifyContent:"center", color:T.muted, fontSize:16, fontFamily:"'Fredoka',sans-serif" }}>Tap a name above to see their tasks 👆</div>
      ) : (
        <div style={{ flex:1, display:"flex", overflowX:"auto", overflowY:"hidden", WebkitOverflowScrolling:"touch", touchAction:"pan-x", width:"100vw", alignItems:"stretch" }}>
          {activeMembers.map(m => {
            // Merge stored tasks with auto-generated chore tasks for today
            const choreTasks = getContributeTasksForMember(m.id, viewDate, choreAssignments, customChores, zoneCfg, weekDone);
            // Use tasks from Supabase, filtered by recurrence for viewDate
            const dbMemberTasks = dbTasks[m.id] || { learn:[], exercise:[], contribute:[], goals:[] };
            function filterByDate(taskList) {
              const dateStr = `${viewDate.getFullYear()}-${String(viewDate.getMonth()+1).padStart(2,'0')}-${String(viewDate.getDate()).padStart(2,'0')}`;
              return taskList.filter(t => {
                if (!t.recurrence || t.recurrence === "daily") return true;
                if (t.recurrence === "weekly") return (t.dows||[]).includes(viewDate.getDay());
                if (t.recurrence === "once" && t.specificDate) return t.specificDate === dateStr;
                return true;
              });
            }
            const mergedTasks = {
              learn:      filterByDate(dbMemberTasks.learn || []),
              exercise:   filterByDate(dbMemberTasks.exercise || []),
              goals:      filterByDate(dbMemberTasks.goals || []),
              contribute: choreTasks.length > 0 ? choreTasks : filterByDate(dbMemberTasks.contribute || []),
              // Bonus: filter by date like normal tasks
              bonus:      filterByDate(dbMemberTasks.bonus || []),
              // Open tasks: always show all (no date filter - they persist until done)
              open:       (dbMemberTasks.open || []),
            };
            const memberPts = CORE_SECTIONS.filter(s => {
              const items = mergedTasks[s.id] || [];
              return items.length > 0 && items.every(t => !!(completions && completions[t.label + "|" + m.id]));
            }).length;
            return <PersonColumn key={m.id} member={m} tasks={mergedTasks} onToggle={toggleTask} points={memberPts} completions={completions} onRainbowDay={onRainbowDay} viewDate={viewDate} />;
          })}
        </div>
      )}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// PAGE 3 — PROGRESS
// ════════════════════════════════════════════════════════════════════════════

// Colored ring SVG around the Christ portrait — 4 arc segments
function ColorRing({ size = 100 }) {
  const cx = size / 2, cy = size / 2;
  const r = size / 2 - 5;
  const colors = ["#4D96FF","#FF9F45","#FF6B6B","#6BCB77"]; // matching quad colors
  const segments = colors.length;
  const gap = 4; // degrees gap between segments

  function arcPath(startDeg, endDeg) {
    const toRad = d => (d - 90) * Math.PI / 180;
    const x1 = cx + r * Math.cos(toRad(startDeg));
    const y1 = cy + r * Math.sin(toRad(startDeg));
    const x2 = cx + r * Math.cos(toRad(endDeg));
    const y2 = cy + r * Math.sin(toRad(endDeg));
    const large = endDeg - startDeg > 180 ? 1 : 0;
    return `M ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2}`;
  }

  const segDeg = 360 / segments;
  return (
    <svg width={size} height={size} style={{ position:"absolute", top:0, left:0 }}>
      {colors.map((color, i) => {
        const startDeg = i * segDeg + gap / 2;
        const endDeg = (i + 1) * segDeg - gap / 2;
        return (
          <path key={i} d={arcPath(startDeg, endDeg)} fill="none" stroke={color} strokeWidth="6" strokeLinecap="round" />
        );
      })}
    </svg>
  );
}

function GoalsQuadrant({ family, goals, setGoals, dbGoalRows, activeMember }) {
  const [completedGoals, setCompletedGoals] = useState([]); // { label, quadrant, memberId, date }
  const [celebration, setCelebration] = useState(null); // { label }
  const memberGoals = goals[activeMember.id] || {};

  // Load completed goals from localStorage per member
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("familyos_completedGoals") || "[]");
      setCompletedGoals(saved);
    } catch {}
  }, []);

  function saveCompleted(list) {
    setCompletedGoals(list);
    try { localStorage.setItem("familyos_completedGoals", JSON.stringify(list)); } catch {}
  }

  async function completeGoal(memberId, quadId, goalLabel) {
    // Remove from active goals
    if (setGoals) {
      setGoals(prev => ({
        ...prev,
        [memberId]: {
          ...prev[memberId],
          [quadId]: (prev[memberId]?.[quadId] || []).filter(g => g !== goalLabel),
        },
      }));
      // Delete from Supabase
      if (dbGoalRows) {
        const row = dbGoalRows.find(r => r.member_id === memberId && r.quadrant === quadId && r.label === goalLabel);
        if (row) await SB.deleteGoal(row.id);
      }
    }
    // Add to completed list
    const dateStr = new Date().toLocaleDateString("en-US", { month:"short", day:"numeric", year:"numeric" });
    const newCompleted = [{ label:goalLabel, quadrant:quadId, memberId, date:dateStr }, ...completedGoals];
    saveCompleted(newCompleted);
    // Trigger celebration
    setCelebration({ label: goalLabel });
    setTimeout(() => setCelebration(null), 3500);
  }

  const memberCompleted = completedGoals.filter(g => g.memberId === activeMember.id);

  return (
    <div style={{ position:"relative" }}>

      {/* 🎉 Celebration Overlay */}
      {celebration && (
        <div style={{
          position:"fixed", inset:0, zIndex:9999,
          display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center",
          pointerEvents:"none",
        }}>
          {/* Dark backdrop */}
          <div style={{ position:"absolute", inset:0, background:"rgba(0,0,0,0.45)", animation:"fadeInOut 3.5s ease forwards" }} />

          {/* Balloons */}
          {Array.from({length:12}).map((_,i) => (
            <div key={i} style={{
              position:"absolute",
              bottom:-60,
              left:`${8 + i*7.5}%`,
              fontSize: 28 + (i%3)*8,
              animation:`balloon${i%3} ${2.5+i*0.15}s ease-out forwards`,
              animationDelay:`${i*0.08}s`,
            }}>
              {["🎈","🎉","🌟","✨","🏆","💫"][i%6]}
            </div>
          ))}

          {/* Big message */}
          <div style={{
            position:"relative", zIndex:1,
            background:"linear-gradient(135deg,#FF6B6B,#FFD93D,#6BCB77,#4D96FF)",
            borderRadius:28, padding:"32px 48px", textAlign:"center",
            boxShadow:"0 20px 60px rgba(0,0,0,0.3)",
            animation:"popIn 0.5s cubic-bezier(0.34,1.56,0.64,1) forwards",
          }}>
            <div style={{ fontSize:56, marginBottom:8 }}>🏆</div>
            <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:42, fontWeight:700, color:"#fff", textShadow:"0 2px 8px rgba(0,0,0,0.2)", lineHeight:1.1 }}>
              Goal Achieved!
            </div>
            <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:18, color:"rgba(255,255,255,0.9)", marginTop:10, maxWidth:280 }}>
              "{celebration.label}"
            </div>
            <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:24, color:"rgba(255,255,255,0.85)", marginTop:8 }}>
              🌟 Nice Job! 🌟
            </div>
          </div>

          <style>{`
            @keyframes popIn { from { transform:scale(0.3) rotate(-5deg); opacity:0; } to { transform:scale(1) rotate(0deg); opacity:1; } }
            @keyframes fadeInOut { 0%{opacity:0} 10%{opacity:1} 80%{opacity:1} 100%{opacity:0} }
            @keyframes balloon0 { from{transform:translateY(0) rotate(-10deg);opacity:0} 20%{opacity:1} to{transform:translateY(-110vh) rotate(10deg);opacity:0.8} }
            @keyframes balloon1 { from{transform:translateY(0) rotate(5deg);opacity:0} 20%{opacity:1} to{transform:translateY(-115vh) rotate(-8deg);opacity:0.8} }
            @keyframes balloon2 { from{transform:translateY(0) rotate(-3deg);opacity:0} 20%{opacity:1} to{transform:translateY(-105vh) rotate(12deg);opacity:0.8} }
          `}</style>
        </div>
      )}

      {/* Title */}
      <div style={{ textAlign:"center", marginBottom:14 }}>
        <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:26, fontWeight:700, color:"#FF6B6B", letterSpacing:1 }}>MY GOALS</div>
        <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:11, color:T.sub, fontStyle:"italic", marginTop:2, lineHeight:1.4 }}>
          "Jesus increased in wisdom and stature,<br/>and in favour with God and man." Luke 2:52
        </div>
      </div>

      {/* 2×2 grid with center portrait */}
      <div style={{ position:"relative", background:T.white, borderRadius:16, overflow:"hidden", border:`2px solid ${T.border}` }}>
        <div style={{ position:"absolute", top:"50%", left:0, right:0, height:1, background:T.border, zIndex:1, transform:"translateY(-0.5px)" }} />
        <div style={{ position:"absolute", left:"50%", top:0, bottom:0, width:1, background:T.border, zIndex:1, transform:"translateX(-0.5px)" }} />
        <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr" }}>
          {QUAD.map((q, qi) => {
            const isLeft = qi % 2 === 0;
            const isTop  = qi < 2;
            const completedLabels = new Set(completedGoals.filter(g => g.memberId===activeMember.id && g.quadrant===q.id).map(g=>g.label));
            const qGoals = (memberGoals[q.id] || []).filter(g => !completedLabels.has(g));
            const labelStyle = {
              fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:700,
              color:q.color, letterSpacing:0.5, textTransform:"uppercase",
              position:"absolute",
              ...(isTop ? { top:10 } : { bottom:10 }),
              ...(isLeft ? { left:12 } : { right:12, textAlign:"right" }),
            };
            return (
              <div key={q.id} style={{
                position:"relative", minHeight:150,
                padding: isTop
                  ? (isLeft ? "36px 70px 24px 14px" : "36px 14px 24px 70px")
                  : (isLeft ? "24px 70px 36px 14px" : "24px 14px 36px 70px"),
              }}>
                <div style={labelStyle}>{q.label}</div>
                <div>
                  {qGoals.length === 0 ? (
                    <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:11, color:T.muted, fontStyle:"italic" }}>No goals yet</div>
                  ) : (
                    qGoals.map((g, i) => (
                      <div key={i} style={{ display:"flex", alignItems:"flex-start", gap:6, marginBottom:7, cursor:"pointer" }}
                        onClick={() => completeGoal(activeMember.id, q.id, g)}>
                        {/* Checkbox */}
                        <div style={{
                          width:16, height:16, borderRadius:5, border:`2px solid ${q.color}`,
                          flexShrink:0, marginTop:2, display:"flex", alignItems:"center",
                          justifyContent:"center", background:"transparent", transition:"all 0.15s",
                        }}>
                          <div style={{ width:8, height:8, borderRadius:2, background:"transparent" }} />
                        </div>
                        <span style={{ fontFamily:"'Nunito',sans-serif", fontSize:12, fontWeight:600, color:T.text, lineHeight:1.45 }}>{g}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Christ portrait */}
        <div style={{ position:"absolute", top:"50%", left:"50%", transform:"translate(-50%,-50%)", zIndex:10, width:90, height:90 }}>
          <ColorRing size={90} />
          <div style={{ position:"absolute", top:"50%", left:"50%", transform:"translate(-50%,-50%)", width:68, height:68, borderRadius:"50%", background:"linear-gradient(160deg, #F5E6C8 0%, #D4A76A 50%, #8B6340 100%)", border:"3px solid #fff", display:"flex", alignItems:"center", justifyContent:"center", overflow:"hidden", boxShadow:"0 3px 16px rgba(0,0,0,0.18)" }}>
            <svg width="68" height="68" viewBox="0 0 68 68" style={{ position:"absolute", top:0, left:0 }}>
              <circle cx="34" cy="34" r="34" fill="#C8935A"/>
              <ellipse cx="34" cy="18" rx="18" ry="16" fill="#6B3A1F"/>
              <ellipse cx="34" cy="42" rx="20" ry="28" fill="#6B3A1F"/>
              <ellipse cx="34" cy="32" rx="13" ry="16" fill="#D4A46A"/>
              <ellipse cx="29" cy="30" rx="2" ry="2.5" fill="#3B2010"/>
              <ellipse cx="39" cy="30" rx="2" ry="2.5" fill="#3B2010"/>
              <path d="M34 33 Q32 37 34 38 Q36 37 34 33" fill="#B8845A" opacity="0.6"/>
              <path d="M30 41 Q34 44 38 41" stroke="#9B6040" strokeWidth="1.5" fill="none" strokeLinecap="round"/>
              <ellipse cx="34" cy="46" rx="10" ry="8" fill="#6B3A1F"/>
              <path d="M14 68 Q20 55 34 52 Q48 55 54 68 Z" fill="#E8E0D0"/>
              <circle cx="34" cy="20" r="16" fill="none" stroke="#FFD700" strokeWidth="1" opacity="0.4"/>
            </svg>
          </div>
        </div>
      </div>

      {/* Completed Goals */}
      {memberCompleted.length > 0 && (
        <div style={{ marginTop:20 }}>
          <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:12 }}>
            <span style={{ fontSize:20 }}>✅</span>
            <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:18, fontWeight:700, color:T.text }}>Achieved Goals</div>
            <div style={{ background:"#2D7A56", color:"#fff", borderRadius:99, padding:"2px 10px", fontFamily:"'Fredoka',sans-serif", fontSize:12, fontWeight:700 }}>{memberCompleted.length}</div>
          </div>
          <div style={{ display:"flex", flexDirection:"column", gap:8 }}>
            {memberCompleted.map((g, i) => {
              const quad = QUAD.find(q => q.id === g.quadrant);
              return (
                <div key={i} style={{ background:"#F0FDF4", border:"1.5px solid #86EFAC", borderRadius:12, padding:"10px 14px", display:"flex", alignItems:"center", gap:10 }}>
                  <span style={{ fontSize:20 }}>🏆</span>
                  <div style={{ flex:1 }}>
                    <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:13, fontWeight:700, color:T.text, textDecoration:"line-through", opacity:0.7 }}>{g.label}</div>
                    <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:11, color:T.muted, marginTop:2 }}>{quad?.label || g.quadrant} · Achieved {g.date}</div>
                  </div>
                  <span style={{ fontSize:16 }}>✨</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function ProgressPage({ family, goals, setGoals, streaks, weekPts, rainbowDays, allCompletions, tasks, dbGoalRows, choreAssignments }) {
  const [activeMember, setActiveMember] = useState(family[0]);

  // ── Real Badge Engine ─────────────────────────────────────────────────────
  // Badge definitions: { id, emoji, label, desc, category, check(stats) }
  const BADGE_DEFS = [
    // 🌈 Rainbow Day badges
    { id:"rd_first",    emoji:"🌱", label:"First Rainbow",    desc:"Earned your first Rainbow Day",         category:"rainbow",    check: s => s.totalRainbow >= 1 },
    { id:"rd_3",        emoji:"🌈", label:"Triple Rainbow",   desc:"3 Rainbow Days",                        category:"rainbow",    check: s => s.totalRainbow >= 3 },
    { id:"rd_7",        emoji:"⭐", label:"Week of Rainbows", desc:"7 Rainbow Days total",                  category:"rainbow",    check: s => s.totalRainbow >= 7 },
    { id:"rd_14",       emoji:"🌟", label:"Two Week Warrior", desc:"14 Rainbow Days total",                 category:"rainbow",    check: s => s.totalRainbow >= 14 },
    { id:"rd_30",       emoji:"🏆", label:"Rainbow Champion", desc:"30 Rainbow Days total",                 category:"rainbow",    check: s => s.totalRainbow >= 30 },
    { id:"rd_streak3",  emoji:"🔥", label:"On Fire",          desc:"3 Rainbow Days in a row",               category:"rainbow",    check: s => s.streak >= 3 },
    { id:"rd_streak7",  emoji:"💥", label:"Unstoppable",      desc:"7 Rainbow Days in a row",               category:"rainbow",    check: s => s.streak >= 7 },
    { id:"rd_week7",    emoji:"📅", label:"Perfect Week",     desc:"7 Rainbow Days in the last 7 days",     category:"rainbow",    check: s => s.rdWeek >= 7 },

    // 📖 Learn badges
    { id:"lrn_first",   emoji:"📚", label:"First Lesson",     desc:"Completed Learn tasks for the first time", category:"learn",  check: s => s.learnDays >= 1 },
    { id:"lrn_7",       emoji:"🎓", label:"Scholar",          desc:"Completed Learn tasks 7 days",           category:"learn",   check: s => s.learnDays >= 7 },
    { id:"lrn_14",      emoji:"🧠", label:"Deep Thinker",     desc:"Completed Learn tasks 14 days",          category:"learn",   check: s => s.learnDays >= 14 },
    { id:"lrn_30",      emoji:"🏫", label:"Lifelong Learner", desc:"Completed Learn tasks 30 days",          category:"learn",   check: s => s.learnDays >= 30 },

    // 💪 Exercise badges
    { id:"ex_first",    emoji:"🌿", label:"First Workout",    desc:"Completed Exercise tasks for the first time", category:"exercise", check: s => s.exerciseDays >= 1 },
    { id:"ex_7",        emoji:"💪", label:"Getting Strong",   desc:"Completed Exercise 7 days",              category:"exercise", check: s => s.exerciseDays >= 7 },
    { id:"ex_14",       emoji:"🏃", label:"On the Move",      desc:"Completed Exercise 14 days",             category:"exercise", check: s => s.exerciseDays >= 14 },
    { id:"ex_30",       emoji:"🏅", label:"Athlete",          desc:"Completed Exercise 30 days",             category:"exercise", check: s => s.exerciseDays >= 30 },

    // 🤝 Contribute badges
    { id:"con_first",   emoji:"✨", label:"Helping Hand",     desc:"Completed Contribute tasks for the first time", category:"contribute", check: s => s.contributeDays >= 1 },
    { id:"con_7",       emoji:"🏠", label:"Home Hero",        desc:"Contributed 7 days",                    category:"contribute", check: s => s.contributeDays >= 7 },
    { id:"con_14",      emoji:"⭐", label:"Team Player",      desc:"Contributed 14 days",                   category:"contribute", check: s => s.contributeDays >= 14 },
    { id:"con_30",      emoji:"👑", label:"Family MVP",       desc:"Contributed 30 days",                   category:"contribute", check: s => s.contributeDays >= 30 },

    // 🎯 Goal badges
    { id:"goal_set",    emoji:"🗺️", label:"Goal Setter",      desc:"Created at least one Goal task",        category:"goals",   check: s => s.goalsSet >= 1 },
    { id:"goal_5set",   emoji:"🧭", label:"Visionary",        desc:"Created 5 or more Goal tasks",          category:"goals",   check: s => s.goalsSet >= 5 },
    { id:"goal_first",  emoji:"🎯", label:"On Target",        desc:"Completed Goal tasks for the first time", category:"goals", check: s => s.goalsDays >= 1 },
    { id:"goal_7",      emoji:"🚀", label:"Dream Chaser",     desc:"Completed Goal tasks 7 days",           category:"goals",   check: s => s.goalsDays >= 7 },
    { id:"goal_14",     emoji:"💫", label:"Goal Crusher",     desc:"Completed Goal tasks 14 days",          category:"goals",   check: s => s.goalsDays >= 14 },
    { id:"goal_30",     emoji:"🌠", label:"Legend",           desc:"Completed Goal tasks 30 days",          category:"goals",   check: s => s.goalsDays >= 30 },
  ];

  const CATEGORY_COLORS = {
    rainbow:    { bg:"#F3E5FF", border:"#C77DFF44", text:"#7B3FA0", label:"🌈 Rainbow Days" },
    learn:      { bg:"#E0EDFF", border:"#4D96FF44", text:"#2A5FA8", label:"📖 Learn" },
    exercise:   { bg:"#E5F7E8", border:"#6BCB7744", text:"#2D7A3D", label:"💪 Exercise" },
    contribute: { bg:"#FFF0E0", border:"#FF9F4544", text:"#A85A00", label:"🤝 Chores" },
    goals:      { bg:"#FFF0F8", border:"#FF69B444", text:"#A0306A", label:"🎯 Goals" },
  };

  function getMemberStats(memberId) {
    const memberComps = (allCompletions||[]).filter(c => c.member_id === memberId);
    // Get unique dates where each section had at least one completion
    const datesBySection = { learn:new Set(), exercise:new Set(), contribute:new Set(), goals:new Set() };
    memberComps.forEach(c => {
      // We need to determine which section this task belongs to
      const memberTasks = tasks[memberId] || {};
      for (const sec of ["learn","exercise","contribute","goals"]) {
        if ((memberTasks[sec]||[]).some(t => t.label === c.task_label)) {
          datesBySection[sec].add(c.completed_date);
        }
      }
    });
    const memberRd = (rainbowDays||[]).filter(r => r.member_id === memberId);
    const now = new Date();
    const weekAgo = new Date(now); weekAgo.setDate(now.getDate()-7);
    const memberGoals = tasks[memberId]?.goals || [];
    return {
      totalRainbow:   memberRd.length,
      streak:         streaks[memberId] || 0,
      rdWeek:         memberRd.filter(r => new Date(r.date+"T00:00:00") >= weekAgo).length,
      learnDays:      datesBySection.learn.size,
      exerciseDays:   datesBySection.exercise.size,
      contributeDays: datesBySection.contribute.size,
      goalsDays:      datesBySection.goals.size,
      goalsSet:       memberGoals.length,
    };
  }

  function getEarnedBadges(memberId) {
    const stats = getMemberStats(memberId);
    return BADGE_DEFS.filter(b => b.check(stats));
  }

  const streak  = streaks[activeMember.id]  || 0;
  function ds(d){return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;}
  function computePtsForMember(memberId,fromStr,toStr){
    const mc=(allCompletions||[]).filter(c=>c.member_id===memberId&&c.completed_date>=fromStr&&c.completed_date<=toStr);
    if(!mc.length)return 0;
    const byDate={};
    mc.forEach(c=>{if(!byDate[c.completed_date])byDate[c.completed_date]=[];byDate[c.completed_date].push(c.task_label);});
    const mt=tasks[memberId]||{};
    const bm=new Map((mt.bonus||[]).map(t=>[t.label,t.bonusPoints||1]));
    const ak=new Set([...(mt.learn||[]),...(mt.exercise||[]),...(mt.goals||[]),...(mt.bonus||[]),...(mt.open||[])].map(t=>t.label));
    let total=0;
    Object.entries(byDate).forEach(([ds,labels])=>{
      const dow=new Date(ds+"T00:00:00").getDay();
      function done(list){const a=(list||[]).filter(t=>!t.recurrence||t.recurrence==="daily"||(t.recurrence==="weekly"&&(t.dows||[]).includes(dow))||(t.recurrence==="once"&&t.specificDate===ds));return a.length>0&&a.every(t=>labels.includes(t.label));}
      if(done(mt.learn))total+=1;
      if(done(mt.exercise))total+=1;
      if(done(mt.goals))total+=1;
      if(labels.some(l=>!ak.has(l)))total+=1;
      labels.forEach(l=>{if(bm.has(l))total+=bm.get(l);});
    });
    return total;
  }
  const todayD=getMountainToday(),todayS=ds(todayD);
  const sunD=new Date(todayD);sunD.setDate(todayD.getDate()-todayD.getDay());
  const satD=new Date(sunD);satD.setDate(sunD.getDate()+6);
  const lSunD=new Date(sunD);lSunD.setDate(sunD.getDate()-7);
  const lSatD=new Date(lSunD);lSatD.setDate(lSunD.getDate()+6);
  const todayPts=computePtsForMember(activeMember.id,todayS,todayS);
  const wPts=computePtsForMember(activeMember.id,ds(sunD),ds(satD));
  const lastWeekPts=computePtsForMember(activeMember.id,ds(lSunD),ds(lSatD));
  const earnedBadges = getEarnedBadges(activeMember.id);

  return (
    <div style={{ display:"flex", flexDirection:"column", height:`calc(100vh - ${T.navH}px - 50px)`, marginTop:"50px", overflow:"hidden", touchAction:"pan-y", fontFamily:"'Fredoka',sans-serif", width:"100vw", marginLeft:0, marginRight:0 }}>
      {/* Member selector */}
      <div style={{ background:T.white, borderBottom:`2px solid ${T.border}`, display:"flex", overflowX:"auto", padding:"10px 12px", gap:8, flexShrink:0 }}>
        {family.map(m => {
          const active = m.id===activeMember.id;
          return (
            <button key={m.id} onClick={() => setActiveMember(m)} style={{ display:"flex", alignItems:"center", gap:7, padding:"8px 16px", borderRadius:99, flexShrink:0, cursor:"pointer", transition:"all 0.15s", background: active?m.color:T.stone, border: active?`2px solid ${m.color}`:"2px solid transparent" }}>
              <span style={{fontSize:17}}>{m.emoji}</span>
              <span style={{ fontFamily:"'Fredoka',sans-serif", fontSize:14, fontWeight:700, color: active?"#fff":T.sub }}>{m.name}</span>
            </button>
          );
        })}
      </div>

      <div style={{ flex:1, overflowY:"scroll", overflowX:"hidden", padding:"16px 16px 80px", WebkitOverflowScrolling:"touch", touchAction:"pan-y", msOverflowStyle:"none" }}>

        {/* ── Badge Showcase — compact emoji strip at top ── */}
        {(() => {
           const earned = getEarnedBadges(activeMember.id);
           return (
             <div style={{ background:T.white, borderRadius:18, border:`2px solid ${T.border}`, padding:"14px 16px", marginBottom:14 }}>
               <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:10 }}>
                 <div style={{ display:"flex", alignItems:"center", gap:8 }}>
                   <span style={{ fontSize:18 }}>🏅</span>
                   <span style={{ fontFamily:"'Fredoka',sans-serif", fontSize:16, fontWeight:700, color:T.text }}>
                     {activeMember.name}'s Badges
                   </span>
                 </div>
                 <div style={{ background:activeMember.color, color:"#fff", borderRadius:99, padding:"2px 10px", fontFamily:"'Fredoka',sans-serif", fontSize:12, fontWeight:700 }}>
                   {earned.length}/{BADGE_DEFS.length}
                 </div>
               </div>
               {earned.length === 0 ? (
                 <div style={{ textAlign:"center", padding:"8px 0", fontFamily:"'Nunito',sans-serif", fontSize:13, color:T.muted }}>
                   🌱 Complete tasks to earn badges!
                 </div>
               ) : (
                 <div style={{ display:"flex", flexWrap:"wrap", gap:6 }}>
                   {earned.map(b => (
                     <div key={b.id} title={`${b.label}: ${b.desc}`} style={{ width:44, height:44, borderRadius:12, background:`${activeMember.color}18`, border:`1.5px solid ${activeMember.color}44`, display:"flex", alignItems:"center", justifyContent:"center", fontSize:22, cursor:"default", boxShadow:"0 1px 4px rgba(0,0,0,0.08)" }}>
                       {b.emoji}
                     </div>
                   ))}
                   {BADGE_DEFS.filter(b => !earned.some(e=>e.id===b.id)).map(b => (
                     <div key={b.id} title={`${b.label}: ${b.desc}`} style={{ width:44, height:44, borderRadius:12, background:"rgba(0,0,0,0.04)", border:"1.5px solid rgba(0,0,0,0.08)", display:"flex", alignItems:"center", justifyContent:"center", fontSize:22, opacity:0.2, cursor:"default", filter:"grayscale(1)" }}>
                       {b.emoji}
                     </div>
                   ))}
                 </div>
               )}
             </div>
           );
        })()}

        {/* Rainbow Streak + Stats */}
        {(() => {
          const memberRd = (rainbowDays||[]).filter(r => r.member_id === activeMember.id);
          const now = new Date();
          const weekAgo  = new Date(now); weekAgo.setDate(now.getDate()-7);
          const monthAgo = new Date(now); monthAgo.setDate(now.getDate()-30);
          const rdWeek  = memberRd.filter(r => new Date(r.date+"T00:00:00") >= weekAgo).length;
          const rdMonth = memberRd.filter(r => new Date(r.date+"T00:00:00") >= monthAgo).length;

          // Build last-7-days grid
          const last7 = Array.from({length:7}, (_,i) => {
            const d = new Date(now); d.setDate(now.getDate() - (6-i));
            const dStr = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
            const dayLabel = ["Su","Mo","Tu","We","Th","Fr","Sa"][d.getDay()];
            const earned = memberRd.some(r => r.date === dStr);
            return { dStr, dayLabel, earned, isToday: d.toDateString()===new Date().toDateString() };
          });

          return (<>
            {/* Streak card */}
            <div style={{ borderRadius:22, overflow:"hidden", marginBottom:12, padding:"18px 20px 14px", position:"relative", background:"linear-gradient(135deg,#1A2F4B,#0F1E30)" }}>
              {[["12%",18],["35%",42],["58%",12],["78%",55],["90%",28]].map(([left,top],i) => (
                <div key={i} style={{ position:"absolute", top:`${top}%`, left, width:2, height:2, background:"#fff", borderRadius:"50%", opacity:0.3 }} />
              ))}
              <div style={{ position:"relative", zIndex:1 }}>
                <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:14 }}>
                  <div>
                    <div style={{ fontSize:11, fontWeight:600, color:"rgba(255,255,255,0.4)", letterSpacing:1, textTransform:"uppercase", marginBottom:5 }}>Rainbow Day Streak</div>
                    <div style={{ fontSize:34, fontWeight:700, color:"#fff", lineHeight:1 }}>
                      {streak > 0 ? `🔥 ${streak}-Day Streak` : "🌈 Start your streak!"}
                    </div>
                    {streak > 0 && <div style={{ fontSize:12, color:"rgba(255,255,255,0.45)", marginTop:4 }}>Complete all 4 sections every day to keep it going</div>}
                  </div>
                  <div style={{ fontSize:44 }}>🌈</div>
                </div>
                {/* Last 7 days */}
                <div style={{ display:"flex", gap:5 }}>
                  {last7.map(({dStr, dayLabel, earned, isToday}) => (
                    <div key={dStr} style={{ flex:1, textAlign:"center" }}>
                      <div style={{ height:34, borderRadius:9, marginBottom:4, display:"flex", alignItems:"center", justifyContent:"center", fontSize:14, backgroundImage:earned?RAINBOW_GRAD:"none", background:earned?"none":"rgba(255,255,255,0.07)", border:isToday?"2px solid rgba(255,255,255,0.3)":"2px solid transparent" }}>
                        {earned?"🌈":""}
                      </div>
                      <div style={{ fontSize:9, color:isToday?"rgba(255,255,255,0.7)":"rgba(255,255,255,0.35)", fontWeight:700 }}>{dayLabel}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Weekly + Monthly stats */}
            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10, marginBottom:14 }}>
              <div style={{ background:"#FFF8E0", borderRadius:16, border:"2px solid #FFD93D44", padding:"14px 12px", textAlign:"center" }}>
                <div style={{ fontSize:28 }}>📅</div>
                <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:28, fontWeight:700, color:"#D4732A", marginTop:2 }}>{rdWeek}</div>
                <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:11, color:T.muted }}>rainbow days this week</div>
              </div>
              <div style={{ background:"#F0FDF4", borderRadius:16, border:"2px solid #86EFAC44", padding:"14px 12px", textAlign:"center" }}>
                <div style={{ fontSize:28 }}>🗓️</div>
                <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:28, fontWeight:700, color:"#2D7A56", marginTop:2 }}>{rdMonth}</div>
                <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:11, color:T.muted }}>rainbow days this month</div>
              </div>
            </div>
          </>);
        })()}

        {/* Points — Today / This Week / Last Week */}
        <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr 1fr", gap:8, marginBottom:18 }}>
          {[
            { label:"Today",     pts:todayPts,   dimmed:false },
            { label:"This Week", pts:wPts,        dimmed:false },
            { label:"Last Week", pts:lastWeekPts, dimmed:true  },
          ].map(card => (
            <div key={card.label} style={{ background:card.dimmed?"#F5F3EF":T.white, border:`2px solid ${card.dimmed?T.stone:T.border}`, borderRadius:16, padding:"12px 8px", textAlign:"center" }}>
              <div style={{ fontSize:10, fontWeight:700, color:T.muted, letterSpacing:0.7, textTransform:"uppercase", marginBottom:5 }}>{card.label}</div>
              <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:26, fontWeight:700, color:card.dimmed?T.sub:activeMember.color, lineHeight:1 }}>{card.pts}</div>
              <div style={{ fontSize:10, color:T.sub, marginTop:2 }}>pts</div>
              <div style={{ marginTop:8, paddingTop:8, borderTop:`1px solid ${T.border}` }}>
                <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:16, fontWeight:700, color:card.dimmed?T.sub:"#2D7A56" }}>${(card.pts*0.25).toFixed(2)}</div>
                <div style={{ fontSize:9, color:T.muted }}>earned</div>
              </div>
            </div>
          ))}
        </div>

        {/* Goals Quadrant — styled like the image */}
        <GoalsQuadrant family={family} goals={goals} setGoals={setGoals} dbGoalRows={dbGoalRows} activeMember={activeMember} />

      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// ADMIN PAGE
// ════════════════════════════════════════════════════════════════════════════
function AdminPage({ family, events, setEvents, tasks, setTasks, goals, setGoals, choreAssignments, setChoreAssignments, customChores, saveCustomChores, trips, saveTrips, zoneCfg, saveZoneCfg, dbTaskRows, dbGoalRows, onReload, screensaverMsg, setScreensaverMsg, screensaverPhotos, setScreensaverPhotos, weekendDays, setWeekendDays }) {
  const [tab, setTab] = useState("calendar");
  const memberMap = Object.fromEntries(family.map(m => [m.id, m]));

  return (
    <div style={{ minHeight:"100vh", background:"#F0EEE9", fontFamily:"'Fredoka',sans-serif" }}>
      <div style={{ background:T.text, padding:"20px 24px 0", borderBottom:`2px solid #333` }}>
        <div style={{ display:"flex", alignItems:"center", gap:12, marginBottom:16 }}>
          <span style={{ fontSize:28 }}>⚙️</span>
          <div style={{ flex:1 }}>
            <h1 style={{ fontSize:26, fontWeight:700, color:T.white, margin:0 }}>Admin Setup</h1>
            <div style={{ fontSize:13, color:"rgba(255,255,255,0.5)", marginTop:2 }}>
              Family OS · <a href="#" onClick={e=>{e.preventDefault();window.location.hash="";}} style={{color:"#FFD93D",textDecoration:"none"}}>← Back to Kiosk</a>
              <span style={{ marginLeft:12, color:"#6BCB77" }}>✅ Auto-saving to this device</span>
            </div>
          </div>
          <button onClick={() => {
            const data = {};
            ["events","choreAssignments","tasks","goals","streaks","weekPts"].forEach(k => {
              try { data[k] = JSON.parse(localStorage.getItem("familyos_"+k)||"null"); } catch {}
            });
            const blob = new Blob([JSON.stringify(data, null, 2)], {type:"application/json"});
            const a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = "familyos-backup-" + new Date().toISOString().slice(0,10) + ".json";
            a.click();
          }} style={{ padding:"8px 14px", borderRadius:10, background:"#2D7A56", color:"#fff", border:"none", fontFamily:"'Fredoka',sans-serif", fontSize:12, fontWeight:700, cursor:"pointer", flexShrink:0 }}>
            ⬇️ Backup Data
          </button>
        </div>
        <div style={{ display:"flex", gap:2 }}>
          {[{id:"calendar",label:"📅 Calendar"},{id:"chores",label:"🧹 Chores"},{id:"zones",label:"🧭 Zones"},{id:"tasks",label:"⚡ Tasks"},{id:"goals",label:"🎯 Goals"},{id:"trips",label:"✈️ Trips"}].map(t => (
            <button key={t.id} onClick={() => setTab(t.id)} style={{ padding:"10px 18px", borderRadius:"10px 10px 0 0", border:"none", cursor:"pointer", background: tab===t.id?"#F0EEE9":"transparent", color: tab===t.id?T.text:"rgba(255,255,255,0.6)", fontFamily:"'Fredoka',sans-serif", fontSize:14, fontWeight:600 }}>{t.label}</button>
          ))}
        </div>
      </div>

      <div style={{ padding:"24px 24px 100px", maxWidth:900, margin:"0 auto", overflowY:"scroll", minHeight:"calc(100vh - 140px)", WebkitOverflowScrolling:"touch", touchAction:"pan-y" }}>

        <WeekendProfileAdmin days={weekendDays || WEEKEND_PROFILE.days} setDays={setWeekendDays} />

        <ScreensaverPhotosAdmin photos={screensaverPhotos || []} setPhotos={setScreensaverPhotos} />

        {/* Screensaver Message */}
        <div style={{ background:T.white, borderRadius:16, border:`2px solid ${T.border}`, padding:"18px 20px", marginBottom:24 }}>
          <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:12 }}>
            <span style={{ fontSize:20 }}>🌙</span>
            <div>
              <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:16, fontWeight:700, color:T.text }}>Screensaver Message</div>
              <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:12, color:T.muted }}>This text appears on the screensaver when the screen is idle. Update it daily with a quote, goal, or message for the family.</div>
            </div>
          </div>
          <div style={{ display:"flex", gap:10 }}>
            <textarea
              value={screensaverMsg}
              onChange={e => setScreensaverMsg(e.target.value)}
              placeholder="e.g. Today's focus: Be kind to each other. — or a scripture, quote, or daily goal"
              rows={3}
              style={{ flex:1, padding:"12px 14px", borderRadius:12, border:`2px solid ${T.border}`, fontFamily:"'Fredoka',sans-serif", fontSize:15, resize:"vertical", lineHeight:1.4 }}
            />
{(() => {
              const [saved, setSaved] = useState(false);
              const [saving, setSaving] = useState(false);
              return (
                <button
                  onClick={async () => {
                    setSaving(true);
                    try {
                      // Save to Supabase
                      const result = await SB.upsertSetting("screensaver_msg", screensaverMsg);
                      console.log("Saved screensaver msg:", result);
                      // Also save to localStorage as backup
                      try { localStorage.setItem("familyos_screensaver_msg", screensaverMsg); } catch {}
                      setSaved(true);
                      setTimeout(() => setSaved(false), 3000);
                    } catch(e) {
                      console.error("Save error:", e);
                      alert("Error saving: " + e.message);
                    }
                    setSaving(false);
                  }}
                  style={{ alignSelf:"flex-end", padding:"12px 20px", borderRadius:12, background: saved ? "#2D7A56" : "#1A2F4B", color:"#fff", border:"none", fontFamily:"'Fredoka',sans-serif", fontSize:14, fontWeight:700, cursor:"pointer", whiteSpace:"nowrap", transition:"background 0.3s", minWidth:80 }}
                >
                  {saving ? "Saving…" : saved ? "✓ Saved!" : "Save"}
                </button>
              );
            })()}
          </div>
        </div>

        {tab==="calendar" && <AdminCalendar family={family} events={events} setEvents={setEvents} memberMap={memberMap} />}
        {tab==="chores"    && <AdminChores   family={family} choreAssignments={choreAssignments} setChoreAssignments={setChoreAssignments} customChores={customChores} saveCustomChores={saveCustomChores} zoneCfg={zoneCfg} />}
        {tab==="zones"    && <AdminZones    family={family} zoneCfg={zoneCfg} saveZoneCfg={saveZoneCfg} customChores={customChores} saveCustomChores={saveCustomChores} />}
        {tab==="tasks"    && <AdminTasks    family={family} tasks={tasks}   setTasks={setTasks} />}
        {tab==="goals"    && <AdminGoals    family={family} goals={goals}   setGoals={setGoals} dbGoalRows={dbGoalRows} />}
        {tab==="trips"    && <AdminTrips    family={family} trips={trips}   saveTrips={saveTrips} />}
      </div>
    </div>
  );
}

function AdminCalendar({ family, events, setEvents, memberMap }) {
  const EMPTY_FORM = { title:"", memberIds:[], startH:9, dur:1, recurrence:"weekly", dows:[1], specificDate:"", color:null };
  const [form, setForm] = useState(EMPTY_FORM);
  const [showForm, setShowForm] = useState(false);
  const [showOAuthGuide, setShowOAuthGuide] = useState(null);
  const [connectedMembers, setConnectedMembers] = useState([]);

  // Check which members have Google Calendar connected
  useEffect(() => {
    async function checkConnections() {
      const connected = [];
      for (const m of family) {
        try {
          const res = await fetch(`/api/calendar/events?memberId=${m.id}`);
          if (res.ok) connected.push(m.id);
        } catch {}
      }
      setConnectedMembers(connected);
    }
    checkConnections();
  }, []);
  const DOW_LABELS = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];

  async function addEvent() {
    if (!form.title || form.memberIds.length===0) return;
    if (form.recurrence === "once" && !form.specificDate) return;
    if ((form.recurrence === "weekly" || form.recurrence === "monthly") && (!form.dows || form.dows.length === 0)) return;
    const rows = await SB.addEvent(form);
    if (rows) setEvents(prev => [...prev, ...dbEventsToApp(rows)]);
    setForm(EMPTY_FORM);
    setShowForm(false);
  }

  function recurrenceLabel(ev) {
    if (ev.recurrence === "once") return `Once · ${ev.specificDate}`;
    if (ev.recurrence === "daily") return "Every day";
    const pd = ev.dows ? ev.dows.filter(i=>i>=0) : [];
    const days = pd.length>0 ? pd.map(i=>(DOW_LABELS[i]||"").slice(0,3)).join(", ") : (ev.dow!==undefined?(DOW_LABELS[ev.dow]||""):"");
    if (ev.recurrence === "weekly") return `Every ${days}`;
    if (ev.recurrence === "monthly") { const wn=ev.dows?Math.abs(ev.dows.find(i=>i<0)||-1):1; return `Monthly · ${(["1st","2nd","3rd","4th","Last"][wn-1]||"1st")} ${days}`; }
    return ev.recurrence;
  }

  function formatH(h) {
    const hr = Math.floor(h);
    const m = Math.round((h - hr) * 60);
    const ampm = hr >= 12 && hr < 24 ? "PM" : "AM";
    const h12 = hr % 12 === 0 ? 12 : hr % 12;
    return `${h12}:${String(m).padStart(2, "0")} ${ampm}`;
  }

  const OAUTH_STEPS = {
    google: {
      title: "Connect Google Calendar",
      color: "#4285F4",
      steps: [
        { n:1, title:"Go to Google Cloud Console", desc:"Visit console.cloud.google.com and sign in with your Google account." },
        { n:2, title:"Create a new project", desc:'Click "Select a project" → "New Project" → name it "Family OS" → Create.' },
        { n:3, title:"Enable Google Calendar API", desc:'Go to "APIs & Services" → "Library" → search "Google Calendar API" → Enable.' },
        { n:4, title:"Create OAuth credentials", desc:'Go to "APIs & Services" → "Credentials" → "Create Credentials" → "OAuth client ID" → Web application.' },
        { n:5, title:"Add your Vercel URL", desc:'Under "Authorized redirect URIs" add: https://family-os-snowy.vercel.app/api/auth/google/callback' },
        { n:6, title:"Copy your credentials", desc:"Copy the Client ID and Client Secret — you'll add these to Supabase environment variables." },
        { n:7, title:"Come back to Claude", desc:"Share the Client ID and Client Secret with Claude and we'll wire up the full OAuth flow in your Supabase backend." },
      ]
    },
    outlook: {
      title: "Connect Outlook Calendar",
      color: "#0078D4",
      steps: [
        { n:1, title:"Go to Azure Portal", desc:"Visit portal.azure.com and sign in with your Microsoft account." },
        { n:2, title:"Register an app", desc:'Search "App registrations" → "New registration" → name it "Family OS" → Register.' },
        { n:3, title:"Add redirect URI", desc:'Go to "Authentication" → "Add a platform" → "Web" → add: https://family-os-snowy.vercel.app/api/auth/outlook/callback' },
        { n:4, title:"Add Calendar permissions", desc:'Go to "API permissions" → "Add permission" → "Microsoft Graph" → "Delegated" → add Calendars.Read.' },
        { n:5, title:"Create a client secret", desc:'Go to "Certificates & secrets" → "New client secret" → copy the Value (not the ID).' },
        { n:6, title:"Copy your credentials", desc:'Copy the Application (client) ID from the Overview page and the secret you just created.' },
        { n:7, title:"Come back to Claude", desc:"Share both values with Claude and we'll wire up the Outlook OAuth flow in your backend." },
      ]
    }
  };

  return (
    <div>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:20 }}>
        <h2 style={{ fontSize:22, fontWeight:700, color:T.text, margin:0 }}>📅 Calendar Events</h2>
        <button onClick={() => setShowForm(!showForm)} style={{ background:T.text, color:"#fff", border:"none", borderRadius:12, padding:"10px 20px", fontFamily:"'Fredoka',sans-serif", fontSize:14, fontWeight:600, cursor:"pointer" }}>+ Add Event</button>
      </div>

      {/* OAuth Setup Cards */}
      <div style={{ background:T.white, borderRadius:16, border:`2px solid ${T.border}`, padding:"18px 20px", marginBottom:20 }}>
        <h3 style={{ fontSize:17, fontWeight:700, color:T.text, margin:"0 0 4px" }}>🔗 External Calendar Sync</h3>
        <p style={{ fontSize:13, color:T.muted, fontFamily:"'Nunito',sans-serif", margin:"0 0 14px" }}>Connect your real calendars so events sync automatically.</p>
        <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:12 }}>
          {[
            { id:"google",  name:"Google Calendar",  icon:"📅", color:"#4285F4" },
            { id:"outlook", name:"Outlook Calendar",  icon:"📆", color:"#0078D4" },
          ].map(cal => (
            <div key={cal.id} style={{ background:"#F8F7F4", border:`2px solid ${T.border}`, borderRadius:12, padding:"14px 16px" }}>
              <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:12 }}>
                <span style={{fontSize:24}}>{cal.icon}</span>
                <div>
                  <div style={{ fontWeight:700, fontSize:14, color:T.text }}>{cal.name}</div>
                  <div style={{ fontSize:11, color:T.muted, fontFamily:"'Nunito',sans-serif" }}>Requires one-time setup</div>
                </div>
              </div>
              {cal.id === "google" ? (
                <div style={{ display:"flex", flexDirection:"column", gap:8 }}>
                  {/* Per-member connect buttons */}
                  {/* Connected status */}
                  {connectedMembers.length > 0 && (
                    <div style={{ background:"#D5EEE2", borderRadius:10, padding:"8px 12px", marginBottom:4 }}>
                      <div style={{ fontSize:11, fontWeight:700, color:"#2D7A56", fontFamily:"'Nunito',sans-serif", marginBottom:4 }}>
                        ✅ Google Calendar connected:
                      </div>
                      <div style={{ display:"flex", gap:6, flexWrap:"wrap" }}>
                        {connectedMembers.map(id => {
                          const m = memberMap[id];
                          return m ? (
                            <div key={id} style={{ display:"flex", alignItems:"center", gap:4, background:"#fff", borderRadius:99, padding:"4px 10px", fontSize:11, fontWeight:700, color:"#2D7A56", fontFamily:"'Fredoka',sans-serif" }}>
                              {m.emoji} {m.name}
                            </div>
                          ) : null;
                        })}
                      </div>
                    </div>
                  )}
                  <div style={{ fontSize:12, fontWeight:700, color:T.sub, fontFamily:"'Nunito',sans-serif", marginBottom:2 }}>
                    {connectedMembers.length > 0 ? "Connect another member:" : "Connect calendar for:"}
                  </div>
                  <div style={{ display:"flex", gap:6, flexWrap:"wrap" }}>
                    {family.map(m => {
                      const isConnected = connectedMembers.includes(m.id);
                      return (
                        <button key={m.id}
                          onClick={() => window.open(`/api/auth/google/login?memberId=${m.id}`, "_self")}
                          style={{ display:"flex", alignItems:"center", gap:5, padding:"7px 12px", borderRadius:99, border:`2px solid ${isConnected ? "#2D7A56" : m.color}`, background: isConnected ? "#D5EEE2" : m.light, cursor:"pointer", fontFamily:"'Fredoka',sans-serif", fontSize:12, fontWeight:700, color: isConnected ? "#2D7A56" : m.color }}
                        >
                          {isConnected ? "✓" : ""} {m.emoji} {m.name}
                        </button>
                      );
                    })}
                  </div>
                  <button
                    onClick={() => setShowOAuthGuide(showOAuthGuide===cal.id ? null : cal.id)}
                    style={{ width:"100%", padding:"8px", borderRadius:10, background:T.stone, color:T.sub, border:"none", fontFamily:"'Fredoka',sans-serif", fontSize:12, cursor:"pointer" }}
                  >
                    {showOAuthGuide===cal.id ? "▲ Hide setup guide" : "▼ Setup instructions"}
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => setShowOAuthGuide(showOAuthGuide===cal.id ? null : cal.id)}
                  style={{ width:"100%", padding:"10px", borderRadius:10, background:cal.color, color:"#fff", border:"none", fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:700, cursor:"pointer" }}
                >
                  {showOAuthGuide===cal.id ? "▲ Hide Setup Steps" : `▼ How to Connect ${cal.name.split(" ")[0]}`}
                </button>
              )}
              {showOAuthGuide===cal.id && (
                <div style={{ marginTop:12 }}>
                  {OAUTH_STEPS[cal.id].steps.map(step => (
                    <div key={step.n} style={{ display:"flex", gap:10, marginBottom:10, alignItems:"flex-start" }}>
                      <div style={{ width:24, height:24, borderRadius:"50%", background:cal.color, color:"#fff", display:"flex", alignItems:"center", justifyContent:"center", fontSize:11, fontWeight:700, flexShrink:0, marginTop:1 }}>{step.n}</div>
                      <div>
                        <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:700, color:T.text }}>{step.title}</div>
                        <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:12, color:T.sub, marginTop:2, lineHeight:1.5 }}>{step.desc}</div>
                      </div>
                    </div>
                  ))}
                  <div style={{ background:`${cal.color}18`, border:`1.5px solid ${cal.color}44`, borderRadius:10, padding:"10px 12px", marginTop:8 }}>
                    <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:12, color:T.text, fontWeight:600 }}>
                      ✅ Once you have your credentials, share them with Claude and the full sync will be wired up in about 30 minutes.
                    </div>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Add Event Form */}
      {showForm && (
        <div style={{ background:T.white, borderRadius:16, border:`2px solid ${T.border}`, padding:"18px 20px", marginBottom:20 }}>
          <h3 style={{ fontSize:17, fontWeight:700, color:T.text, margin:"0 0 14px" }}>New Event</h3>

          {/* Title */}
          <div style={{ marginBottom:12 }}>
            <label style={{ fontSize:12, fontWeight:700, color:T.sub, display:"block", marginBottom:5 }}>Event Title</label>
            <input value={form.title} onChange={e=>setForm(f=>({...f,title:e.target.value}))} placeholder="e.g. Math Block, Soccer Practice" style={{ width:"100%", padding:"10px 12px", borderRadius:10, border:`2px solid ${T.border}`, fontFamily:"'Fredoka',sans-serif", fontSize:14, boxSizing:"border-box" }} />
          </div>

          {/* Recurrence */}
          <div style={{ marginBottom:12 }}>
            <label style={{ fontSize:12, fontWeight:700, color:T.sub, display:"block", marginBottom:8 }}>Repeats</label>
            <div style={{ display:"flex", gap:6 }}>
              {[
                { id:"once",    label:"One-time" },
                { id:"daily",   label:"Daily" },
                { id:"weekly",  label:"Weekly" },
                { id:"monthly", label:"Monthly" },
              ].map(r => (
                <button key={r.id} onClick={() => setForm(f=>({...f,recurrence:r.id}))} style={{
                  flex:1, padding:"9px 4px", borderRadius:10, border:"none", cursor:"pointer",
                  background: form.recurrence===r.id ? T.text : T.stone,
                  color: form.recurrence===r.id ? "#fff" : T.sub,
                  fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:700,
                }}>{r.label}</button>
              ))}
            </div>
          </div>

          {/* Day picker — multi-select for weekly & monthly */}
          {(form.recurrence === "weekly" || form.recurrence === "monthly") && (
            <div style={{ marginBottom:12 }}>
              <label style={{ fontSize:12, fontWeight:700, color:T.sub, display:"block", marginBottom:5 }}>
                {form.recurrence === "weekly" ? "Days of Week" : "Which Days Each Month"}
                <span style={{ fontWeight:400, color:T.muted, marginLeft:6 }}>— tap to select multiple</span>
              </label>
              <div style={{ display:"flex", gap:5 }}>
                {DOW_LABELS.map((d,i) => {
                  const on = (form.dows||[]).includes(i);
                  return (
                    <button key={i} onClick={() => setForm(f => {
                      const cur = f.dows || [];
                      return { ...f, dows: on ? cur.filter(x=>x!==i) : [...cur, i].sort() };
                    })} style={{
                      flex:1, padding:"8px 2px", borderRadius:9, border:`2px solid ${on?"#3B6FA0":"transparent"}`, cursor:"pointer",
                      background: on ? "#3B6FA0" : T.stone,
                      color: on ? "#fff" : T.sub,
                      fontFamily:"'Fredoka',sans-serif", fontSize:11, fontWeight:700,
                      transition:"all 0.15s",
                    }}>{d.slice(0,3)}</button>
                  );
                })}
              </div>
              {(form.dows||[]).length === 0 && (
                <div style={{ fontSize:11, color:"#DC2626", fontFamily:"'Nunito',sans-serif", marginTop:5 }}>Please select at least one day</div>
              )}
              {(form.dows||[]).length > 0 && (
                <div style={{ fontSize:11, color:T.muted, fontFamily:"'Nunito',sans-serif", marginTop:5 }}>
                  Selected: {(form.dows||[]).map(i=>DOW_LABELS[i]).join(", ")}
                </div>
              )}
            </div>
          )}

          {/* Specific date for one-time */}
          {form.recurrence === "once" && (
            <div style={{ marginBottom:12 }}>
              <label style={{ fontSize:12, fontWeight:700, color:T.sub, display:"block", marginBottom:5 }}>Date</label>
              <input type="date" value={form.specificDate} onChange={e=>setForm(f=>({...f,specificDate:e.target.value}))} style={{ width:"100%", padding:"10px 12px", borderRadius:10, border:`2px solid ${T.border}`, fontFamily:"'Fredoka',sans-serif", fontSize:14, boxSizing:"border-box" }} />
            </div>
          )}

          {/* Time & Duration */}
          <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:12, marginBottom:12 }}>
            <div>
              <label style={{ fontSize:12, fontWeight:700, color:T.sub, display:"block", marginBottom:5 }}>Start Time</label>
              <select value={form.startH} onChange={e=>setForm(f=>({...f,startH:+e.target.value}))} style={{ width:"100%", padding:"10px 12px", borderRadius:10, border:`2px solid ${T.border}`, fontFamily:"'Fredoka',sans-serif", fontSize:14, boxSizing:"border-box" }}>
                {(TIME_SLOTS.includes(form.startH) ? TIME_SLOTS : [...TIME_SLOTS, form.startH].sort((a,b)=>a-b)).map(h => <option key={h} value={h}>{formatH(h)}</option>)}
              </select>
            </div>
            <div>
              <label style={{ fontSize:12, fontWeight:700, color:T.sub, display:"block", marginBottom:5 }}>Duration</label>
              <select value={form.dur} onChange={e=>setForm(f=>({...f,dur:+e.target.value}))} style={{ width:"100%", padding:"10px 12px", borderRadius:10, border:`2px solid ${T.border}`, fontFamily:"'Fredoka',sans-serif", fontSize:14, boxSizing:"border-box" }}>
                {(DUR_OPTIONS.includes(form.dur) ? DUR_OPTIONS : [...DUR_OPTIONS, form.dur].sort((a,b)=>a-b)).map(d => <option key={d} value={d}>{fmtDur(d)}</option>)}
              </select>
            </div>
          </div>

          {/* Who's involved */}
          <div style={{ marginBottom:16 }}>
            <label style={{ fontSize:12, fontWeight:700, color:T.sub, display:"block", marginBottom:8 }}>Who's involved?</label>
            <div style={{ display:"flex", flexWrap:"wrap", gap:8 }}>
              <button onClick={() => setForm(f=>({ ...f, memberIds: f.memberIds.length===family.length ? [] : family.map(m=>m.id) }))}
                style={{ display:"flex", alignItems:"center", gap:6, padding:"7px 14px", borderRadius:99, border:`2px solid ${form.memberIds.length===family.length ? "#2D7A56" : T.border}`, background: form.memberIds.length===family.length ? "#D5EEE2" : T.stone, cursor:"pointer", fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:600, color: form.memberIds.length===family.length ? "#2D7A56" : T.muted }}>
                👨‍👩‍👧‍👦 Everyone
              </button>
              {family.map(m => {
                const on = form.memberIds.includes(m.id);
                return <button key={m.id} onClick={() => setForm(f=>({...f,memberIds: on?f.memberIds.filter(id=>id!==m.id):[...f.memberIds,m.id]}))} style={{ display:"flex", alignItems:"center", gap:6, padding:"7px 14px", borderRadius:99, border:`2px solid ${on?m.color:T.border}`, background: on?m.light:T.stone, cursor:"pointer", fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:600, color: on?m.color:T.muted }}>{m.emoji} {m.name}</button>;
              })}
            </div>
          </div>

          <div style={{ display:"flex", gap:10 }}>
            <button onClick={addEvent} style={{ flex:1, padding:"12px", borderRadius:12, background:T.text, color:"#fff", border:"none", fontFamily:"'Fredoka',sans-serif", fontSize:15, fontWeight:700, cursor:"pointer" }}>Add to Calendar</button>
            <button onClick={() => { setShowForm(false); setForm(EMPTY_FORM); }} style={{ padding:"12px 20px", borderRadius:12, background:T.stone, color:T.sub, border:"none", fontFamily:"'Fredoka',sans-serif", fontSize:15, cursor:"pointer" }}>Cancel</button>
          </div>
        </div>
      )}

      {/* Event List */}
      <div style={{ background:T.white, borderRadius:16, border:`2px solid ${T.border}`, padding:"18px 20px" }}>
        <h3 style={{ fontSize:17, fontWeight:700, color:T.text, margin:"0 0 14px" }}>All Events ({events.length})</h3>
        {events.length === 0 && <div style={{ textAlign:"center", padding:"20px 0", color:T.muted, fontFamily:"'Nunito',sans-serif", fontSize:14 }}>No events yet — add one above</div>}
        {events.map(ev => {
          const recTag = { once:"One-time", daily:"Daily", weekly:"Weekly", monthly:"Monthly" }[ev.recurrence] || "Weekly";
          return (
            <div key={ev.id} style={{ display:"flex", alignItems:"center", gap:12, padding:"10px 12px", borderRadius:12, background:"#F8F7F4", border:`1px solid ${T.border}`, marginBottom:8 }}>
              <div style={{ flex:1 }}>
                <div style={{ fontWeight:700, fontSize:14, color:T.text }}>{ev.title}</div>
                <div style={{ fontSize:11, color:T.muted, marginTop:2, fontFamily:"'Nunito',sans-serif" }}>
                  {recurrenceLabel(ev)} · {formatH(ev.startH)} · {fmtDur(ev.dur)} · {ev.memberIds.map(id=>memberMap[id]?.emoji).join(" ")}
                </div>
              </div>
              <div style={{ background: recTag==="One-time"?"#F3E5FF":recTag==="Daily"?"#D5EEE2":recTag==="Monthly"?"#FDEEDE":"#D6E8F7", color: recTag==="One-time"?"#7C5C9E":recTag==="Daily"?"#2D7A56":recTag==="Monthly"?"#D4732A":"#3B6FA0", borderRadius:99, padding:"3px 9px", fontSize:11, fontWeight:700, fontFamily:"'Fredoka',sans-serif", flexShrink:0 }}>
                {recTag}
              </div>
              <button onClick={async () => { await SB.deleteEvent(ev.id); setEvents(prev=>prev.filter(e=>e.id!==ev.id)); }} style={{ padding:"6px 12px", borderRadius:8, background:"#FEE2E2", color:"#DC2626", border:"none", fontFamily:"'Fredoka',sans-serif", fontSize:12, fontWeight:600, cursor:"pointer" }}>Remove</button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Admin: Chores ─────────────────────────────────────────────────────────────
const DOW_LABELS_FULL = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const FREQ_GROUPS = [
  { id:"daily_all",    label:"Daily (Everyone)",  color:"#4D96FF", chores: DAILY_CHORES_ALL,      desc:"Auto-assigned to all family members every day" },
  { id:"daily_ind",   label:"Daily (Assign)",     color:"#6BCB77", chores: DAILY_CHORES_INDIVIDUAL, desc:"Assign to specific people — shows up every day" },
  { id:"weekly",      label:"Weekly",              color:"#FF9F45", chores: null,                   desc:"Assign by day of week" },
  { id:"monthly",     label:"Monthly",             color:"#C77DFF", chores: MONTHLY_CHORES,         desc:"Appears on the 1st Thursday of each month" },
  { id:"quarterly",   label:"Quarterly",           color:"#FF6B6B", chores: QUARTERLY_CHORES,       desc:"Appears on the 1st Thursday of each quarter" },
  { id:"semi_annual", label:"Semi-Annual",         color:"#E8824A", chores: SEMI_ANNUAL_CHORES,     desc:"Appears on the 1st Thursday of Jan & Jul" },
  { id:"annual",      label:"Annual",              color:"#2D7A56", chores: ANNUAL_CHORES,          desc:"Appears on the 1st Thursday of January" },
];

function AdminChores({ family, choreAssignments, setChoreAssignments, customChores, saveCustomChores, zoneCfg }) {
  const choreAssignmentsRef = { current: choreAssignments };
  choreAssignmentsRef.current = choreAssignments;
  const [activeFreq, setActiveFreq] = useState("daily_ind");
  const [activeDow, setActiveDow] = useState(1);
  const [editingChore, setEditingChore] = useState(null);
  const [addingChore, setAddingChore] = useState(false);
  const [newChoreName, setNewChoreName] = useState("");

  function getChorelist(freqId, dow) {
    const base = freqId === "weekly"
      ? (WEEKLY_CHORES[dow] || [])
      : (FREQ_GROUPS.find(f => f.id === freqId)?.chores || []);
    const key = freqId === "weekly" ? `weekly_${dow}` : freqId;
    const cc = customChores || {};
    const custom = cc[key] || [];
    const renames = cc._renames || {};
    const hidden  = new Set(cc._hidden || []);
    const renamedOrig = Object.keys(renames).filter(k => k.startsWith(key+"|")).map(k => k.slice((key+"|").length));
    const resolved = base
      .filter(c => !renamedOrig.includes(c) && !hidden.has(key+"|"+c))
      .concat(renamedOrig.filter(c => !hidden.has(key+"|"+c)).map(c => renames[key+"|"+c]));
    const seen = new Set(resolved);
    return [...resolved, ...custom.filter(c => !hidden.has(key+"|"+c) && !seen.has(c))];
  }

  function addCustomChore() {
    if (!newChoreName.trim()) return;
    const key = activeFreq === "weekly" ? `weekly_${activeDow}` : activeFreq;
    const next = { ...customChores, [key]: [...(customChores[key]||[]), newChoreName.trim()] };
    saveCustomChores(next);
    setNewChoreName("");
    setAddingChore(false);
  }

  function renameChore(oldLabel, newLabel, freqId, dow) {
    const trimmed = newLabel.trim();
    if (!trimmed || trimmed === oldLabel) { setEditingChore(null); return; }
    const key = freqId === "weekly" ? `weekly_${dow}` : freqId;
    const cc = customChores || {};
    const custom = cc[key] || [];
    let next = { ...cc };
    const existingIdx = custom.indexOf(oldLabel);
    if (existingIdx >= 0) {
      next = { ...next, [key]: custom.map((c,i) => i===existingIdx ? trimmed : c) };
    } else {
      const renames = cc._renames || {};
      next = { ...next, _renames: { ...renames, [key+"|"+oldLabel]: trimmed } };
      if (custom.includes(trimmed)) next = { ...next, [key]: custom.filter(c => c !== trimmed) };
    }
    setChoreAssignments(prev => {
      const updated = { ...prev };
      if (updated[oldLabel] !== undefined) { updated[trimmed] = updated[oldLabel]; delete updated[oldLabel]; SB.upsertChore(trimmed, updated[trimmed]); }
      return updated;
    });
    saveCustomChores(next);
    setEditingChore(null);
  }

  function deleteChore(label, freqId, dow) {
    const key = freqId === "weekly" ? `weekly_${dow}` : freqId;
    const cc = customChores || {};
    const custom = cc[key] || [];
    const renames = cc._renames || {};
    const renameEntry = Object.entries(renames).find(([k,v]) => k.startsWith(key+"|") && v===label);
    const base = freqId === "weekly" ? (WEEKLY_CHORES[dow]||[]) : (FREQ_GROUPS.find(f=>f.id===freqId)?.chores||[]);
    let next = { ...cc };
    if (custom.includes(label)) next = { ...next, [key]: custom.filter(c => c !== label) };
    if (renameEntry) {
      const nr = { ...renames }; delete nr[renameEntry[0]];
      next = { ...next, _renames: nr, _hidden: [...(cc._hidden||[]), key+"|"+renameEntry[0].slice((key+"|").length)] };
    } else if (base.includes(label)) {
      next = { ...next, _hidden: [...(cc._hidden||[]), key+"|"+label] };
    }
    saveCustomChores(next);
    setChoreAssignments(prev => { const u={...prev}; delete u[label]; SB.upsertChore(label,[]); return u; });
  }

  async function toggleAssignment(chore, memberId) {
    // Read from ref to always get the latest value (avoids stale closure)
    const current = choreAssignmentsRef.current[chore] || [];
    const isOn = current.includes(memberId);
    const updated = isOn
      ? current.filter(id => id !== memberId)
      : [...current, memberId];
    // Update state immediately
    setChoreAssignments(prev => ({ ...prev, [chore]: updated }));
    // Save to Supabase
    await SB.upsertChore(chore, updated);
  }

  const freq = FREQ_GROUPS.find(f => f.id === activeFreq);
  const zlTab = (zoneCfg && zoneCfg.enabled === false) ? null : getZoneLookup(zoneCfg || DEFAULT_ZONE_CFG);
  const allForView = activeFreq === "daily_all" ? DAILY_CHORES_ALL : getChorelist(activeFreq, activeDow);
  // Chores that belong to a zone are managed on the Zones tab, so they're not listed here
  const isZoned = c => !!zlTab && (activeFreq === "weekly" || activeFreq === "daily_ind") && !!zoneIdFor(zlTab, activeFreq === "weekly" ? "weekly" : "daily", c);
  const choresForView = allForView.filter(c => !isZoned(c));
  const zonedHidden = allForView.length - choresForView.length;

  return (
    <div>
      <h2 style={{ fontSize:22, fontWeight:700, color:T.text, margin:"0 0 6px" }}>🧹 Chore Assignment</h2>
      <p style={{ fontSize:13, color:T.muted, margin:"0 0 18px", fontFamily:"'Nunito',sans-serif" }}>
        Assign chores to family members. Tap a chore name to rename it. Use + to add custom chores.
      </p>

      {/* Frequency tabs */}
      <div style={{ display:"flex", gap:6, marginBottom:16, overflowX:"auto", paddingBottom:4 }}>
        {FREQ_GROUPS.map(f => (
          <button key={f.id} onClick={() => setActiveFreq(f.id)} style={{
            padding:"8px 14px", borderRadius:99, border:"none", cursor:"pointer", flexShrink:0,
            background: activeFreq===f.id ? f.color : T.stone,
            color: activeFreq===f.id ? "#fff" : T.sub,
            fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:700,
          }}>{f.label}</button>
        ))}
      </div>

      {/* Description */}
      <div style={{ background:freq.color+"18", border:`1.5px solid ${freq.color}44`, borderRadius:12, padding:"10px 14px", marginBottom:16 }}>
        <span style={{ fontFamily:"'Nunito',sans-serif", fontSize:13, color:T.sub }}>{freq.desc}</span>
      </div>

      {/* Day of week picker for weekly */}
      {activeFreq === "weekly" && (
        <div style={{ display:"flex", gap:6, marginBottom:16 }}>
          {DOW_LABELS_FULL.map((d, i) => (
            <button key={i} onClick={() => setActiveDow(i)} style={{
              flex:1, padding:"8px 4px", borderRadius:10, border:"none", cursor:"pointer",
              background: activeDow===i ? freq.color : T.stone,
              color: activeDow===i ? "#fff" : T.sub,
              fontFamily:"'Fredoka',sans-serif", fontSize:12, fontWeight:700,
            }}>{d.slice(0,3)}</button>
          ))}
        </div>
      )}

      {/* Daily-all notice */}
      {activeFreq === "daily_all" && (
        <div style={{ background:"#F0FDF4", border:"1.5px solid #86EFAC", borderRadius:12, padding:"12px 16px", marginBottom:16 }}>
          <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:13, color:"#166534", fontWeight:600 }}>
            ✅ These chores are automatically assigned to everyone — no action needed.
          </div>
          <div style={{ marginTop:8, display:"flex", flexWrap:"wrap", gap:6 }}>
            {DAILY_CHORES_ALL.map(c => (
              <div key={c} style={{ background:"#DCFCE7", color:"#166534", borderRadius:99, padding:"4px 12px", fontFamily:"'Nunito',sans-serif", fontSize:12, fontWeight:600 }}>{c}</div>
            ))}
          </div>
        </div>
      )}

      {/* Chore assignment grid */}
      {activeFreq !== "daily_all" && (
        <div style={{ background:T.white, borderRadius:16, border:`2px solid ${T.border}`, overflow:"hidden", marginBottom:12 }}>
          {/* Header row */}
          <div style={{ display:"grid", gridTemplateColumns:`1fr ${family.map(()=>"56px").join(" ")} 72px`, background:T.stone, padding:"10px 12px", gap:6 }}>
            <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:700, color:T.sub }}>Chore</div>
            {family.map(m => (
              <div key={m.id} style={{ textAlign:"center", fontFamily:"'Fredoka',sans-serif", fontSize:11, fontWeight:700, color:T.sub }}>
                {m.emoji}<br/>{m.name}
              </div>
            ))}
            <div style={{ textAlign:"center", fontFamily:"'Fredoka',sans-serif", fontSize:11, fontWeight:700, color:T.sub }}>Actions</div>
          </div>

          {choresForView.length === 0 && (
            <div style={{ textAlign:"center", padding:"24px", color:T.muted, fontFamily:"'Nunito',sans-serif", fontSize:14 }}>
              {zonedHidden > 0 ? `🧭 All ${zonedHidden} chore${zonedHidden === 1 ? "" : "s"} on this list are managed in the Zones tab` : "No chores yet — add one below"}
            </div>
          )}
          {choresForView.length > 0 && zonedHidden > 0 && (
            <div style={{ padding:"8px 12px", background:"#F1EEFA", borderTop:`1px solid ${T.border}`, fontFamily:"'Nunito',sans-serif", fontSize:11, fontWeight:700, color:"#5B4A8A" }}>
              🧭 {zonedHidden} zone chore{zonedHidden === 1 ? " is" : "s are"} managed in the Zones tab and not listed here
            </div>
          )}

          {choresForView.map((chore, i) => {
            const assigned = choreAssignments[chore] || [];
            const isEditing = editingChore?.oldLabel === chore;
            const isCustom = (customChores[activeFreq === "weekly" ? `weekly_${activeDow}` : activeFreq] || []).includes(chore);
            return (
              <div key={chore} style={{
                display:"grid", gridTemplateColumns:`1fr ${family.map(()=>"56px").join(" ")} 72px`,
                padding:"8px 12px", gap:6, alignItems:"center",
                background: i%2===0 ? T.white : "#FAFAF8",
                borderTop: `1px solid ${T.border}`,
              }}>
                {/* Chore name - tap to edit */}
                <div>
                  {isEditing ? (
                    <input
                      autoFocus
                      value={editingChore.newLabel ?? chore}
                      onChange={e => setEditingChore(ec => ({ ...ec, newLabel: e.target.value }))}
                      onBlur={() => renameChore(chore, editingChore.newLabel ?? chore, activeFreq, activeDow)}
                      onKeyDown={e => {
                        if (e.key === "Enter") renameChore(chore, editingChore.newLabel ?? chore, activeFreq, activeDow);
                        if (e.key === "Escape") setEditingChore(null);
                      }}
                      style={{ width:"100%", padding:"4px 8px", borderRadius:8, border:`2px solid ${freq.color}`, fontFamily:"'Nunito',sans-serif", fontSize:13, fontWeight:600, boxSizing:"border-box" }}
                    />
                  ) : (
                    <div
                      onClick={() => setEditingChore({ oldLabel: chore, newLabel: chore })}
                      style={{ fontFamily:"'Nunito',sans-serif", fontSize:13, fontWeight:600, color:T.text, cursor:"pointer", padding:"4px 0", display:"flex", alignItems:"center", gap:6 }}
                    >
                      {chore}
                      <span style={{ fontSize:10, color:T.muted, opacity:0.5 }}>✏️</span>
                    </div>
                  )}
                </div>

                {/* Assignment toggles */}
                {family.map(m => {
                  const isOn = assigned.includes(m.id);
                  return (
                    <div key={m.id} style={{ display:"flex", justifyContent:"center" }}>
                      <button onClick={() => toggleAssignment(chore, m.id)} style={{
                        width:32, height:32, borderRadius:"50%",
                        border:`2.5px solid ${isOn ? m.color : T.border}`,
                        background: isOn ? m.color : "transparent",
                        cursor:"pointer", fontSize:14, display:"flex",
                        alignItems:"center", justifyContent:"center",
                      }}>
                        {isOn && <span style={{ color:"#fff", fontSize:12 }}>✓</span>}
                      </button>
                    </div>
                  );
                })}

                {/* Actions: delete any chore */}
                <div style={{ display:"flex", justifyContent:"center", gap:4 }}>
                  <button onClick={() => deleteChore(chore, activeFreq, activeDow)} style={{ width:28, height:28, borderRadius:8, background:"#FEE2E2", color:"#DC2626", border:"none", fontSize:14, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center" }}>×</button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Add custom chore */}
      {activeFreq !== "daily_all" && (
        <div style={{ marginBottom:16 }}>
          {addingChore ? (
            <div style={{ display:"flex", gap:8 }}>
              <input
                autoFocus
                value={newChoreName}
                onChange={e => setNewChoreName(e.target.value)}
                onKeyDown={e => { if (e.key==="Enter") addCustomChore(); if (e.key==="Escape") setAddingChore(false); }}
                placeholder="Enter chore name..."
                style={{ flex:1, padding:"10px 14px", borderRadius:12, border:`2px solid ${freq.color}`, fontFamily:"'Fredoka',sans-serif", fontSize:14 }}
              />
              <button onClick={addCustomChore} style={{ padding:"10px 18px", borderRadius:12, background:freq.color, color:"#fff", border:"none", fontFamily:"'Fredoka',sans-serif", fontSize:14, fontWeight:700, cursor:"pointer" }}>Add</button>
              <button onClick={() => setAddingChore(false)} style={{ padding:"10px 14px", borderRadius:12, background:T.stone, color:T.sub, border:"none", fontFamily:"'Fredoka',sans-serif", fontSize:14, cursor:"pointer" }}>Cancel</button>
            </div>
          ) : (
            <button onClick={() => setAddingChore(true)} style={{ width:"100%", padding:"11px", borderRadius:12, border:`2px dashed ${freq.color}88`, background:"transparent", color:freq.color, fontFamily:"'Fredoka',sans-serif", fontSize:14, fontWeight:700, cursor:"pointer" }}>
              + Add Custom Chore
            </button>
          )}
        </div>
      )}

      {/* Summary */}
      {activeFreq !== "daily_all" && (
        <div style={{ marginTop:8 }}>
          <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:14, fontWeight:700, color:T.text, marginBottom:8 }}>Assignment Summary</div>
          <div style={{ display:"flex", gap:8, flexWrap:"wrap" }}>
            {family.map(m => {
              const count = choresForView.filter(c => (choreAssignments[c]||[]).includes(m.id)).length;
              return (
                <div key={m.id} style={{ background:m.light, border:`1.5px solid ${m.color}44`, borderRadius:12, padding:"8px 14px", display:"flex", alignItems:"center", gap:8 }}>
                  <span style={{fontSize:18}}>{m.emoji}</span>
                  <div>
                    <div style={{ fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:700, color:m.color }}>{m.name}</div>
                    <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:11, color:T.muted }}>{count} chore{count!==1?"s":""} assigned</div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}


function AdminTasks({ family, tasks, setTasks, choreAssignments, setChoreAssignments }) {
  const [activeMember, setActiveMember] = useState(family[0]);
  const [activeSection, setActiveSection] = useState("learn");
  const [showForm, setShowForm] = useState(false);
  const DOW_LABELS = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];

  // Task sections in Admin (all except contribute which is in Chores)
  const TASK_SECTIONS = SECTIONS.filter(s => s.id !== "contribute");
  const sec = TASK_SECTIONS.find(s => s.id===activeSection) || TASK_SECTIONS[0];
  const currentTasks = tasks[activeMember.id]?.[sec.id] || [];

  const EMPTY_FORM = { label:"", recurrence:"daily", dows:[1,2,3,4,5], specificDate:"", bonusPoints:1, assignedTo:"all" };
  const [form, setForm] = useState(EMPTY_FORM);

  const isBonus = activeSection === "bonus";
  const isOpen  = activeSection === "open";

  function taskRecurrenceLabel(task) {
    if (isOpen) return "Always visible";
    if (!task.recurrence || task.recurrence === "daily") return "Every day";
    if (task.recurrence === "weekly") {
      const days = (task.dows||[]).map(i=>DOW_LABELS[i]).join(", ");
      return `Every ${days}`;
    }
    if (task.recurrence === "once") return `Once · ${task.specificDate||""}`;
    return task.recurrence;
  }

  async function addTask() {
    if (!form.label.trim()) return;
    if (!isOpen && form.recurrence === "once" && !form.specificDate) return;
    if (!isOpen && form.recurrence === "weekly" && form.dows.length === 0) return;

    const recurrence = isOpen ? "daily" : form.recurrence;
    const dows = isOpen ? [0,1,2,3,4,5,6] : form.dows;
    const specificDate = isOpen ? null : form.specificDate;
    const bonusPoints = isBonus ? (parseInt(form.bonusPoints) || 1) : 0;

    const membersToAssign = (isBonus && form.assignedTo !== "all")
      ? [family.find(m => m.id === form.assignedTo)].filter(Boolean)
      : [activeMember];

    for (const member of membersToAssign) {
      try {
        const payload = {
          member_id: member.id,
          section: sec.id,
          label: form.label.trim(),
          recurrence,
          dows: dows || [],
          specific_date: specificDate || null,
          bonus_points: bonusPoints,
        };
        console.log("Saving task:", payload);
        const res = await fetch(`${SUPABASE_URL}/rest/v1/tasks`, {
          method: "POST",
          headers: {
            "apikey": SUPABASE_KEY,
            "Authorization": `Bearer ${SUPABASE_KEY}`,
            "Content-Type": "application/json",
            "Prefer": "return=representation",
          },
          body: JSON.stringify(payload),
        });
        const text = await res.text();
        console.log("Task save response:", res.status, text);
        if (!res.ok) {
          alert(`Error saving task: ${text}`);
          return;
        }
        const rows = JSON.parse(text);
        if (rows && rows[0]) {
          const newT = {
            id: rows[0].id,
            label: rows[0].label,
            done: false,
            recurrence: rows[0].recurrence,
            dows: rows[0].dows,
            specificDate: rows[0].specific_date,
            bonusPoints: rows[0].bonus_points || 0,
          };
          setTasks(prev => ({
            ...prev,
            [member.id]: {
              ...prev[member.id],
              [sec.id]: [...(prev[member.id]?.[sec.id] || []), newT],
            },
          }));
        }
      } catch(e) {
        console.error("Task save error:", e);
        alert(`Error: ${e.message}`);
      }
    }
    setForm(EMPTY_FORM);
    setShowForm(false);
  }

  return (
    <div>
      <h2 style={{ fontSize:22, fontWeight:700, color:T.text, margin:"0 0 6px" }}>⚡ Task Setup</h2>
      <p style={{ fontSize:13, color:T.muted, margin:"0 0 18px", fontFamily:"'Nunito',sans-serif" }}>
        Set up tasks per person. For chores use the 🧹 Chores tab.
      </p>

      {/* Member selector */}
      <div style={{ display:"flex", gap:8, marginBottom:16, overflowX:"auto" }}>
        {family.map(m => (
          <button key={m.id} onClick={() => setActiveMember(m)} style={{ display:"flex", alignItems:"center", gap:6, padding:"8px 16px", borderRadius:99, flexShrink:0, cursor:"pointer", background: activeMember.id===m.id?m.color:T.stone, border: activeMember.id===m.id?`2px solid ${m.color}`:"2px solid transparent" }}>
            <span style={{fontSize:15}}>{m.emoji}</span>
            <span style={{ fontFamily:"'Fredoka',sans-serif", fontSize:14, fontWeight:600, color: activeMember.id===m.id?"#fff":T.sub }}>{m.name}</span>
          </button>
        ))}
      </div>

      {/* Section tabs */}
      <div style={{ display:"flex", gap:6, marginBottom:16, flexWrap:"wrap" }}>
        {TASK_SECTIONS.map(s => (
          <button key={s.id} onClick={() => { setActiveSection(s.id); setShowForm(false); }} style={{ padding:"9px 14px", borderRadius:12, border:"none", cursor:"pointer", background: sec.id===s.id?s.color:T.stone, color: sec.id===s.id?"#fff":T.sub, fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:700 }}>
            {s.icon} {s.label}
          </button>
        ))}
      </div>

      {/* Section description */}
      {isBonus && (
        <div style={{ background:"#FFFBE6", border:"1.5px solid #FFD70044", borderRadius:12, padding:"10px 14px", marginBottom:14 }}>
          <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:13, color:"#92700A" }}>
            ⭐ <strong>Bonus tasks</strong> earn extra points. Assign to a specific person or everyone, set a point value, and schedule them.
          </div>
        </div>
      )}
      {isOpen && (
        <div style={{ background:"#E8ECFF", border:"1.5px solid #6B8CFF44", borderRadius:12, padding:"10px 14px", marginBottom:14 }}>
          <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:13, color:"#3040A0" }}>
            📋 <strong>Open tasks</strong> show up every day until completed. Use for ongoing projects or standing to-dos.
          </div>
        </div>
      )}

      {/* Task list */}
      <div style={{ background:T.white, borderRadius:16, border:`2px solid ${T.border}`, padding:"18px", marginBottom:14 }}>
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:12 }}>
          <div style={{ fontSize:16, fontWeight:700, color:T.text }}>{activeMember.name}'s {sec.label} Tasks</div>
          <button onClick={() => setShowForm(!showForm)} style={{ background:sec.color, color:"#fff", border:"none", borderRadius:10, padding:"7px 14px", fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:700, cursor:"pointer" }}>+ Add</button>
        </div>
        {currentTasks.length===0
          ? <div style={{ textAlign:"center", padding:"16px 0", color:T.muted, fontFamily:"'Nunito',sans-serif", fontSize:14 }}>No tasks yet</div>
          : currentTasks.map(task => (
            <div key={task.id} style={{ display:"flex", alignItems:"center", gap:10, padding:"10px 12px", borderRadius:10, background:"#F8F7F4", border:`1px solid ${T.border}`, marginBottom:6 }}>
              <div style={{ flex:1 }}>
                <div style={{ fontFamily:"'Nunito',sans-serif", fontSize:13, fontWeight:600, color:T.text }}>{task.label}</div>
                <div style={{ fontSize:11, color:T.muted, marginTop:2, fontFamily:"'Nunito',sans-serif", display:"flex", gap:8 }}>
                  <span>{taskRecurrenceLabel(task)}</span>
                  {task.bonusPoints > 0 && <span style={{ color:"#92700A", fontWeight:700 }}>+{task.bonusPoints} pts</span>}
                </div>
              </div>
              <button onClick={async () => { await SB.deleteTask(task.id); setTasks(prev => ({ ...prev, [activeMember.id]: { ...prev[activeMember.id], [sec.id]: prev[activeMember.id][sec.id].filter(t=>t.id!==task.id) } })); }} style={{ width:28, height:28, borderRadius:8, background:"#FEE2E2", color:"#DC2626", border:"none", fontFamily:"'Fredoka',sans-serif", fontSize:14, fontWeight:700, cursor:"pointer" }}>×</button>
            </div>
          ))
        }
      </div>

      {/* Add task form */}
      {showForm && (
        <div style={{ background:T.white, borderRadius:16, border:`2px solid ${sec.color}44`, padding:"18px", marginBottom:14 }}>
          <h3 style={{ fontSize:16, fontWeight:700, color:T.text, margin:"0 0 14px" }}>New {sec.label} Task</h3>

          {/* Label */}
          <div style={{ marginBottom:12 }}>
            <label style={{ fontSize:12, fontWeight:700, color:T.sub, display:"block", marginBottom:5 }}>Task Description</label>
            <input value={form.label} onChange={e=>setForm(f=>({...f,label:e.target.value}))}
              placeholder={isBonus?"e.g. Babysitting for 2 hours":isOpen?"e.g. Clean out garage":"e.g. Read 30 minutes"}
              style={{ width:"100%", padding:"10px 12px", borderRadius:10, border:`2px solid ${T.border}`, fontFamily:"'Fredoka',sans-serif", fontSize:14, boxSizing:"border-box" }} />
          </div>

          {/* Bonus: point value + assignee */}
          {isBonus && (
            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:12, marginBottom:12 }}>
              <div>
                <label style={{ fontSize:12, fontWeight:700, color:T.sub, display:"block", marginBottom:5 }}>Point Value</label>
                <input type="number" min="1" max="20" value={form.bonusPoints} onChange={e=>setForm(f=>({...f,bonusPoints:+e.target.value}))}
                  style={{ width:"100%", padding:"10px 12px", borderRadius:10, border:`2px solid ${T.border}`, fontFamily:"'Fredoka',sans-serif", fontSize:14, boxSizing:"border-box" }} />
              </div>
              <div>
                <label style={{ fontSize:12, fontWeight:700, color:T.sub, display:"block", marginBottom:5 }}>Assign To</label>
                <select value={form.assignedTo} onChange={e=>setForm(f=>({...f,assignedTo:e.target.value}))}
                  style={{ width:"100%", padding:"10px 12px", borderRadius:10, border:`2px solid ${T.border}`, fontFamily:"'Fredoka',sans-serif", fontSize:14, boxSizing:"border-box" }}>
                  <option value="all">Current member ({activeMember.name})</option>
                  {family.map(m => <option key={m.id} value={m.id}>{m.emoji} {m.name}</option>)}
                </select>
              </div>
            </div>
          )}

          {/* Recurrence (not for open tasks) */}
          {!isOpen && (
            <>
              <div style={{ marginBottom:12 }}>
                <label style={{ fontSize:12, fontWeight:700, color:T.sub, display:"block", marginBottom:8 }}>Repeats</label>
                <div style={{ display:"flex", gap:6 }}>
                  {[{id:"once",label:"One-time"},{id:"daily",label:"Daily"},{id:"weekly",label:"Weekly"}].map(r => (
                    <button key={r.id} onClick={() => setForm(f=>({...f,recurrence:r.id}))} style={{ flex:1, padding:"9px 4px", borderRadius:10, border:"none", cursor:"pointer", background:form.recurrence===r.id?T.text:T.stone, color:form.recurrence===r.id?"#fff":T.sub, fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:700 }}>{r.label}</button>
                  ))}
                </div>
              </div>
              {form.recurrence === "weekly" && (
                <div style={{ marginBottom:12 }}>
                  <label style={{ fontSize:12, fontWeight:700, color:T.sub, display:"block", marginBottom:8 }}>Days of Week</label>
                  <div style={{ display:"flex", gap:5 }}>
                    {DOW_LABELS.map((d,i) => {
                      const on = form.dows.includes(i);
                      return <button key={i} onClick={() => setForm(f=>({...f,dows:on?f.dows.filter(x=>x!==i):[...f.dows,i].sort()}))} style={{ flex:1, padding:"8px 2px", borderRadius:9, border:`2px solid ${on?sec.color:"transparent"}`, cursor:"pointer", background:on?sec.color:T.stone, color:on?"#fff":T.sub, fontFamily:"'Fredoka',sans-serif", fontSize:11, fontWeight:700 }}>{d}</button>;
                    })}
                  </div>
                </div>
              )}
              {form.recurrence === "once" && (
                <div style={{ marginBottom:12 }}>
                  <label style={{ fontSize:12, fontWeight:700, color:T.sub, display:"block", marginBottom:5 }}>Date</label>
                  <input type="date" value={form.specificDate} onChange={e=>setForm(f=>({...f,specificDate:e.target.value}))} style={{ width:"100%", padding:"10px 12px", borderRadius:10, border:`2px solid ${T.border}`, fontFamily:"'Fredoka',sans-serif", fontSize:14, boxSizing:"border-box" }} />
                </div>
              )}
            </>
          )}

          <div style={{ display:"flex", gap:10 }}>
            <button onClick={addTask} style={{ flex:1, padding:"12px", borderRadius:12, background:sec.color, color:sec.id==="bonus"?"#333":"#fff", border:"none", fontFamily:"'Fredoka',sans-serif", fontSize:15, fontWeight:700, cursor:"pointer" }}>Add Task</button>
            <button onClick={() => { setShowForm(false); setForm(EMPTY_FORM); }} style={{ padding:"12px 20px", borderRadius:12, background:T.stone, color:T.sub, border:"none", fontFamily:"'Fredoka',sans-serif", fontSize:15, cursor:"pointer" }}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}



// ── Admin Goals ──────────────────────────────────────────────────────────────
function AdminGoals({ family, goals, setGoals, dbGoalRows }) {
  const [activeMember, setActiveMember] = useState(family[0]);
  const [activeQuad, setActiveQuad] = useState("spiritual");
  const [newGoal, setNewGoal] = useState("");
  const quad = QUAD.find(q=>q.id===activeQuad);
  const currentGoals = goals[activeMember.id]?.[activeQuad] || [];

  async function addGoal() {
    if (!newGoal.trim()) return;
    await SB.addGoal(activeMember.id, activeQuad, newGoal.trim());
    setGoals(prev => ({ ...prev, [activeMember.id]: { ...prev[activeMember.id], [activeQuad]: [...(prev[activeMember.id]?.[activeQuad]||[]), newGoal.trim()] } }));
    setNewGoal("");
  }

  return (
    <div>
      <h2 style={{ fontSize:22, fontWeight:700, color:T.text, margin:"0 0 6px" }}>🎯 Goal Setup</h2>
      <p style={{ fontSize:13, color:T.muted, margin:"0 0 18px", fontFamily:"'Nunito',sans-serif" }}>Add goals per person in each quadrant.</p>
      <div style={{ display:"flex", gap:8, marginBottom:16, overflowX:"auto" }}>
        {family.map(m => (
          <button key={m.id} onClick={() => setActiveMember(m)} style={{ display:"flex", alignItems:"center", gap:6, padding:"8px 16px", borderRadius:99, flexShrink:0, cursor:"pointer", background: activeMember.id===m.id?m.color:T.stone, border: activeMember.id===m.id?`2px solid ${m.color}`:"2px solid transparent" }}>
            <span style={{fontSize:15}}>{m.emoji}</span>
            <span style={{ fontFamily:"'Fredoka',sans-serif", fontSize:14, fontWeight:600, color: activeMember.id===m.id?"#fff":T.sub }}>{m.name}</span>
          </button>
        ))}
      </div>
      <div style={{ display:"flex", gap:6, marginBottom:16, flexWrap:"wrap" }}>
        {QUAD.map(q => (
          <button key={q.id} onClick={() => setActiveQuad(q.id)} style={{ padding:"9px 14px", borderRadius:12, border:"none", cursor:"pointer", background: activeQuad===q.id?q.color:T.stone, color: activeQuad===q.id?"#fff":T.sub, fontFamily:"'Fredoka',sans-serif", fontSize:13, fontWeight:700 }}>
            {q.icon} {q.label}
          </button>
        ))}
      </div>
      <div style={{ background:T.white, borderRadius:16, border:`2px solid ${T.border}`, padding:"18px", marginBottom:14 }}>
        <div style={{ fontSize:16, fontWeight:700, color:T.text, marginBottom:12 }}>{activeMember.name}'s {quad?.label} Goals</div>
        {currentGoals.length===0
          ? <div style={{ textAlign:"center", padding:"16px 0", color:T.muted, fontFamily:"'Nunito',sans-serif", fontSize:14 }}>No goals yet — add one below</div>
          : currentGoals.map((g,i) => (
            <div key={i} style={{ display:"flex", alignItems:"center", gap:10, padding:"10px 12px", borderRadius:10, background:"#F8F7F4", border:`1px solid ${T.border}`, marginBottom:6 }}>
              <span style={{ flex:1, fontFamily:"'Nunito',sans-serif", fontSize:13, fontWeight:600, color:T.text }}>{g}</span>
              <button onClick={async () => {
                if (dbGoalRows) {
                  const row = dbGoalRows.find(r => r.member_id===activeMember.id && r.quadrant===activeQuad && r.label===g);
                  if (row) await SB.deleteGoal(row.id);
                }
                setGoals(prev=>({ ...prev, [activeMember.id]: { ...prev[activeMember.id], [activeQuad]: prev[activeMember.id][activeQuad].filter((_,idx)=>idx!==i) } }));
              }} style={{ width:28, height:28, borderRadius:8, background:"#FEE2E2", color:"#DC2626", border:"none", fontSize:14, fontWeight:700, cursor:"pointer" }}>×</button>
            </div>
          ))
        }
      </div>
      <div style={{ display:"flex", gap:10 }}>
        <input value={newGoal} onChange={e=>setNewGoal(e.target.value)} onKeyDown={e=>e.key==="Enter"&&addGoal()} placeholder={`Add a ${quad?.label?.toLowerCase()||""} goal for ${activeMember.name}…`} style={{ flex:1, padding:"12px 16px", borderRadius:12, border:`2px solid ${T.border}`, fontFamily:"'Fredoka',sans-serif", fontSize:14 }} />
        <button onClick={addGoal} style={{ padding:"12px 20px", borderRadius:12, background:quad?.color||T.text, color:"#fff", border:"none", fontFamily:"'Fredoka',sans-serif", fontSize:15, fontWeight:700, cursor:"pointer" }}>Add</button>
      </div>
    </div>
  );
}


// ── Root App ──────────────────────────────────────────────────────────────────
function AppInner() {
  const [page, setPage]   = useState(() => weekendProfileActive() ? "calendar" : "today");
  const [calKey, setCalKey] = useState(0);
  const [weekendDays, setWeekendDays] = useState(WEEKEND_PROFILE.days);
  const [family]          = useState(FAMILY_INIT);
  const [adminMode, setAdminMode] = useState(false);
  const [loading, setLoading] = useState(true);
  const [screensaver, setScreensaver] = useState(false);
  const [checklistAlert, setChecklistAlert] = useState(null);
  const [alertDismissedFor, setAlertDismissedFor] = useState({});

  const [events,           setEvents]           = useState([]);
  const [choreAssignments, setChoreAssignments] = useState({});
  const [customChores,     setCustomChores]     = useState({});
  const [trips,            setTrips]            = useState([]);
  const [zoneCfg,          setZoneCfg]          = useState(DEFAULT_ZONE_CFG);
  const [tasks,            setTasks]            = useState(INIT_TASKS);
  const [goals,            setGoals]            = useState(INIT_GOALS);
  const [streaks,          setStreaks]           = useState(INIT_STREAKS);
  const [weekPts,          setWeekPts]          = useState(INIT_WEEK_PTS);
  const [rainbowDays,      setRainbowDays]       = useState([]);
  const [screensaverMsg,   setScreensaverMsg]    = useState("");
  const [screensaverPhotos, setScreensaverPhotos] = useState([]);
  const [allCompletions,   setAllCompletions]    = useState([]);
  const [dbTaskRows,       setDbTaskRows]        = useState([]);
  const [dbGoalRows,       setDbGoalRows]        = useState([]);

  async function loadAll() {
    setLoading(true);
    try {
      const evRows    = await SB.getEvents().catch(() => []);
      const choreRows = await SB.getChores().catch(() => []);
      const taskRows  = await SB.getTasks().catch(() => []);
      const goalRows  = await SB.getGoals().catch(() => []);
      const manualEvents = dbEventsToApp(evRows || []);

      const gcalEvents = [];
      for (const member of FAMILY_INIT) {
        try {
          const res = await fetch(`/api/calendar/events?memberId=${member.id}`);
          if (res.status === 200) {
            const text = await res.text();
            try {
              const data = JSON.parse(text);
              console.log(`📅 ${member.id}: ${data.events?.length || 0} events from`, data.calendarsFound?.join(', '));
              if (data.events && data.events.length > 0) gcalEvents.push(...data.events);
            } catch(parseErr) {
              console.warn(`⚠️ ${member.id} JSON parse failed`);
            }
          } else if (res.status !== 404) {
            console.warn(`⚠️ ${member.id} returned ${res.status}`);
          }
        } catch(e) {
          console.warn(`⚠️ ${member.id} fetch error:`, e.message);
        }
      }
      console.log(`📅 Total Google Calendar events loaded: ${gcalEvents.length}`);

      setEvents([...manualEvents, ...gcalEvents]);
      setChoreAssignments(dbChoresToApp(choreRows || []));
      setDbTaskRows(taskRows || []);
      setTasks(dbTasksToApp(taskRows || []));
      setDbGoalRows(goalRows || []);
      setGoals(dbGoalsToApp(goalRows || []));

      const rdRows = await SB.getRainbowDays().catch(() => []);
      setRainbowDays(rdRows || []);
      const msgRows = await SB.getSetting("screensaver_msg").catch(() => []);
      if (msgRows && msgRows[0] && msgRows[0].value) {
        setScreensaverMsg(msgRows[0].value);
      } else {
        // Fallback to localStorage
        try {
          const local = localStorage.getItem("familyos_screensaver_msg");
          if (local) setScreensaverMsg(local);
        } catch {}
      }
      try {
        const phRows = await SB.getSetting("screensaver_photos").catch(() => []);
        if (phRows && phRows[0] && phRows[0].value) {
          const arr = JSON.parse(phRows[0].value);
          if (Array.isArray(arr)) setScreensaverPhotos(arr);
        }
      } catch {}
      try {
        const wkRows = await SB.getSetting("weekend_profile").catch(() => []);
        if (wkRows && wkRows[0] && wkRows[0].value) {
          const arr = JSON.parse(wkRows[0].value);
          if (Array.isArray(arr) && arr.length) setWeekendDays(arr);
        }
      } catch {}
      const choreSettingRows = await SB.getSetting("custom_chores").catch(() => []);
      if (choreSettingRows && choreSettingRows[0] && choreSettingRows[0].value) {
        try { setCustomChores(JSON.parse(choreSettingRows[0].value)); } catch {}
      } else {
        try { const local = localStorage.getItem("familyos_customChores"); if (local) { setCustomChores(JSON.parse(local)); SB.upsertSetting("custom_chores", local).catch(()=>{}); } } catch {}
      }
      const tripRows = await SB.getSetting("family_trips").catch(() => []);
      if (tripRows && tripRows[0] && tripRows[0].value) {
        try { setTrips(JSON.parse(tripRows[0].value)); } catch {}
      }
      const zoneRows = await SB.getSetting("chore_zones").catch(() => []);
      if (zoneRows && zoneRows[0] && zoneRows[0].value) {
        try { setZoneCfg({ ...DEFAULT_ZONE_CFG, ...JSON.parse(zoneRows[0].value) }); } catch {}
      }
      const allCompRows = await sb("task_completions", "GET", null,
        `?completed_date=gte.${new Date(Date.now()-60*24*60*60*1000).toISOString().slice(0,10)}&order=completed_date.desc`
      ).catch(() => []);
      setAllCompletions(allCompRows || []);
    } catch(e) {
      console.error("Load error:", e);
    }
    setLoading(false);
  }

  async function saveCustomChores(next) {
    setCustomChores(next);
    try { await SB.upsertSetting("custom_chores", JSON.stringify(next)); }
    catch(e) { console.error("saveCustomChores error:", e); }
  }

  async function saveTrips(next) {
    setTrips(next);
    try { await SB.upsertSetting("family_trips", JSON.stringify(next)); }
    catch(e) { console.error("saveTrips error:", e); }
  }

  async function saveZoneCfg(next) {
    setZoneCfg(next);
    try { await SB.upsertSetting("chore_zones", JSON.stringify(next)); }
    catch(e) { console.error("saveZoneCfg error:", e); }
  }

  useEffect(() => {
    // Override root styles
    const rootEl = document.getElementById('root');
    if (rootEl) rootEl.style.cssText = 'max-width:100%!important;width:100%!important;margin:0!important;padding:0!important;';
    const overrideStyle = document.createElement('style');
    overrideStyle.textContent = `
      #root{max-width:100%!important;width:100%!important;margin:0!important;padding:0!important;}
      /* Force color emoji on all platforms including Windows touchscreens */
      * { font-variant-emoji: emoji; }
      .emoji-text, span[style*="fontSize"] {
        font-family: "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", "Twemoji Mozilla", sans-serif !important;
      }
    `;
    document.head.appendChild(overrideStyle);

    // Load Noto Color Emoji font for Windows touchscreen emoji support
    const emojiFont = document.createElement('link');
    emojiFont.rel = 'stylesheet';
    emojiFont.href = 'https://fonts.googleapis.com/css2?family=Noto+Color+Emoji&display=swap';
    document.head.appendChild(emojiFont);

    // ── Touchscreen monitor scroll fix ──────────────────────────────────────
    // Touchscreen monitors (non-mobile) send pointer events, not touch events.
    // This handler intercepts pointer drags and converts them to scroll.
    let pointerStartY = 0;
    let pointerStartX = 0;
    let scrollTarget = null;
    let isPointerDown = false;
    let lastPointerY = 0;
    let velocity = 0;
    let lastTime = 0;
    let rafId = null;

    function findScrollableParent(el) {
      while (el && el !== document.body) {
        const style = window.getComputedStyle(el);
        const overflowY = style.overflowY;
        if ((overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight) {
          return el;
        }
        el = el.parentElement;
      }
      return document.scrollingElement || document.documentElement;
    }

    function onPointerDown(e) {
      if (e.pointerType === 'mouse' && e.buttons !== 1) return;
      isPointerDown = true;
      pointerStartY = e.clientY;
      pointerStartX = e.clientX;
      lastPointerY = e.clientY;
      lastTime = performance.now();
      velocity = 0;
      scrollTarget = findScrollableParent(e.target);
      if (rafId) cancelAnimationFrame(rafId);
    }

    function onPointerMove(e) {
      if (!isPointerDown || !scrollTarget) return;
      const now = performance.now();
      const dt = now - lastTime;
      const dy = lastPointerY - e.clientY;
      const dx = pointerStartX - e.clientX;

      // Only scroll if moving more vertically than horizontally
      if (Math.abs(dy) < Math.abs(dx) * 0.5) return;

      if (dt > 0) velocity = dy / dt;
      lastPointerY = e.clientY;
      lastTime = now;
      scrollTarget.scrollTop += dy;
      e.preventDefault();
    }

    function onPointerUp(e) {
      if (!isPointerDown) return;
      isPointerDown = false;

      // Momentum scrolling
      let vel = velocity * 16;
      function momentum() {
        if (!scrollTarget || Math.abs(vel) < 0.5) return;
        scrollTarget.scrollTop += vel;
        vel *= 0.92;
        rafId = requestAnimationFrame(momentum);
      }
      rafId = requestAnimationFrame(momentum);
    }

    document.addEventListener('pointerdown', onPointerDown, { passive: false });
    document.addEventListener('pointermove', onPointerMove, { passive: false });
    document.addEventListener('pointerup', onPointerUp);
    document.addEventListener('pointercancel', onPointerUp);

    loadAll();

    const ALERT_TIMES=[{key:"130pm",h:13,m:30,daysOfWeek:null},{key:"150pm",h:13,m:50,daysOfWeek:null},{key:"2pm",h:14,m:0,daysOfWeek:null},{key:"payday",h:17,m:0,daysOfWeek:[0]}];
    function checkAlertTimes(){const now=new Date(new Date().toLocaleString("en-US",{timeZone:"America/Denver"}));const h=now.getHours(),m=now.getMinutes(),dow=now.getDay();const todayKey=`${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;for(const alert of ALERT_TIMES){if(h===alert.h&&m===alert.m){if(alert.daysOfWeek&&!alert.daysOfWeek.includes(dow))continue;const alertKey=`${alert.key}-${todayKey}`;setAlertDismissedFor(prev=>{if(prev[alertKey])return prev;setChecklistAlert(alert.key);return {...prev,[alertKey]:true};});}}}
    const alertInterval=setInterval(checkAlertTimes,30000);
    checkAlertTimes();

    // Screensaver inactivity timer
    let timer = null;
    function resetTimer() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { setScreensaver(true); if (weekendProfileActive()) { setPage("calendar"); setCalKey(k => k + 1); } }, SCREENSAVER_TIMEOUT_MS);
    }
    function onActivity() { setScreensaver(false); resetTimer(); }
    const events = ["mousedown","mousemove","keypress","touchstart","click","scroll"];
    events.forEach(e => window.addEventListener(e, onActivity, { passive: true }));
    resetTimer();

    const check = () => {
      const hash = window.location.hash;
      setAdminMode(hash.startsWith("#admin"));
      if (hash.includes("calendar_connected=true")) loadAll();
    };
    window.addEventListener("hashchange", check);
    check();

    return () => {
      clearInterval(alertInterval);
      window.removeEventListener("hashchange", check);
      events.forEach(e => window.removeEventListener(e, onActivity));
      if (timer) clearTimeout(timer);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('pointercancel', onPointerUp);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, []);

  const goAdmin = () => { window.location.hash = "#admin"; };

  const checklistAlertEl = checklistAlert ? (<ChecklistAlert type={checklistAlert} family={family} tasks={tasks} choreAssignments={choreAssignments} customChores={customChores} zoneCfg={zoneCfg} completions={null} onDismiss={()=>setChecklistAlert(null)}/>) : null;
  const screensaverEl = screensaver && !checklistAlert ? <Screensaver onDismiss={() => setScreensaver(false)} message={screensaverMsg} photos={screensaverPhotos} /> : null;

  if (loading) return (
    <>
      {checklistAlertEl}
      {screensaverEl}
      <div style={{ display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", height:"100vh", background:T.bg, fontFamily:"'Fredoka',sans-serif", gap:16 }}>
        <div style={{ fontSize:48 }}>🏡</div>
        <div style={{ fontSize:20, fontWeight:700, color:T.text }}>Loading Family OS…</div>
        <div style={{ fontSize:14, color:T.muted }}>Connecting to database</div>
      </div>
    </>
  );

  if (adminMode) return <AdminPage
    family={family} events={events} setEvents={setEvents}
    tasks={tasks} setTasks={setTasks} goals={goals} setGoals={setGoals}
    choreAssignments={choreAssignments} setChoreAssignments={setChoreAssignments}
    customChores={customChores} saveCustomChores={saveCustomChores}
    trips={trips} saveTrips={saveTrips}
    zoneCfg={zoneCfg} saveZoneCfg={saveZoneCfg}
    dbTaskRows={dbTaskRows} dbGoalRows={dbGoalRows} onReload={loadAll}
    screensaverMsg={screensaverMsg} setScreensaverMsg={setScreensaverMsg} screensaverPhotos={screensaverPhotos} setScreensaverPhotos={setScreensaverPhotos} weekendDays={weekendDays} setWeekendDays={setWeekendDays}
  />;

  return (
    <div style={{ background:T.bg, width:"100vw", minHeight:"100vh", overflowX:"hidden", userSelect:"none", WebkitUserSelect:"none", MozUserSelect:"none", touchAction:"pan-y" }}>
      {checklistAlertEl}
      {screensaverEl}
      <TopBar onAdmin={goAdmin} />
      {page==="trips"    && <TripsPage    trips={trips} family={family} />}
      {page==="calendar" && <CalendarPage key={calKey} family={family} events={events} weekendDays={weekendDays} />}
      {page==="week"     && <WeekPage     family={family} tasks={tasks} choreAssignments={choreAssignments} customChores={customChores} allCompletions={allCompletions} zoneCfg={zoneCfg} />}
      {page==="today"    && <TodayPage    family={family} tasks={tasks} choreAssignments={choreAssignments} customChores={customChores} zoneCfg={zoneCfg}
        onRainbowDay={(memberId, dateStr) => {
          SB.logRainbowDay(memberId, dateStr);
          SB.getRainbowDays().then(r => setRainbowDays(r||[]));
        }} />}
      {page==="progress" && <ProgressPage family={family} goals={goals} setGoals={setGoals}
        streaks={streaks} weekPts={weekPts} rainbowDays={rainbowDays}
        allCompletions={allCompletions} tasks={tasks} dbGoalRows={dbGoalRows}
        choreAssignments={choreAssignments} />}
      <BottomNav page={page} onPage={setPage} />
    </div>
  );
}

export default function App() {
  return <ErrorBoundary><AppInner /></ErrorBoundary>;
}
