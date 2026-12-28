// Code suggestions for Python cells: keywords, builtins, names from the notebook's cells, and the
// members of the libraries students use most. Static lists, so they work before Python is downloaded.
import { localCompletionSource, globalCompletion } from '@codemirror/lang-python';
import type { Completion, CompletionContext, CompletionSource } from '@codemirror/autocomplete';
import { ifNotIn } from '@codemirror/autocomplete';

const members = (names: string, type = 'function'): Completion[] => names.split(' ').map((label) => ({ label, type }));

export const LIBRARIES: Record<string, Completion[]> = {
  numpy: members('array asarray arange linspace zeros ones full eye reshape concatenate stack vstack hstack where clip sum mean median std var min max argmin argmax sort argsort unique dot matmul transpose sqrt exp log abs round random linalg uint8 float32 int32 pi newaxis'),
  'matplotlib.pyplot': members('figure subplots subplot plot scatter bar barh hist imshow imread contour pie boxplot title suptitle xlabel ylabel legend grid axis xlim ylim xticks yticks colorbar tight_layout savefig show close'),
  cv2: members('imread imwrite imshow cvtColor resize GaussianBlur medianBlur blur bilateralFilter threshold adaptiveThreshold Canny Sobel Laplacian equalizeHist findContours drawContours rectangle circle line putText filter2D erode dilate morphologyEx getStructuringElement calcHist addWeighted flip rotate split merge COLOR_BGR2GRAY COLOR_BGR2RGB THRESH_BINARY THRESH_OTSU IMREAD_GRAYSCALE'),
  pandas: members('DataFrame Series read_csv concat merge to_datetime to_numeric get_dummies isna notna'),
  math: members('sqrt floor ceil log log2 log10 exp sin cos tan pi e inf factorial gcd isclose'),
};
const MODULES = members('numpy matplotlib.pyplot cv2 pandas skimage sklearn scipy PIL math random os', 'namespace');

/** `import numpy as np` -> { np: 'numpy' } over all cells. */
export function aliases(code: string): Record<string, string> {
  const out: Record<string, string> = { np: 'numpy', plt: 'matplotlib.pyplot', cv2: 'cv2', pd: 'pandas', math: 'math' };
  for (const m of code.matchAll(/^\s*import\s+([\w.]+)(?:\s+as\s+(\w+))?/gm)) out[m[2] || m[1]] = m[1];
  return out;
}

export function pythonCompletions(codeSources: () => string[]): CompletionSource[] {
  const library = (context: CompletionContext) => {
    const imported = context.matchBefore(/^\s*(?:import|from)\s+[\w.]*/);
    if (imported) return { from: imported.from + imported.text.search(/[\w.]*$/), options: MODULES };
    const member = context.matchBefore(/[A-Za-z_]\w*\.\w*$/);
    if (!member) return null;
    const dot = member.text.indexOf('.');
    const options = LIBRARIES[aliases(codeSources().join('\n'))[member.text.slice(0, dot)]];
    return options ? { from: member.from + dot + 1, options, validFor: /^\w*$/ } : null;
  };
  return [library, localCompletionSource, ifNotIn(['String', 'Comment', 'PropertyName'], globalCompletion)];
}
