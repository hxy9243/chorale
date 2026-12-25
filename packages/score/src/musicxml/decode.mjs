import JSZip from 'jszip';

/** Read a byte input as an MXL archive or plain UTF-8 MusicXML. */
export async function decodeMusicXml(bytes, parseXml) {
  let zip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }

  const manifest = zip.file('META-INF/container.xml');
  if (manifest) {
    const document = parseXml(await manifest.async('text'));
    const path = document.getElementsByTagName('rootfile')[0]?.getAttribute('full-path');
    const entry = path && zip.file(path);
    if (entry) return entry.async('text');
  }

  const entry = Object.values(zip.files).find((file) => (
    !file.dir && !file.name.startsWith('META-INF/') && /\.(xml|musicxml)$/i.test(file.name)
  ));
  if (!entry) throw new Error('The MXL archive does not contain a MusicXML score.');
  return entry.async('text');
}
