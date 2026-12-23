import { renderScene } from './render';
import type { SceneRequest } from './types';

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<{ id: number; request: SceneRequest }>) => void) | null;
  postMessage(message: unknown, transfer: Transferable[]): void;
};

scope.onmessage = ({ data }) => {
  const result = renderScene(data.request);
  scope.postMessage({ id: data.id, result }, [result.pixels.buffer]);
};
