/** Open the host browser's print dialog for a document from generateScorePdfHtml. */
export function printScoreHtml(html: string): boolean {
  if (typeof document === 'undefined') return false;
  const frame = document.createElement('iframe');
  frame.title = 'Printable score';
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(frame);
  try {
    const target = frame.contentWindow;
    if (!target?.document) return false;
    target.document.open();
    target.document.write(html);
    target.document.close();
    target.focus();
    target.print();
    return true;
  } catch {
    return false;
  } finally {
    setTimeout(() => frame.remove(), 1000);
  }
}
