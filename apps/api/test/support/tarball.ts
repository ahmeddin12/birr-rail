import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

/**
 * The file names in a .tgz, read directly: a system tar differs between platforms (Git Bash's
 * GNU tar takes C:\ paths for remote hosts). A tar archive is 512-byte headers, each followed
 * by its file's content padded to 512 bytes, ending with empty blocks.
 */
export function tarballFiles(path: string): string[] {
  const archive = gunzipSync(readFileSync(path));
  const files: string[] = [];
  for (let offset = 0; offset + 512 <= archive.length;) {
    const header = archive.subarray(offset, offset + 512);
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
    if (name === '') break;
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '');
    const size = Number.parseInt(header.subarray(124, 136).toString('utf8').trim() || '0', 8);
    const type = String.fromCharCode(header[156] ?? 0);
    if (type === '0' || type === '\0') files.push(prefix === '' ? name : `${prefix}/${name}`);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}
