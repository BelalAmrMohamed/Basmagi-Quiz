// ============================================================================
// public/src/shared/tts/math-speech.js
// KaTeX parse tree -> spoken English. Pure: the parser is injected, so tests
// can pass katex.__parse and the browser defaults to window.katex.__parse.
// Math is always spoken in English, even inside Arabic lessons.
// ============================================================================

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const AR_DIGITS = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9" };

function intWords(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : "");
  if (n < 1000) return ONES[Math.floor(n / 100)] + " hundred" + (n % 100 ? " " + intWords(n % 100) : "");
  if (n < 1e6) return intWords(Math.floor(n / 1000)) + " thousand" + (n % 1000 ? " " + intWords(n % 1000) : "");
  return String(n).split("").map((d) => ONES[+d]).join(" ");
}

/** "12.5" -> "twelve point five"; "-3" -> "minus three". Arabic-Indic digits ok. */
export function numberToEnglish(raw) {
  let s = String(raw).replace(/[٠-٩]/g, (c) => AR_DIGITS[c]);
  const neg = /^[-−]/.test(s);
  s = s.replace(/^[-−]/, "");
  const [i, f] = s.split(".");
  let out = intWords(Number(i) || 0);
  if (f) out += " point " + f.split("").map((d) => ONES[+d]).join(" ");
  return (neg ? "minus " : "") + out;
}

const GREEK = { "α": "alpha", "β": "beta", "γ": "gamma", "δ": "delta", "ε": "epsilon", "θ": "theta", "λ": "lambda", "μ": "mu", "π": "pi", "σ": "sigma", "φ": "phi", "ω": "omega", "Δ": "delta", "Σ": "sigma", "Ω": "omega" };
const SYM = {
  "+": "plus", "−": "minus", "-": "minus", "±": "plus or minus", "×": "times", "⋅": "times", "·": "times", "÷": "divided by",
  "=": "equals", "≠": "is not equal to", "≤": "is less than or equal to", "≥": "is greater than or equal to",
  "<": "is less than", ">": "is greater than", "≈": "is approximately", "→": "approaches", "∞": "infinity", "∈": "belongs to",
  ",": ",", ";": ";", "!": "factorial", "∂": "partial", "/": "divided by", "|": "absolute value", "%": "percent",
};
const CMD = { "\\alpha": "α", "\\beta": "β", "\\gamma": "γ", "\\delta": "δ", "\\epsilon": "ε", "\\varepsilon": "ε", "\\theta": "θ", "\\lambda": "λ", "\\mu": "μ", "\\pi": "π", "\\sigma": "σ", "\\phi": "φ", "\\varphi": "φ", "\\omega": "ω", "\\Delta": "Δ", "\\Sigma": "Σ", "\\Omega": "Ω", "\\pm": "±", "\\times": "×", "\\cdot": "⋅", "\\div": "÷", "\\neq": "≠", "\\ne": "≠", "\\le": "≤", "\\leq": "≤", "\\ge": "≥", "\\geq": "≥", "\\approx": "≈", "\\to": "→", "\\rightarrow": "→", "\\infty": "∞", "\\in": "∈", "\\partial": "∂" };
const FUN = { "\\sin": "sine of", "\\cos": "cosine of", "\\tan": "tangent of", "\\ln": "natural log of", "\\log": "log of", "\\lim": "the limit", "\\int": "the integral", "\\sum": "the sum", "\\prod": "the product", "\\max": "max", "\\min": "min" };
// "a" alone is read as the article "uh" by most voices, so spell it phonetically.
const LETTER = { a: "ay" };
const ACCENT = { "\\bar": "bar", "\\hat": "hat", "\\vec": "vector", "\\dot": "dot", "\\tilde": "tilde" };

const isSimple = (n) => {
  if (!n) return true;
  const arr = Array.isArray(n) ? n : n.type === "ordgroup" ? n.body : [n];
  return arr.length <= 2 && arr.every((x) => ["mathord", "textord", "atom"].includes(x.type));
};
const squash = (s) => s.replace(/\s+/g, " ").replace(/\s+([,.;])/g, "$1").trim();

function defaultParse(tex) {
  const k = typeof globalThis !== "undefined" ? globalThis.katex : null;
  if (!k || typeof k.__parse !== "function") throw new Error("katex_unavailable");
  return k.__parse(tex, { throwOnError: true });
}

function seq(nodes, parseOk) {
  const out = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.type === "textord" && /^[0-9]$/.test(n.text)) {
      let j = i, s = "";
      while (j < nodes.length && nodes[j].type === "textord" && /^[0-9.]$/.test(nodes[j].text)) { s += nodes[j].text; j++; }
      out.push(numberToEnglish(s));
      i = j - 1;
      continue;
    }
    if (n.type === "atom" && n.family === "open") {
      let depth = 0, j = i;
      for (; j < nodes.length; j++) {
        if (nodes[j].type === "atom" && nodes[j].family === "open") depth++;
        if (nodes[j].type === "atom" && nodes[j].family === "close") { depth--; if (depth === 0) break; }
      }
      const inner = nodes.slice(i + 1, j);
      const hasOp = inner.some((x) => x.type === "atom" && ["bin", "rel"].includes(x.family));
      if (j < nodes.length && inner.length <= 3 && !hasOp) {
        const prev = nodes[i - 1];
        if (prev && prev.type === "mathord" && /^[fgh]$/i.test(prev.text)) out.push("of");
        out.push(seq(inner));
        i = j;
        continue;
      }
    }
    out.push(node(n));
  }
  return out.filter(Boolean).join(" ");
}
const sub = (n) => (!n ? "" : n.type === "ordgroup" ? seq(n.body) : seq([n]));
const bodyOf = (n) => (n.body ? (Array.isArray(n.body) ? seq(n.body) : sub(n.body)) : "");

function node(n) {
  switch (n.type) {
    case "ordgroup": return seq(n.body);
    case "styling": case "font": return bodyOf(n);
    case "mathord": case "textord": {
      const t = CMD[n.text] ?? n.text;
      if (GREEK[t]) return GREEK[t];
      if (/^[a-zA-Z]$/.test(t)) return LETTER[t.toLowerCase()] || t.toLowerCase();
      if (/^[0-9]$/.test(t)) return numberToEnglish(t);
      return SYM[t] || "";
    }
    case "atom": {
      if (n.family === "open") return "open paren";
      if (n.family === "close") return "close paren";
      return SYM[CMD[n.text] ?? n.text] || "";
    }
    case "spacing": case "kern": case "internal": case "delimsizing": return "";
    case "color": case "text": return seq(n.body);
    case "accent": {
      const b = sub(n.base);
      return ACCENT[n.label] ? `${b} ${ACCENT[n.label]}` : b;
    }
    case "leftright": return `open paren ${seq(n.body)} close paren`;
    case "genfrac": {
      const a = sub(n.numer), b = sub(n.denom);
      if (!n.hasBarLine) return `${a} choose ${b}`;
      const num = n.numer.type === "ordgroup" ? n.numer.body : [n.numer];
      const den = n.denom.type === "ordgroup" ? n.denom.body : [n.denom];
      if (num.length === 1 && den.length === 2 && /^(d|\\partial|∂)$/.test(num[0].text || "") && /^(d|\\partial|∂)$/.test(den[0].text || "")) {
        return `the derivative with respect to ${node(den[1])} of`;
      }
      if (a === "one" && b === "two") return "one half";
      if (isSimple(n.numer) && isSimple(n.denom)) return `${a} over ${b}`;
      return `the fraction with numerator ${a}. and denominator ${b}. end fraction`;
    }
    case "sqrt": {
      const b = sub(n.body);
      const idx = n.index ? sub(n.index) : "";
      if (idx === "three") return `the cube root of ${b}`;
      if (idx) return `the ${idx}-th root of ${b}`;
      return `the square root of ${b}${isSimple(n.body) ? "" : ". end root"}`;
    }
    case "supsub": {
      const { base, sup, sub: sb } = n;
      if (base?.type === "op" || base?.type === "operatorname") return opWithLimits(base, sb, sup);
      let out = base ? sub(base) : "";
      if (sb) out += ` sub ${sub(sb)}`;
      if (sup) {
        const s = sub(sup);
        out += s === "two" ? " squared" : s === "three" ? " cubed" : ` to the power ${s}`;
      }
      return out;
    }
    // \neq, \not=, \cancel ...: KaTeX keeps an HTML and a MathML twin; speak one of them.
    case "htmlmathml": return seq(n.mathml || n.html || []);
    case "op": return opWithLimits(n, null, null);
    case "operatorname": return seq(n.body);
    case "array": return n.body.map((r) => r.map((cell) => sub(cell)).filter(Boolean).join(" ")).join(". then ");
    default: return bodyOf(n);
  }
}

function opWithLimits(op, lo, hi) {
  const name = op.name || "";
  const f = FUN[name] ?? name.replace("\\", "");
  if (name === "\\int" || name === "\\sum" || name === "\\prod") {
    return squash(`${f} ${lo ? `from ${sub(lo)}` : ""} ${hi ? `to ${sub(hi)}` : ""} of`);
  }
  if (name === "\\lim") return squash(`${f} ${lo ? `as ${sub(lo)}` : ""} of`);
  return f;
}

/**
 * @param {string} tex LaTeX source
 * @param {(tex:string)=>any[]} [parse] defaults to window.katex.__parse
 * @returns {string} spoken English, or "" when the formula cannot be parsed
 */
export function mathToSpeech(tex, parse = defaultParse) {
  try {
    return squash(seq(parse(String(tex || "").trim())));
  } catch {
    return "";
  }
}
