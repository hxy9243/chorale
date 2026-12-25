export interface MusicXmlExtractionLimits {
  maxXmlBytes?: number;
  maxContainerBytes?: number;
}

export function decodeMusicXml(
  bytes: ArrayBuffer | Uint8Array,
  parseXml: (xml: string) => { getElementsByTagName(tag: string): ArrayLike<{ getAttribute(name: string): string | null }> },
  limits?: MusicXmlExtractionLimits,
): Promise<string>;
