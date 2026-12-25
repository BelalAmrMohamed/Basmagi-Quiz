// PURE deterministic linter for lessons and Markdown (PDF) content.
import { lintQuizQuestions } from "./quiz-lint.js";

const MAX_WARNINGS = 6;

/** @returns {string[]} */
export function lintMarkdown(text) {
  const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
  const issues = [];
  let fence = "";
  const prose = [];
  const headings = []; // {level, title, hasContent}
  for (const line of lines) {
    const mark = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = "";
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      const prev = headings[headings.length - 1];
      if (prev && !prev.hasContent && level <= prev.level) issues.push(`empty section "${prev.title}"`);
      headings.push({ level, title: heading[2].trim().slice(0, 60), hasContent: false });
      prose.push(heading[2]);
      continue;
    }
    if (line.trim() && headings.length) headings[headings.length - 1].hasContent = true;
    if (mark) { fence = mark; continue; }
    prose.push(line);
  }
  const last = headings[headings.length - 1];
  if (last && !last.hasContent) issues.push(`empty section "${last.title}"`);
  if (fence) issues.push("unclosed code fence");

  const math = prose.join("\n").replace(/(`+)[\s\S]*?\1/g, "").replace(/\\\$/g, "");
  const display = math.split("$$").length - 1;
  if (display % 2) issues.push("unbalanced $$ math delimiter");
  else if ((math.replace(/\$\$/g, "").split("$").length - 1) % 2) issues.push("unbalanced $ math delimiter");
  return issues;
}

/** Lints a normalized lesson ({sections: [{title, blocks}]}). @returns {string[]} at most 6 messages */
export function lintLesson(lesson) {
  const out = [];
  const questions = [];
  const sectionOfQuestion = [];
  for (const [i, section] of (lesson?.sections || []).entries()) {
    const where = `Section ${i + 1} "${String(section?.title || "").slice(0, 40)}"`;
    const blocks = section?.blocks || [];
    if (!blocks.length || blocks.every((b) => b.type === "markdown" && !String(b.body || "").trim())) out.push(`${where}: empty section`);
    for (const block of blocks) {
      const texts = block.type === "markdown" ? [block.body] : block.type === "question" ? [block.prompt, block.explanation] : [];
      for (const text of texts) for (const issue of lintMarkdown(text)) out.push(`${where}: ${issue}`);
      if (block.type !== "question") continue;
      if (block.questionKind === "mcq" && !String(block.explanation || "").trim()) out.push(`${where}: MCQ without explanation`);
      questions.push({ prompt: block.prompt, options: block.options, correct: block.correctIndexes ?? block.correctIndex });
      sectionOfQuestion.push(where);
    }
  }
  for (const issue of lintQuizQuestions(questions).issues) out.push(`${sectionOfQuestion[issue.questions[0] - 1]}: ${issue.message}`);
  return [...new Set(out)].slice(0, MAX_WARNINGS);
}
