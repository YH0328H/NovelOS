import { useEffect, useState } from 'react';
import type { Asset } from '../../../packages/shared-types/desktop-workspace';
import { explain, workspace } from './workspace-api';

const limit = 1024 * 1024;
const types = 'image/png,image/jpeg,video/mp4,audio/wav,audio/ogg';
const imageTypes = new Set(['image/png', 'image/jpeg']);
const thumbnailLimit = 8;
const extensions: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'video/mp4': 'mp4',
  'audio/wav': 'wav',
  'audio/ogg': 'ogg',
};

type Preview = { mime: string; blob: Blob };

function mediaBlob(mime: string, base64: string) {
  if (!types.split(',').includes(mime)) throw Error('Unsupported media');
  return new Blob([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], { type: mime });
}

async function thumbnail(blob: Blob): Promise<Blob | null> {
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, 96 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  } finally {
    bitmap.close();
  }
}

export function BranchMedia({
  scope,
  items,
  readOnly = false,
}: {
  scope: { projectId: string; branchId: string };
  items: Asset[];
  readOnly?: boolean;
}) {
  const [assets, setAssets] = useState(items);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [preview, setPreview] = useState<Preview>();
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const { projectId, branchId } = scope;

  useEffect(() => {
    let active = true;
    const urls: string[] = [];
    setThumbnails({});
    void (async () => {
      for (const { id, revision } of assets.slice(0, thumbnailLimit)) {
        if (!active) return;
        try {
          const { mime, base64 } = await workspace('asset.read', {
            projectId,
            branchId,
            assetId: id,
            version: revision.version,
          });
          if (!active || !imageTypes.has(mime)) continue;
          const image = await thumbnail(mediaBlob(mime, base64));
          if (!active || !image) continue;
          const url = URL.createObjectURL(image);
          urls.push(url);
          setThumbnails((current) => ({ ...current, [id]: url }));
        } catch {
          // Missing, unsupported, or corrupt media keeps its list placeholder.
        }
      }
    })();
    return () => {
      active = false;
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [assets, projectId, branchId]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    setPreview(undefined);
    try {
      await action();
    } catch (error) {
      setMessage(explain(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="分支素材">
      <h2>分支素材</h2>
      <label>
        导入素材（最多 1 MiB）
        <input
          type="file"
          accept={types}
          disabled={busy || readOnly}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (!file) return;
            if (file.size > limit) {
              setMessage('素材超过 1 MiB。');
              return;
            }
            void run(async () => {
              const bytes = new Uint8Array(await file.arrayBuffer());
              let binary = '';
              for (let i = 0; i < bytes.length; i += 8192) {
                binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
              }
              const base64 = btoa(binary);
              await workspace('asset.import', {
                ...scope,
                commandId: crypto.randomUUID(),
                base64,
                name: file.name,
              });
              setAssets(await workspace('asset.list', scope));
            });
          }}
        />
      </label>
      <p role="status">{busy ? '正在处理素材…' : message}</p>
      {!assets.length && <p>该分支尚无已登记的素材。</p>}
      <ul className="work-list">
        {assets.map(({ id, revision, name }) => (
          <li key={id}>
            {thumbnails[id] ? (
              <img className="media-thumbnail" src={thumbnails[id]} alt="图片缩略图" />
            ) : (
              <span className="media-thumbnail-placeholder" aria-hidden="true">
                ◇
              </span>
            )}
            <span title={id}>{name || id}</span>
            <span>
              版本 {revision.version} · SHA-256 {revision.sha256}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const { mime, base64 } = await workspace('asset.read', {
                    ...scope,
                    assetId: id,
                    version: revision.version,
                  });
                  setPreview({ mime, blob: mediaBlob(mime, base64) });
                })
              }
            >
              预览
            </button>
          </li>
        ))}
      </ul>
      {preview && (
        <MediaPreview
          preview={preview}
          onError={() => {
            setMessage('无法解码此素材。');
            setPreview(undefined);
          }}
        />
      )}
    </section>
  );
}

function MediaPreview({ preview, onError }: { preview: Preview; onError: () => void }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const next = URL.createObjectURL(preview.blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [preview]);
  if (!url) return null;
  if (preview.mime.startsWith('image/')) {
    return <img className="media-preview" src={url} alt="分支素材预览" onError={onError} />;
  }
  if (preview.mime.startsWith('video/')) {
    return <video className="media-preview" src={url} controls playsInline onError={onError} />;
  }
  return <audio src={url} controls onError={onError} />;
}

export function LinkedMediaPreview({
  scope,
  id,
}: {
  scope: { projectId: string; branchId: string };
  id: string;
}) {
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState('');
  const { projectId, branchId } = scope;
  useEffect(() => {
    let active = true;
    void workspace('asset.read', { projectId, branchId, assetId: id, version: 1 })
      .then(({ mime, base64 }) => {
        if (active) setPreview({ mime, blob: mediaBlob(mime, base64) });
      })
      .catch((cause: unknown) => {
        if (active) setError(explain(cause));
      });
    return () => {
      active = false;
    };
  }, [projectId, branchId, id]);
  if (error) return <p role="alert">{error}</p>;
  if (!preview) return <p role="status">正在读取素材…</p>;
  return (
    <>
      <MediaPreview preview={preview} onError={() => setError('无法解码此素材。')} />
      <button
        type="button"
        onClick={() => {
          const url = URL.createObjectURL(preview.blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = `${id}.${extensions[preview.mime]}`;
          document.body.append(link);
          try {
            link.click();
          } finally {
            link.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
          }
        }}
      >
        下载素材
      </button>
    </>
  );
}
