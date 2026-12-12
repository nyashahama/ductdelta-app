/** Web build (local verification only): the browser's HTTP cache stands in. */
export async function downloadPageImage(): Promise<null> {
  return null;
}

export function localPageImages(): Set<string> {
  return new Set();
}

export function deletePageImages(): void {}
