import type { Track } from "@/types/episodes";

export function toVttTime(ts: string): string {
  const m = ts.trim().match(/^(\d+):(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/);
  if (!m) return ts.trim();
  const [, h, min, s, ms] = m;
  return `${h.padStart(2, "0")}:${min.padStart(2, "0")}:${s.padStart(2, "0")}.${ms.padEnd(3, "0").slice(0, 3)}`;
}

/**
 * Normalizes VTT, SRT, ASS, or SSA subtitle payloads into valid WebVTT based on
 * actual content (independent of URL extension or server headers).
 */
export function normalizeSubtitleToVtt(raw: string): string {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  if (!text) return "WEBVTT\n\n";

  if (text.startsWith("WEBVTT")) {
    return text
      .replace(
        /(\d{1,2}:\d{2}:\d{2}),(\d{1,3})(\s*-->\s*)(\d{1,2}:\d{2}:\d{2}),(\d{1,3})/g,
        (_m, t1, ms1, arrow, t2, ms2) =>
          `${toVttTime(`${t1}.${ms1}`)}${arrow}${toVttTime(`${t2}.${ms2}`)}`,
      )
      .replace(/^(WEBVTT[^\n]*)\n(?=(?:\d+\n)?\d{1,2}:\d{2}:\d{2})/m, "$1\n\n");
  }

  if (/^\[Script Info\]/i.test(text) || /^Dialogue:/im.test(text)) {
    const dialogueRe =
      /^Dialogue:\s*[^,]+,\s*([^,]+),\s*([^,]+),(?:[^,]*,){6}([\s\S]*)$/i;
    const cues: string[] = [];
    for (const line of text.split("\n")) {
      const m = line.match(dialogueRe);
      if (!m) continue;
      const body = m[3]
        .replace(/\{[^}]*\}/g, "")
        .replace(/\\[Nn]/g, "\n")
        .replace(/\\h/g, " ")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .join("\n");
      if (!body) continue;
      cues.push(`${cues.length + 1}\n${toVttTime(m[1])} --> ${toVttTime(m[2])}\n${body}`);
    }
    return `WEBVTT\n\n${cues.join("\n\n")}\n`;
  }

  const converted = text
    .replace(
      /(\d{1,2}:\d{2}:\d{2})[,.](\d{1,3})(\s*-->\s*)(\d{1,2}:\d{2}:\d{2})[,.](\d{1,3})/g,
      (_m, t1, ms1, arrow, t2, ms2) =>
        `${toVttTime(`${t1}.${ms1}`)}${arrow}${toVttTime(`${t2}.${ms2}`)}`,
    )
    .replace(/\{\\([ibu])0\}/gi, "</$1>")
    .replace(/\{\\([ibu])1\}/gi, "<$1>")
    .replace(/\{[^}]*\}/g, "");
  return `WEBVTT\n\n${converted}\n`;
}

function isEnglish(lang?: string): boolean {
  const l = (lang || "").toLowerCase();
  return l === "en" || l === "eng" || l.includes("english");
}

export function pickDefaultSubtitle(subtitles: Track[] | undefined): Track | undefined {
  const valid = (subtitles ?? []).filter(
    (track) => track.url && !track.url.includes("thumbnails"),
  );
  return (
    valid.find((t) => isEnglish(t.lang) && t.default) ||
    valid.find((t) => isEnglish(t.lang)) ||
    valid.find((t) => t.default) ||
    valid[0]
  );
}
