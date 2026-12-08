import test from "node:test";
import assert from "node:assert/strict";
import katex from "katex";
import { mathToSpeech, numberToEnglish } from "../public/src/shared/tts/math-speech.js";

// Parse with the same KaTeX version the pages load from the CDN (0.16.9).
const parse = (tex) => katex.__parse(tex, { throwOnError: true });
const say = (tex) => mathToSpeech(tex, parse);

test("fractions are spoken in English", () => {
  assert.equal(say("\\frac{1}{2}"), "one half");
  assert.equal(say("\\frac{a}{b}"), "ay over b");
  assert.equal(say("\\frac{a+b}{c}"), "the fraction with numerator ay plus b. and denominator c. end fraction");
});

test("powers, roots, operators", () => {
  assert.equal(say("x^2+3x-5=0"), "x squared plus three x minus five equals zero");
  assert.equal(say("x^3"), "x cubed");
  assert.equal(say("x^{n+1}"), "x to the power n plus one");
  assert.equal(say("\\sqrt{x}"), "the square root of x");
  assert.equal(say("\\sqrt[3]{x}"), "the cube root of x");
});

test("functions, sums and integrals", () => {
  assert.equal(say("f(x)=2x"), "f of x equals two x");
  assert.equal(say("\\sum_{i=1}^{n} i"), "the sum from i equals one to n of i");
  assert.equal(say("\\int_0^1 x\\,dx"), "the integral from zero to one of x d x");
});

test("greek letters and symbols", () => {
  assert.equal(say("\\alpha \\leq \\pi"), "alpha is less than or equal to pi");
  assert.equal(say("a \\neq b"), "ay is not equal to b");
});

test("unparsable TeX yields an empty string instead of throwing", () => {
  assert.equal(say("\\frac{1}{"), "");
  assert.equal(mathToSpeech("x", () => { throw new Error("boom"); }), "");
});

test("numberToEnglish", () => {
  assert.equal(numberToEnglish("0"), "zero");
  assert.equal(numberToEnglish("42"), "forty two");
  assert.equal(numberToEnglish("105"), "one hundred five");
  assert.equal(numberToEnglish("12.5"), "twelve point five");
  assert.equal(numberToEnglish("-3"), "minus three");
  assert.equal(numberToEnglish("٧"), "seven");
  assert.equal(numberToEnglish("2500"), "two thousand five hundred");
});
