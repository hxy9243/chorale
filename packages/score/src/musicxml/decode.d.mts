export function decodeMusicXml(
  bytes: ArrayBuffer | Uint8Array,
  parseXml: (xml: string) => { getElementsByTagName(tag: string): ArrayLike<{ getAttribute(name: string): string | null }> },
): Promise<string>;
