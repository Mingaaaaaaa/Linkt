import { useEffect, useState } from 'react';

export const acceptedFiles =
  'image/png,image/jpeg,image/webp,.txt,.md,.csv,.json';
export const isPicture = (file: File) =>
  ['image/png', 'image/jpeg', 'image/webp'].includes(file.type);
export function validateFiles(files: File[]) {
  if (new Set(files.map(fileKey)).size !== files.length) return '附件已添加';
  if (files.length > 4) return '每轮最多添加 4 个附件';
  for (const file of files) {
    if (!isPicture(file) && !/\.(txt|md|csv|json)$/i.test(file.name))
      return '支持 PNG、JPEG、WebP、TXT、Markdown、CSV 和 JSON';
    if (
      !file.size ||
      file.size > (isPicture(file) ? 5 * 1024 * 1024 : 32 * 1024)
    )
      return '请上传非空文件，图片不超过 5 MB，文本不超过 32 KB';
  }
}

function Attachment({ file, remove }: { file: File; remove?: () => void }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const source = URL.createObjectURL(file);
    setUrl(source);
    return () => URL.revokeObjectURL(source);
  }, [file]);
  return (
    <div className="lk-chat-file">
      <a href={url} download={file.name} title={file.name}>
        {isPicture(file) && url && <img alt="" src={url} loading="lazy" />}
        <span>{file.name}</span>
      </a>
      {remove && (
        <button
          type="button"
          className="lk-icon-btn"
          aria-label={`移除 ${file.name}`}
          onClick={remove}
        >
          ×
        </button>
      )}
    </div>
  );
}

const fileKey = (file: File) =>
  `${file.name}-${file.size}-${file.lastModified}`;
export function Attachments({
  files,
  remove,
}: {
  files?: File[];
  remove?: (file: File) => void;
}) {
  if (!files?.length) return null;
  return (
    <div className="lk-chat-files">
      {files.map((file) => (
        <Attachment
          key={fileKey(file)}
          file={file}
          remove={remove ? () => remove(file) : undefined}
        />
      ))}
    </div>
  );
}
