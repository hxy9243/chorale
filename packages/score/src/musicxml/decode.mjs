import JSZip from 'jszip';

function checkByteLimit(length, limit, label) {
  if (length > limit) throw new RangeError(`${label} exceeds the ${limit} byte limit.`);
}

function readZipText(entry, limit, label) {
  if (limit === Infinity) return entry.async('text');

  const decoder = new TextDecoder();
  let length = 0;
  let text = '';
  return new Promise((resolve, reject) => {
    const stream = entry.internalStream('uint8array');
    stream.on('data', (chunk) => {
      length += chunk.byteLength;
      try {
        checkByteLimit(length, limit, label);
      } catch (error) {
        stream.pause();
        reject(error);
        return;
      }
      text += decoder.decode(chunk, { stream: true });
    });
    stream.on('error', reject);
    stream.on('end', () => resolve(text + decoder.decode()));
    stream.resume();
  });
}

/** Read bytes as an MXL archive or plain UTF-8 MusicXML. */
export async function decodeMusicXml(bytes, parseXml, { maxXmlBytes = Infinity, maxContainerBytes = Infinity } = {}) {
  let zip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    checkByteLimit(bytes.byteLength, maxXmlBytes, 'MusicXML score');
    return new TextDecoder().decode(bytes);
  }

  const manifest = zip.file('META-INF/container.xml');
  if (manifest) {
    const document = parseXml(await readZipText(manifest, maxContainerBytes, 'MXL manifest'));
    const path = document.getElementsByTagName('rootfile')[0]?.getAttribute('full-path');
    const entry = path && zip.file(path);
    if (entry) return readZipText(entry, maxXmlBytes, 'MusicXML score');
  }

  const entry = Object.values(zip.files).find((file) => (
    !file.dir && !file.name.startsWith('META-INF/') && /\.(xml|musicxml)$/i.test(file.name)
  ));
  if (!entry) throw new Error('The MXL archive does not contain a MusicXML score.');
  return readZipText(entry, maxXmlBytes, 'MusicXML score');
}
