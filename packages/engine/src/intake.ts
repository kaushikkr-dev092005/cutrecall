/**
 * Embargo intake: turn a free-text instruction such as "hold Cam 07 frames 240-251 until 6 pm IST"
 * into a structured restriction draft. Deterministic and conservative: every assumption is listed,
 * and anything that cannot be read becomes a question. A draft never changes a campaign until a
 * person confirms it (applyDraft is called by the UI after a reviewed diff).
 */
import { assetKey, type AssetRevision, type Campaign, type Restriction } from './model.ts';
import type { Span } from './interval.ts';
import { inclusiveLabel } from './interval.ts';
import { localToInstant, parseInstant, wallTime, describeInstant, isValidZone } from './time.ts';
import { digestOf } from './hash.ts';

export interface DraftSource {
  readonly text: string;
  readonly issueKey?: string;
  readonly commentId?: string;
  readonly author?: string;
  readonly created?: string;
}

export interface RestrictionDraft {
  readonly id: string;
  readonly source: DraftSource;
  readonly asset: { readonly id: string; readonly revision: number; readonly label: string; readonly matched: string } | null;
  readonly span: Span | null;
  readonly spanText?: string;
  /** Restriction applies before this instant (embargo lift). */
  readonly before?: string;
  /** Restriction applies from this instant (consent withdrawn, takedown). */
  readonly notBefore?: string;
  readonly timeText?: string;
  readonly assumptions: readonly string[];
  /** Blocking: the draft cannot be applied until these are answered. */
  readonly questions: readonly string[];
  /** Existing restriction on the same source that this draft would revise. */
  readonly replaces?: { readonly id: string; readonly revision: number };
  /** Proposed restriction, present only when nothing blocks it. */
  readonly restriction: Restriction | null;
}

const ZONES: Readonly<Record<string, string>> = {
  ist: 'Asia/Kolkata', utc: 'UTC', gmt: 'UTC', z: 'UTC', bst: 'Europe/London', uk: 'Europe/London', cet: 'Europe/Paris', cest: 'Europe/Paris',
  est: 'America/New_York', edt: 'America/New_York', et: 'America/New_York', pst: 'America/Los_Angeles', pdt: 'America/Los_Angeles', pt: 'America/Los_Angeles',
  aest: 'Australia/Sydney', aedt: 'Australia/Sydney', aet: 'Australia/Sydney', jst: 'Asia/Tokyo', sgt: 'Asia/Singapore',
};
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const norm = (s: string) => s.toLowerCase().replace(/camera/g, 'cam').replace(/[^a-z0-9]/g, '');

/** Longest asset name (id or label head) mentioned in the text. */
function findAsset(c: Campaign, text: string): { asset: AssetRevision; matched: string } | null {
  const words = text.split(/\s+/).map((w) => w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '')).filter(Boolean);
  const names = c.assets.flatMap((a) => [a.id, a.label.split(' · ')[0]!].map((n) => ({ a, n: norm(n) })));
  let best: { asset: AssetRevision; matched: string; len: number } | null = null;
  for (let i = 0; i < words.length; i++)
    for (let k = 1; k <= 4 && i + k <= words.length; k++) {
      const phrase = words.slice(i, i + k).join(' ');
      const n = norm(phrase);
      if (!n) continue;
      for (const x of names)
        if (x.n === n && (!best || n.length > best.len || (n.length === best.len && x.a.revision > best.asset.revision))) best = { asset: x.a, matched: phrase, len: n.length };
    }
  return best ? { asset: best.asset, matched: best.matched } : null;
}

interface TimeHit {
  readonly kind: 'before' | 'notBefore' | 'none';
  readonly text: string;
  readonly index: number;
  readonly length: number;
  readonly hour?: number;
  readonly minute?: number;
  readonly zone?: string;
  readonly date?: { y?: number; m: number; d: number } | 'today' | 'tomorrow';
  readonly iso?: string;
}

const LIFT = /\b(until|till|til|lifts?(?:\s+at)?|lifting\s+at|embargoed\s+until|before|up\s+to)\b/i;
const START = /\b(not\s+before|from|starting(?:\s+at)?|effective(?:\s+from)?|as\s+of|after|withdrawn\s+(?:from|at|as\s+of))\b/i;
const NO_LIFT = /\b(no\s+lift|permanent(?:ly)?|indefinite(?:ly)?|until\s+further\s+notice|never\s+(?:publish|use|air))\b/i;
const ISO = /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2}))\b/;
// A time of day needs am/pm, a zone, "noon"/"midnight", or a preceding lift/start keyword (checked by the caller).
const CLOCK = /\b(noon|midnight|(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)|(\d{1,2})[:.](\d{2})(?!\s*[:.]\d))(?:\s*(?:hrs|h))?(?:\s+(?:in\s+)?([A-Za-z]{1,5}\b|[A-Z][A-Za-z_]+\/[A-Za-z_]+))?/gi;
const DATE = /\b(?:(\d{4})-(\d{2})-(\d{2})|(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:,?\s+(\d{4}))?|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?|(today|tomorrow|tonight))\b/i;

function findTime(text: string): TimeHit | null {
  if (NO_LIFT.test(text)) {
    const m = NO_LIFT.exec(text)!;
    return { kind: 'none', text: m[0], index: m.index, length: m[0].length };
  }
  const iso = ISO.exec(text);
  if (iso) {
    const pre = text.slice(Math.max(0, iso.index - 30), iso.index);
    return { kind: START.test(pre) && !LIFT.test(pre) ? 'notBefore' : 'before', text: iso[0], index: iso.index, length: iso[0].length, iso: iso[1]! };
  }
  CLOCK.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CLOCK.exec(text))) {
    const pre = text.slice(Math.max(0, m.index - 40), m.index);
    const lift = LIFT.exec(pre), start = START.exec(pre);
    const zoneWord = m[7] && (ZONES[m[7].toLowerCase()] ?? (m[7].includes('/') && isValidZone(m[7]) ? m[7] : undefined));
    const explicit = !!m[4] || !!zoneWord || /noon|midnight/i.test(m[1]!);
    if (!explicit && !lift && !start) continue; // a bare "10:12" with no keyword is a timecode, not a clock time
    let hour: number, minute: number;
    if (/noon/i.test(m[1]!)) [hour, minute] = [12, 0];
    else if (/midnight/i.test(m[1]!)) [hour, minute] = [0, 0];
    else if (m[4]) {
      hour = Number(m[2]) % 12 + (/p/i.test(m[4]) ? 12 : 0);
      minute = Number(m[3] ?? 0);
    } else [hour, minute] = [Number(m[5]), Number(m[6])];
    if (hour > 23 || minute > 59) continue;
    const kind = start && (!lift || start.index > lift.index) ? 'notBefore' : 'before';
    const tail = text.slice(m.index, m.index + m[0].length + 40);
    const head = text.slice(Math.max(0, m.index - 30), m.index);
    const dm = DATE.exec(tail) ?? DATE.exec(head);
    let date: TimeHit['date'];
    if (dm) {
      if (dm[1]) date = { y: Number(dm[1]), m: Number(dm[2]), d: Number(dm[3]) };
      else if (dm[4]) date = { m: MONTHS.indexOf(dm[5]!.toLowerCase().slice(0, 3)) + 1, d: Number(dm[4]), ...(dm[6] ? { y: Number(dm[6]) } : {}) };
      else if (dm[7]) date = { m: MONTHS.indexOf(dm[7]!.toLowerCase().slice(0, 3)) + 1, d: Number(dm[8]), ...(dm[9] ? { y: Number(dm[9]) } : {}) };
      else date = /tomorrow/i.test(dm[10]!) ? 'tomorrow' : 'today';
    }
    return { kind, text: m[0].trim(), index: m.index, length: m[0].length, hour, minute, ...(zoneWord ? { zone: zoneWord } : {}), ...(date ? { date } : {}) };
  }
  return null;
}

/**
 * Wording that releases or clears footage instead of restricting it. Matching is deliberately wide:
 * a false match costs one confirmation question, a miss would extend a restriction the author meant to drop.
 */
const NEGATE = String.raw`(?:do\s*not|don'?t|does\s*not|doesn'?t|should\s*not|shouldn'?t|must\s*not|mustn'?t|need\s*not|needn'?t|no\s+need\s+to|not)`;
const RELEASE = new RegExp(
  [
    String.raw`\bclear(?:ed|ance)?\b`,
    String.raw`\bapproved?\s+(?:for|to)\s+(?:release|publish|publication|use|air|run)\w*`,
    String.raw`\bun(?:restricted|embargoed|blocked)\b`,
    String.raw`\bno\s+longer\s+(?:restricted|embargoed|held|blocked|needs?|required|applies|apply|under)\b`,
    String.raw`\bno\s+(?:further\s+|more\s+)?(?:restrictions?|embargoes|embargos?|holds?|bans?)\b`,
    String.raw`\b${NEGATE}\s+(?:to\s+)?(?:be\s+)?(?:restrict(?:ed)?|embargo(?:ed)?|held?|hold|block(?:ed)?|pull(?:ed)?|withh[eo]ld|withheld)\b`,
    String.raw`\blift(?:ed|ing)?\s+(?:the\s+|this\s+|that\s+|all\s+)?(?:hold|restriction|embargo|ban|block)s?\b`,
    String.raw`\b(?:remov|releas|drop|end|cancel)(?:e|ed|ing|es)?\s+(?:the\s+|this\s+|that\s+|all\s+)?(?:hold|restriction|embargo|ban|block)s?\b`,
    String.raw`\b(?:hold|restriction|embargo|ban|block)s?\s+(?:is\s+|was\s+|has\s+been\s+|have\s+been\s+|been\s+)?(?:lifted|removed|released|dropped|cancell?ed|over|ended)\b`,
    String.raw`\b(?:has|have|had|is|was|were|are|now)\s+(?:now\s+|already\s+)?(?:been\s+)?(?:lifted|removed|dropped|cancell?ed)\b`,
    String.raw`\b(?:ok(?:ay)?|good|safe|fine|free|allowed|permitted|cleared)\s+to\s+(?:go|use|used|publish|air|run|release|post)\b`,
    String.raw`\b(?:can|may)\s+(?:now\s+)?(?:be\s+)?(?:used|published|aired|run|released|posted|use|publish|air)\b`,
  ].join('|'),
  'i',
);
/** Wording that restricts, holds or withdraws footage. */
const RESTRICTING = /\b(?:hold|holds|held|holding|restrict\w*|embargo\w*|block\w*|withh[eo]ld\w*|withdr[ae]w\w*|withdrawn|pull(?:ed)?|take\s*down|takedown|ban(?:ned)?|freeze|frozen|suspend\w*|pause[d]?|quarantine\w*|consent|revok\w*|(?:do\s*not|don'?t|never|must\s*not|cannot|can'?t)\s+(?:be\s+)?(?:use|used|publish|published|air|aired|run|release|released|post|posted|show|shown))\b/i;

const pad = (n: number) => String(n).padStart(2, '0');

/** Timecode (SS:FF, MM:SS:FF or HH:MM:SS:FF, counted from the clip's first frame) or a plain frame number. */
function toFrame(tok: string, fps: number): number | null {
  if (/^\d+$/.test(tok)) return Number(tok);
  const parts = tok.split(/[:;.]/).map(Number);
  if (parts.some((p) => !Number.isInteger(p))) return null;
  const [ff, ss = 0, mm = 0, hh = 0] = [...parts].reverse() as [number, number?, number?, number?];
  if (ff >= fps || ss > 59 || mm > 59) return null;
  return ((hh * 60 + mm) * 60 + ss) * fps + ff;
}

const TOKEN = String.raw`(\d{1,2}(?:[:;.]\d{2}){1,3}|\d+)`;
const RANGE = new RegExp(String.raw`(?:\bframes?\s+|\btc\s+|\btimecode\s+|\bfrom\s+)?${TOKEN}\s*(?:-|–|—|\bto\b|\bthrough\b|\bthru\b|\buntil\s+frame\b)\s*${TOKEN}`, 'i');
const THROUGH = new RegExp(String.raw`\b(?:through|thru|up\s+to\s+frame|to\s+frame)\s+(?:frame\s+)?${TOKEN}`, 'i');
const SINGLE = new RegExp(String.raw`\bframe\s+${TOKEN}\b`, 'i');

function findSpan(text: string, fps: number, frames: number, existing: Restriction | undefined, assumptions: string[], questions: string[]): { span: Span | null; text?: string } {
  const unit = (a: string, b?: string) => (/[:;.]/.test(a) || (b && /[:;.]/.test(b)) ? 'timecode' : 'frames');
  const check = (s: Span, t: string): { span: Span | null; text: string } => {
    if (s.end <= s.start) {
      questions.push(`"${t}" ends before it starts.`);
      return { span: null, text: t };
    }
    if (s.start < 0 || s.end > frames) {
      questions.push(`"${t}" is outside the source, which has frames 0–${frames - 1}.`);
      return { span: null, text: t };
    }
    return { span: s, text: t };
  };
  const r = RANGE.exec(text);
  if (r) {
    const a = toFrame(r[1]!, fps), b = toFrame(r[2]!, fps);
    if (a === null || b === null) {
      questions.push(`Could not read "${r[0].trim()}" as frames or timecode at ${fps} fps.`);
      return { span: null, text: r[0].trim() };
    }
    assumptions.push(unit(r[1]!, r[2]) === 'timecode' ? `Read ${r[1]}–${r[2]} as timecode from the clip's first frame at ${fps} fps, end inclusive.` : `Read ${r[1]}–${r[2]} as source frames, end inclusive.`);
    return check({ start: a, end: b + 1 }, r[0].trim());
  }
  const t = THROUGH.exec(text);
  if (t) {
    const b = toFrame(t[1]!, fps);
    if (b === null) {
      questions.push(`Could not read "${t[0].trim()}" as a frame or timecode.`);
      return { span: null, text: t[0].trim() };
    }
    const start = existing?.span.start;
    if (start === undefined) {
      questions.push(`"${t[0].trim()}" gives only an end. Which frame does the restriction start at?`);
      return { span: null, text: t[0].trim() };
    }
    assumptions.push(`Kept the current start frame ${start} and read "${t[0].trim()}" as the new last restricted frame (${b}).`);
    return check({ start, end: b + 1 }, t[0].trim());
  }
  const s = SINGLE.exec(text);
  if (s) {
    const a = toFrame(s[1]!, fps);
    if (a !== null) {
      assumptions.push(`Read a single frame ${a}.`);
      return check({ start: a, end: a + 1 }, s[0].trim());
    }
  }
  if (existing) {
    assumptions.push(`No frames given; kept the current frames ${inclusiveLabel(existing.span)}.`);
    return { span: existing.span };
  }
  questions.push('Which frames are restricted? Give a range such as "frames 240-251" or "00:00:10:00-00:00:10:11".');
  return { span: null };
}

function resolveTime(c: Campaign, hit: TimeHit, now: string, existing: Restriction | undefined, assumptions: string[], questions: string[]): string | null {
  if (hit.iso) {
    parseInstant(hit.iso);
    return hit.iso;
  }
  const zone = hit.zone ?? c.zone;
  if (!hit.zone) assumptions.push(`No time zone given; used the campaign zone ${c.zone}.`);
  let date: string;
  const today = wallTime(parseInstant(now), zone).date;
  if (hit.date === 'today') date = today;
  else if (hit.date === 'tomorrow') date = wallTime(parseInstant(now) + 86_400_000, zone).date;
  else if (hit.date) {
    const y = hit.date.y ?? Number(today.slice(0, 4));
    date = `${y}-${pad(hit.date.m)}-${pad(hit.date.d)}`;
    if (!hit.date.y) assumptions.push(`No year given; used ${y}.`);
  } else {
    // No date: the day of the current lift for this source, else the next release day in the campaign.
    const ref = existing?.before ?? existing?.notBefore;
    const upcoming = c.deliveries.map((d) => parseInstant(d.publishAt)).filter((t) => t >= parseInstant(now)).sort((a, b) => a - b)[0];
    date = ref ? wallTime(parseInstant(ref), zone).date : upcoming !== undefined ? wallTime(upcoming, zone).date : today;
    assumptions.push(ref ? `No date given; used the day of the current restriction time (${date}).` : upcoming !== undefined ? `No date given; used the next release day ${date}.` : `No date given; used today (${date}).`);
  }
  const res = localToInstant(date, `${pad(hit.hour!)}:${pad(hit.minute!)}`, zone);
  if (res.kind === 'nonexistent') {
    questions.push(res.message);
    return null;
  }
  if (res.kind === 'ambiguous') {
    questions.push(`${date} ${pad(hit.hour!)}:${pad(hit.minute!)} happens twice in ${zone} (${res.options.map((o) => o.offset).join(' or ')}). Which one?`);
    return null;
  }
  const local = describeInstant(res.instant, zone);
  return `${local.local.slice(0, 10)}T${local.local.slice(11, 16)}:00${local.local.slice(-6)}`;
}

/** Read an instruction and propose a restriction. Pure; `now` anchors "today" and default dates. */
export function draftRestriction(c: Campaign, source: DraftSource, o: { now: string }): RestrictionDraft {
  const text = source.text.slice(0, 2000);
  const assumptions: string[] = [];
  const questions: string[] = [];
  const intent = text.replace(/[\u2018\u2019]/g, "'");
  const release = RELEASE.exec(intent);
  if (release)
    questions.push(`This text reads as a release or clearance ("${release[0]}"), not as a restriction. CutRecall will not extend or create a restriction from it. Confirm the intent: if footage is meant to be held, restate it with the frames and a lift time; if it is meant to be released, record that outside this draft.`);
  const found = findAsset(c, text);
  if (!found) questions.push(`Which source is restricted? Name one of: ${c.assets.map((a) => `${a.label.split(' · ')[0]} (${a.id})`).join(', ')}.`);
  const asset = found?.asset;
  const existing = asset ? c.restrictions.find((r) => assetKey(r.asset) === assetKey(asset)) : undefined;
  const hit = findTime(text);
  // Blank the clock time, dates and the source name before reading frames, so "18:00", "2026-12-20"
  // or "Cam 07" are never taken as frame numbers.
  let frameText = hit ? text.slice(0, hit.index) + ' '.repeat(hit.length) + text.slice(hit.index + hit.length) : text;
  frameText = frameText.replace(new RegExp(DATE.source, 'gi'), (m) => ' '.repeat(m.length)).replace(new RegExp(ISO.source, 'g'), (m) => ' '.repeat(m.length));
  if (found) frameText = frameText.replace(found.matched, ' '.repeat(found.matched.length));
  const fps = asset ? Math.round(asset.rate.num / asset.rate.den) : 24;
  const { span, text: spanText } = asset ? findSpan(frameText, fps, asset.available.end, existing, assumptions, questions) : { span: null, text: undefined };
  // Nothing to act on: a source is named, but no frames, no time and no restricting verb.
  if (asset && !release && !spanText && !hit && !RESTRICTING.test(intent) && !NO_LIFT.test(intent))
    questions.push(`No change was found in this text for ${asset.label.split(' · ')[0]}: it gives no frames, no time and no restricting instruction such as "hold" or "do not use". Nothing was drafted.`);
  let before: string | undefined, notBefore: string | undefined;
  if (!hit) {
    if (existing && (existing.before || existing.notBefore)) {
      before = existing.before;
      notBefore = existing.notBefore;
      assumptions.push('No time given; kept the current restriction times.');
    } else questions.push('No lift time found. Say "until <time>", "from <time>", or "no lift" if it applies to every publication.');
  } else if (hit.kind === 'none') assumptions.push(`"${hit.text}": applies to every publication, with no lift time.`);
  else {
    const iso = resolveTime(c, hit, o.now, existing, assumptions, questions);
    if (iso) {
      if (hit.kind === 'before') before = iso;
      else notBefore = iso;
    }
  }
  const id = `draft-${digestOf([c.id, text, o.now]).slice(0, 12)}`;
  const blocked = questions.length > 0 || !asset || !span;
  const evidence = { kind: 'document' as const, ref: source.issueKey ? `${source.issueKey}${source.commentId ? `#comment-${source.commentId}` : ''}` : 'pasted text', excerpt: text.slice(0, 300) };
  const restriction: Restriction | null = blocked
    ? null
    : existing
      ? (() => {
          const { before: _b, notBefore: _n, confirmedBy: _c, ...base } = existing;
          return { ...base, revision: existing.revision + 1, span: span!, ...(before ? { before } : {}), ...(notBefore ? { notBefore } : {}), evidence };
        })()
      : {
          id: `intake-${digestOf([assetKey(asset!), span, before ?? '', notBefore ?? '']).slice(0, 10)}`,
          revision: 1,
          label: `${asset!.label.split(' · ')[0]} restriction${source.issueKey ? ` (${source.issueKey})` : ''}`,
          asset: { id: asset!.id, revision: asset!.revision },
          span: span!,
          ...(before ? { before } : {}),
          ...(notBefore ? { notBefore } : {}),
          reason: text.slice(0, 200),
          authority: source.author ?? 'unconfirmed',
          evidence,
        };
  return {
    id,
    source: { ...source, text },
    asset: asset ? { id: asset.id, revision: asset.revision, label: asset.label, matched: found!.matched } : null,
    span: span ?? null,
    ...(spanText ? { spanText } : {}),
    ...(before ? { before } : {}),
    ...(notBefore ? { notBefore } : {}),
    ...(hit ? { timeText: hit.text } : {}),
    assumptions,
    questions,
    ...(existing ? { replaces: { id: existing.id, revision: existing.revision } } : {}),
    restriction,
  };
}

/** Apply a confirmed draft, optionally with values the producer corrected on the review screen. */
export function applyDraft(c: Campaign, d: RestrictionDraft, confirmedBy: string, edits: { span?: Span; before?: string | null; notBefore?: string | null } = {}): Campaign {
  if (!d.restriction) throw new Error(`The draft still has open questions: ${d.questions.join(' ')}`);
  const span = edits.span ?? d.restriction.span;
  const asset = c.assets.find((a) => assetKey(a) === assetKey(d.restriction!.asset));
  if (!asset) throw new Error(`Source ${assetKey(d.restriction.asset)} is not in this campaign.`);
  if (!Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end) || span.start < asset.available.start || span.end > asset.available.end || span.end <= span.start)
    throw new Error(`Frames must lie within ${inclusiveLabel(asset.available)}.`);
  const { before: b0, notBefore: n0, ...rest } = d.restriction;
  const before = edits.before === undefined ? b0 : edits.before ?? undefined;
  const notBefore = edits.notBefore === undefined ? n0 : edits.notBefore ?? undefined;
  if (before) parseInstant(before);
  if (notBefore) parseInstant(notBefore);
  const r: Restriction = { ...rest, span, ...(before ? { before } : {}), ...(notBefore ? { notBefore } : {}), confirmedBy };
  const target = d.replaces?.id ?? r.id;
  if (d.replaces && !c.restrictions.some((x) => x.id === d.replaces!.id && x.revision === d.replaces!.revision))
    throw new Error(`${d.replaces.id} changed after this draft was made. Draft it again from the current campaign.`);
  return c.restrictions.some((x) => x.id === target) ? { ...c, restrictions: c.restrictions.map((x) => (x.id === target ? r : x)) } : { ...c, restrictions: [...c.restrictions, r] };
}
