// Entry of public/assets/notebook-runtime/agent.js: lets the AI Agent turn a MATLAB plot into a picture.
import { renderPlot, plotToPng } from '../../shared/plot-view';

export async function figureToPng(spec: Parameters<typeof renderPlot>[0]): Promise<string> {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:640px;height:460px';
  document.body.append(host);
  try {
    const svg = renderPlot(spec);
    host.append(svg);
    const blob = await plotToPng(svg);
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } finally { host.remove(); }
}
