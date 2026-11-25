import { Zip, ZipPassThrough, strToU8 } from 'fflate';

const extensions = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['video/mp4', 'mp4'],
  ['audio/wav', 'wav'],
  ['audio/ogg', 'ogg'],
]);

type Media = { mime: string; base64: string };

export class OutcomeArchiveError extends Error {}

export async function buildOutcomeArchive(
  mediaIds: Iterable<string>,
  loadMedia: (id: string) => Promise<Media>,
  render: (paths: ReadonlyMap<string, string>) => string,
) {
  const ids = new Set(mediaIds);
  const paths = new Map<string, string>();
  const chunks: ArrayBuffer[] = [];
  const zip = new Zip((error, data) => {
    if (error) throw error;
    chunks.push(Uint8Array.from(data).buffer);
  });
  let size = 0;
  function add(path: string, data: Uint8Array) {
    size += data.length;
    if (size > 256 * 1024 * 1024) {
      throw new OutcomeArchiveError('归档内容超过 256 MB，请改用 Markdown 导出。');
    }
    const entry = new ZipPassThrough(path);
    zip.add(entry);
    entry.push(data, true);
  }

  try {
    if (ids.size >= 65535) throw new OutcomeArchiveError('归档包包含过多素材。');
    for (const id of ids) {
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) {
        throw new OutcomeArchiveError('归档包中存在无效的素材编号。');
      }
      const { mime, base64 } = await loadMedia(id);
      const extension = extensions.get(mime);
      if (!extension) throw new OutcomeArchiveError('归档包中存在无法辨识的素材格式。');
      const path = `media/${id}.${extension}`;
      add(
        path,
        Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)),
      );
      paths.set(id, path);
    }
    add('outcome.md', strToU8(render(paths)));
    zip.end();
    return new Blob(chunks, { type: 'application/zip' });
  } catch (error) {
    zip.terminate();
    throw error;
  }
}
