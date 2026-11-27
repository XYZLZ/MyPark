/** Hands a blob to the browser as a file: object URL, anchor click, revoke (A16). */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  // Some browsers start the save after the click returns; revoke on the next turn.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
