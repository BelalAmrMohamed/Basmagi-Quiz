// The sample images that every notebook can use without uploading anything (runtimes/matlab/interp/test/assets).
// One list for the authoring guide (lib.ts) and the MCP prompts (prompts.ts); tests/mcp-prompts.test.js checks it
// against the copy that is written in the web page's "copy prompt" text (public/src/features/home/notebook-input.js).
export const NOTEBOOK_SAMPLE_IMAGES = [
  "test.png",
  "testgray.png",
  "pepper.png",
  "Test2.png",
  "GrayTest1.png",
  "BinaryImage.png",
  "GrayscaleImage.png",
  "ColorImage.png",
  "test_lookup.gif",
] as const;

export const NOTEBOOK_SAMPLE_IMAGES_TEXT = NOTEBOOK_SAMPLE_IMAGES.join(", ");
